import process from "node:process";

import type {
  CcarHealthSnapshot,
  EnterpriseActionsSpendSummary,
  HostSystemdSnapshot,
  LocalCapacitySnapshot,
  MonitoredRepoConfig,
  OrgVariablesSummary,
  RepoCapabilities,
  RepoVisibility,
} from "../../shared/types.ts";
import { createCcarClient } from "./ccar-client.ts";
import { createEnterpriseBillingFetcher } from "./enterprise-billing-fetcher.ts";
import type { GitHubEtagClient } from "./github-etag-client.ts";
import { createHostSystemdCollector } from "./host-systemd-collector.ts";
import { createLocalCapacityCollector } from "./local-capacity-collector.ts";
import type { MonitorDaemonOptions } from "./monitor-config.ts";
import { createOrgVariablesFetcher } from "./org-variables-fetcher.ts";
import { repoTargetKey } from "./repo-targets.ts";

interface DaemonObservabilityState {
  readonly enterpriseActionsSpend: EnterpriseActionsSpendSummary | null;
  readonly orgVariables: OrgVariablesSummary | null;
  readonly ccarHealth: CcarHealthSnapshot | null;
  readonly localCapacity: LocalCapacitySnapshot | null;
  readonly hostSystemd: HostSystemdSnapshot | null;
}

interface ObservabilityCollectInput {
  readonly observedAt: string;
  readonly targets: readonly MonitoredRepoConfig[];
  readonly capabilitiesByRepo: ReadonlyMap<string, RepoCapabilities>;
  readonly includeGitHub?: boolean;
}

export interface DaemonObservabilityCollector {
  readonly collect: (input: ObservabilityCollectInput) => Promise<DaemonObservabilityState>;
  readonly getState: () => DaemonObservabilityState;
}

function buildRepoVisibilityMap(
  targets: readonly MonitoredRepoConfig[],
  capabilitiesByRepo: ReadonlyMap<string, RepoCapabilities>,
): ReadonlyMap<string, RepoVisibility | "unknown"> {
  const map = new Map<string, RepoVisibility | "unknown">();
  for (const target of targets) {
    if (target.visibility) map.set(repoTargetKey(target), target.visibility);
  }
  for (const [repoKey, caps] of capabilitiesByRepo.entries()) {
    if (caps.visibility !== "unknown") {
      map.set(repoKey.toLowerCase(), caps.visibility);
    }
  }
  return map;
}

export function createDaemonObservabilityCollector(params: {
  readonly options: MonitorDaemonOptions;
  readonly client: GitHubEtagClient;
  readonly primaryOrg?: string | undefined;
  readonly nowMs: () => number;
  readonly onWarning: (repository: string, message: string) => void;
}): DaemonObservabilityCollector {
  const { options, client, primaryOrg, nowMs, onWarning } = params;
  const primaryEnterprise = options.enterprise ?? options.enterprises?.[0];
  const billingFetcher = createEnterpriseBillingFetcher({
    client,
    enterprise: primaryEnterprise,
    monthlyBudgetUsd: options.actionsMonthlyBudgetUsd,
    nowMs,
    onWarning,
  });
  const orgVarsFetcher = createOrgVariablesFetcher({
    client,
    org: primaryOrg,
    prefixes: options.orgVariablePrefixes,
    failoverWorkflow: options.failoverWorkflow,
    failoverRepository: options.failoverRepository,
    failoverTargetTiers: options.failoverTargetTiers,
    failoverRollbackTier: options.failoverRollbackTier,
    onWarning,
  });
  const ccarClient = createCcarClient({
    url: options.ccarUrl,
    fetchImpl: options.fetchImpl,
  });
  const enableLocalCapacity = options.enableHostProbes ?? true;
  const capacityCollector = enableLocalCapacity
    ? createLocalCapacityCollector({ worktreesPath: options.reposRoot })
    : null;
  const enableHostSystemd =
    options.enableHostSystemd ??
    (options.systemdUnits !== undefined || (!options.fetchImpl && !process.env.NODE_TEST_CONTEXT));
  const systemdCollector = enableHostSystemd
    ? createHostSystemdCollector({ units: options.systemdUnits })
    : null;

  let state: DaemonObservabilityState = Object.freeze({
    enterpriseActionsSpend: null,
    orgVariables: null,
    ccarHealth: null,
    localCapacity: null,
    hostSystemd: null,
  });

  async function collect(input: ObservabilityCollectInput): Promise<DaemonObservabilityState> {
    const { observedAt } = input;
    const includeGitHub = input.includeGitHub ?? true;
    const repoVisibilityByKey = buildRepoVisibilityMap(input.targets, input.capabilitiesByRepo);
    const [enterpriseActionsSpend, orgVariables, ccarHealth, capacityRes, systemdRes] =
      await Promise.all([
        includeGitHub
          ? (billingFetcher?.collect({ observedAt, repoVisibilityByKey }) ?? null)
          : state.enterpriseActionsSpend,
        includeGitHub ? (orgVarsFetcher?.collect(observedAt) ?? null) : state.orgVariables,
        ccarClient?.fetchStatus(observedAt) ?? null,
        capacityCollector?.collect({ observedAt }),
        systemdCollector?.collect({ observedAt }),
      ]);
    const localCapacity = capacityRes?.ok ? capacityRes.value.data : null;
    const hostSystemd = systemdRes?.ok ? systemdRes.value.data : null;
    state = Object.freeze({
      enterpriseActionsSpend,
      orgVariables,
      ccarHealth,
      localCapacity,
      hostSystemd,
    });
    return state;
  }

  return Object.freeze({
    collect,
    getState: () => state,
  });
}

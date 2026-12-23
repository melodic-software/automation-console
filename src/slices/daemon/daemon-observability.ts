import type {
  CcarHealthSnapshot,
  EnterpriseActionsSpendSummary,
  MonitoredRepoConfig,
  OrgVariablesSummary,
  RepoCapabilities,
  RepoVisibility,
} from "../../shared/types.ts";
import { createCcarClient } from "./ccar-client.ts";
import { createEnterpriseBillingFetcher } from "./enterprise-billing-fetcher.ts";
import type { GitHubEtagClient } from "./github-etag-client.ts";
import type { MonitorDaemonOptions } from "./monitor-config.ts";
import { createOrgVariablesFetcher } from "./org-variables-fetcher.ts";

interface DaemonObservabilityState {
  readonly enterpriseActionsSpend: EnterpriseActionsSpendSummary | null;
  readonly orgVariables: OrgVariablesSummary | null;
  readonly ccarHealth: CcarHealthSnapshot | null;
}

export interface DaemonObservabilityCollector {
  readonly collect: (params: {
    readonly observedAt: string;
    readonly targets: readonly MonitoredRepoConfig[];
    readonly capabilitiesByRepo: ReadonlyMap<string, RepoCapabilities>;
  }) => Promise<DaemonObservabilityState>;
  readonly getState: () => DaemonObservabilityState;
}

function buildRepoVisibilityMap(
  targets: readonly MonitoredRepoConfig[],
  capabilitiesByRepo: ReadonlyMap<string, RepoCapabilities>,
): ReadonlyMap<string, RepoVisibility | "unknown"> {
  const map = new Map<string, RepoVisibility | "unknown">();
  for (const target of targets) {
    const key = `${target.owner}/${target.repo}`.toLowerCase();
    if (target.visibility) map.set(key, target.visibility);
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

  let state: DaemonObservabilityState = Object.freeze({
    enterpriseActionsSpend: null,
    orgVariables: null,
    ccarHealth: null,
  });

  async function collect(input: {
    readonly observedAt: string;
    readonly targets: readonly MonitoredRepoConfig[];
    readonly capabilitiesByRepo: ReadonlyMap<string, RepoCapabilities>;
  }): Promise<DaemonObservabilityState> {
    const repoVisibilityByKey = buildRepoVisibilityMap(input.targets, input.capabilitiesByRepo);
    const [enterpriseActionsSpend, orgVariables, ccarHealth] = await Promise.all([
      billingFetcher
        ? billingFetcher.collect({ observedAt: input.observedAt, repoVisibilityByKey })
        : Promise.resolve(null),
      orgVarsFetcher ? orgVarsFetcher.collect(input.observedAt) : Promise.resolve(null),
      ccarClient ? ccarClient.fetchStatus(input.observedAt) : Promise.resolve(null),
    ]);
    state = Object.freeze({ enterpriseActionsSpend, orgVariables, ccarHealth });
    return state;
  }

  return Object.freeze({
    collect,
    getState: () => state,
  });
}

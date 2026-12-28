import { readFileSync } from "node:fs";

import {
  compactObject,
  describeBrokenJsonWithoutSource,
  describeEmptyPath,
  describeUnreadableFile,
  isPlainObject,
} from "../../shared/guards.ts";
import type { KpiRollup } from "../../shared/kpi-types.ts";
import type {
  BottlenecksReport,
  CcarHealthSnapshot,
  CollectorErrorEntry,
  CollectorMetadata,
  EnterpriseActionsSpendSummary,
  FleetStatusReport,
  HostSystemdSnapshot,
  LocalCapacitySnapshot,
  MonitoredRepoConfig,
  OrgVariablesSummary,
  RateLimitBudgetState,
  RepoConventionSummary,
  RepoMainRedBreakdown,
  RepoSnapshotInput,
  SnapshotRunRecord,
  TraceQueryReport,
  WorktreeAuditReport,
} from "../../shared/types.ts";
import type { PrLifecycle } from "../trace/index.ts";
import type { DiscoverySource } from "./account-discovery.ts";
import { validateLoopbackCcarUrl } from "./ccar-client.ts";
import type { EventSourcePort } from "./event-source-port.ts";
import type { CredentialRouter } from "./github-transport.ts";
import type { RepoConfigProvider } from "./repo-config-provider.ts";

export interface MonitorDaemonOptions {
  readonly repos: readonly MonitoredRepoConfig[];
  readonly org?: string;
  readonly orgs?: readonly string[];
  readonly user?: string;
  readonly users?: readonly string[];
  readonly enterprise?: string;
  readonly enterprises?: readonly string[];
  readonly discoverySources?: readonly DiscoverySource[];
  readonly githubHost?: string;
  readonly apiBaseUrl?: string;
  readonly webBaseUrl?: string;
  readonly apiVersion?: string;
  readonly credentialRouter?: CredentialRouter;
  readonly registryRepo?: string;
  readonly registryReposByOwner?: Readonly<Record<string, string>>;
  readonly telemetryFile?: string;
  readonly pollIntervalMs?: number;
  readonly reconcileIntervalMs?: number;
  readonly eventSource?: EventSourcePort;
  readonly eventCmd?: string;
  readonly eventDebounceMs?: number;
  readonly slowAnalyticsIntervalMs?: number;
  readonly perfBudgetMs?: number;
  readonly enabled?: boolean;
  readonly budgetReserve?: number;
  readonly settingsFilePath?: string | null;
  readonly etagCacheFilePath?: string | null;
  readonly log?: (line: string) => void;
  readonly fetchImpl?: typeof fetch;
  readonly nowMs?: () => number;
  readonly token?: string | null;
  readonly tokenCmd?: string;
  readonly configProvider?: RepoConfigProvider;
  readonly discoveryConcurrency?: number;
  readonly repoFetchConcurrency?: number;
  readonly discoveryIntervalCycles?: number;
  readonly reposRoot?: string;
  readonly staleDays?: number;
  readonly worktreeAuditIntervalCycles?: number;
  readonly runGit?: (cwd: string, args: readonly string[]) => string;
  readonly resolveGhqRoot?: () => string | null;
  readonly enableLiveTelemetry?: boolean;
  readonly enableWorktreeAudit?: boolean;
  readonly enableHostProbes?: boolean;
  readonly enableHostSystemd?: boolean;
  readonly systemdUnits?: readonly string[];
  readonly collectRunnerBilling?: boolean;
  readonly actionsMonthlyBudgetUsd?: number;
  readonly orgVariablePrefixes?: readonly string[];
  readonly failoverWorkflow?: string;
  readonly failoverRepository?: string;
  readonly failoverTargetTiers?: readonly string[];
  readonly failoverRollbackTier?: string;
  readonly ccarUrl?: string;
  readonly cacheFilePath?: string | null;
  readonly problemLedgerPath?: string | null;
  readonly localProblemsPath?: string | null;
  readonly maxColdArtifactsPerRepo?: number;
  readonly maxArtifactPages?: number;
  readonly since?: string;
  readonly fetchRepo?: (
    target: MonitoredRepoConfig,
    observedAt: string,
  ) => Promise<RepoSnapshotInput>;
}

export interface MonitorDaemonState {
  readonly snapshots: readonly RepoSnapshotInput[];
  readonly status: FleetStatusReport;
  readonly bottlenecks: BottlenecksReport;
  readonly traces: TraceQueryReport & { readonly prLifecycles?: readonly PrLifecycle[] };
  readonly worktrees: WorktreeAuditReport | null;
  readonly budget: RateLimitBudgetState;
  readonly repoConventions: readonly RepoConventionSummary[];
  readonly history: readonly KpiRollup[];
  readonly collector: CollectorMetadata;
  readonly mainRedDurationMs: number | null;
  readonly mainRedByRepo: readonly RepoMainRedBreakdown[];
  readonly recentRuns?: readonly SnapshotRunRecord[];
  readonly enterpriseActionsSpend?: EnterpriseActionsSpendSummary | null;
  readonly orgVariables?: OrgVariablesSummary | null;
  readonly ccarHealth?: CcarHealthSnapshot | null;
  readonly localCapacity?: LocalCapacitySnapshot | null;
  readonly hostSystemd?: HostSystemdSnapshot | null;
  readonly revision?: number;
  readonly tokenSource: string;
  readonly errors: readonly CollectorErrorEntry[];
  readonly lastError: string | null;
}

export interface LoadedMonitorConfig {
  readonly org?: string;
  readonly orgs?: readonly string[];
  readonly user?: string;
  readonly users?: readonly string[];
  readonly enterprise?: string;
  readonly enterprises?: readonly string[];
  readonly githubHost?: string;
  readonly apiVersion?: string;
  readonly registryRepo?: string;
  readonly registryReposByOwner?: Readonly<Record<string, string>>;
  readonly repositories: readonly MonitoredRepoConfig[];
  readonly pollIntervalMs?: number;
  readonly reconcileIntervalMs?: number;
  readonly enabled?: boolean;
  readonly budgetReserve?: number;
  readonly since?: string;
  readonly collectRunnerBilling?: boolean;
  readonly actionsMonthlyBudgetUsd?: number;
  readonly orgVariablePrefixes?: readonly string[];
  readonly failoverWorkflow?: string;
  readonly failoverRepository?: string;
  readonly failoverTargetTiers?: readonly string[];
  readonly failoverRollbackTier?: string;
  readonly ccarUrl?: string;
}

const KNOWN_MONITOR_CONFIG_KEYS: ReadonlySet<string> = new Set([
  "org",
  "orgs",
  "user",
  "users",
  "enterprise",
  "enterprises",
  "githubHost",
  "apiVersion",
  "registryRepo",
  "registryReposByOwner",
  "repositories",
  "pollIntervalMs",
  "reconcileIntervalMs",
  "enabled",
  "budgetReserve",
  "since",
  "collectRunnerBilling",
  "actionsMonthlyBudgetUsd",
  "orgVariablePrefixes",
  "failoverWorkflow",
  "failoverRepository",
  "failoverTargetTiers",
  "failoverRollbackTier",
  "ccarUrl",
]);

function readOptionalStringList(
  raw: Record<string, unknown>,
  key: string,
): readonly string[] | undefined {
  const val = raw[key];
  if (val === undefined) return undefined;
  if (!Array.isArray(val)) {
    throw new RangeError(`monitor config "${key}" must be an array of non-empty strings`);
  }
  const out: string[] = [];
  for (let i = 0; i < val.length; i += 1) {
    const item = val[i];
    if (typeof item !== "string" || item.trim() === "") {
      throw new RangeError(`monitor config "${key}[${i}]" must be a non-empty string`);
    }
    out.push(item.trim());
  }
  return Object.freeze(out);
}

function readOptionalStringRecord(
  raw: Record<string, unknown>,
  key: string,
): Readonly<Record<string, string>> | undefined {
  const val = raw[key];
  if (val === undefined) return undefined;
  if (!isPlainObject(val)) {
    throw new RangeError(`monitor config "${key}" must be an object mapping strings to strings`);
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(val)) {
    if (typeof v !== "string" || v.trim() === "") {
      throw new RangeError(`monitor config "${key}.${k}" must be a non-empty string`);
    }
    out[k.trim()] = v.trim();
  }
  return Object.freeze(out);
}

function readOptionalNonEmptyString(
  raw: Record<string, unknown>,
  key: string,
  prefix = "",
): string | undefined {
  const val = raw[key];
  if (val === undefined) return undefined;
  if (typeof val !== "string" || val.trim() === "") {
    const label = prefix ? `${prefix}.${key}` : key;
    throw new RangeError(`monitor config "${label}" must be a non-empty string`);
  }
  return val.trim();
}

function readOptionalInt(
  raw: Record<string, unknown>,
  key: string,
  min: number,
  prefix = "",
): number | undefined {
  const val = raw[key];
  if (val === undefined) return undefined;
  if (typeof val !== "number" || !Number.isInteger(val) || val < min) {
    const label = prefix ? `${prefix}.${key}` : key;
    throw new RangeError(`monitor config "${label}" must be an integer >= ${min}`);
  }
  return val;
}

function readOptionalPositiveNumber(raw: Record<string, unknown>, key: string): number | undefined {
  const val = raw[key];
  if (val === undefined) return undefined;
  if (typeof val !== "number" || !Number.isFinite(val) || val <= 0) {
    throw new RangeError(`monitor config "${key}" must be a positive number`);
  }
  return val;
}

function readOptionalBool(raw: Record<string, unknown>, key: string): boolean | undefined {
  const val = raw[key];
  if (val === undefined) return undefined;
  if (typeof val !== "boolean") {
    throw new RangeError(`monitor config "${key}" must be a boolean`);
  }
  return val;
}

function parseRepoEntry(entry: unknown, index: number): MonitoredRepoConfig {
  const prefix = `repositories[${index}]`;
  if (!isPlainObject(entry)) {
    throw new RangeError(`monitor config "${prefix}" must be an object`);
  }
  const owner = readOptionalNonEmptyString(entry, "owner", prefix);
  const repo = readOptionalNonEmptyString(entry, "repo", prefix);
  if (!owner || !repo) {
    throw new RangeError(`monitor config "${prefix}" requires non-empty "owner" and "repo"`);
  }
  const configPath = readOptionalNonEmptyString(entry, "configPath", prefix);
  const defaultBranch = readOptionalNonEmptyString(entry, "defaultBranch", prefix);
  const maxConcurrent = readOptionalInt(entry, "maxConcurrent", 1, prefix);
  return Object.freeze({
    owner,
    repo,
    ...(configPath === undefined ? {} : { configPath }),
    ...(defaultBranch === undefined ? {} : { defaultBranch }),
    ...(maxConcurrent === undefined ? {} : { maxConcurrent }),
  });
}

function parseRepositoriesField(
  raw: Record<string, unknown>,
  configPath: string,
): readonly MonitoredRepoConfig[] {
  if (raw.repositories === undefined) {
    return Object.freeze([]);
  }
  if (!Array.isArray(raw.repositories)) {
    throw new RangeError(
      `"repositories" in monitor config ${configPath} must be an array. Fix: write a list of objects with "owner" and "repo" between [ and ], as 'automation-console serve --help' shows under --config. Not a fix: an empty list`,
    );
  }
  return Object.freeze(raw.repositories.map((entry, idx) => parseRepoEntry(entry, idx)));
}

function readConfigObject(configPath: string): Record<string, unknown> {
  if (configPath.trim() === "") {
    throw new RangeError(describeEmptyPath("--config"));
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(configPath, "utf8")) as unknown;
  } catch (error) {
    throw new RangeError(
      error instanceof SyntaxError
        ? describeBrokenJsonWithoutSource(`monitor config ${configPath}`, error)
        : describeUnreadableFile(`monitor config ${configPath}`, "--config", error),
    );
  }
  if (!isPlainObject(parsed)) {
    throw new RangeError(
      `monitor config ${configPath} is not a JSON object. Fix: write the settings as "key": value pairs between { and }, as 'automation-console serve --help' shows under --config. Not a fix: an empty object`,
    );
  }
  if ("tokenCmd" in parsed) {
    throw new RangeError(
      `tokenCmd is not allowed in monitor config files, because reading a file must not run a command; ${configPath} sets it. Fix: remove tokenCmd from the file and pass the command with --token-cmd. Not a fix: writing the token itself into the file`,
    );
  }
  if ("eventCmd" in parsed) {
    throw new RangeError(
      `eventCmd is not allowed in monitor config files, because reading a file must not run a command; ${configPath} sets it. Fix: remove eventCmd from the file and pass the command with --event-cmd or AUTOMATION_CONSOLE_EVENT_CMD`,
    );
  }
  for (const key of Object.keys(parsed)) {
    if (!KNOWN_MONITOR_CONFIG_KEYS.has(key)) {
      throw new RangeError(
        `Unknown key "${key}" in monitor config (allowed: ${[...KNOWN_MONITOR_CONFIG_KEYS].join(", ")})`,
      );
    }
  }
  return parsed;
}

export function loadMonitorConfig(configPath?: string): LoadedMonitorConfig {
  if (configPath === undefined) {
    return Object.freeze({ repositories: Object.freeze([]) });
  }
  const parsed = readConfigObject(configPath);
  const since = readOptionalNonEmptyString(parsed, "since");
  if (since !== undefined && !Number.isFinite(Date.parse(since))) {
    throw new RangeError(`Invalid since cutover timestamp in monitor config: "${since}"`);
  }
  const rawCcarUrl = readOptionalNonEmptyString(parsed, "ccarUrl");
  return Object.freeze({
    repositories: parseRepositoriesField(parsed, configPath),
    ...compactObject({
      org: readOptionalNonEmptyString(parsed, "org"),
      orgs: readOptionalStringList(parsed, "orgs"),
      user: readOptionalNonEmptyString(parsed, "user"),
      users: readOptionalStringList(parsed, "users"),
      enterprise: readOptionalNonEmptyString(parsed, "enterprise"),
      enterprises: readOptionalStringList(parsed, "enterprises"),
      githubHost: readOptionalNonEmptyString(parsed, "githubHost"),
      apiVersion: readOptionalNonEmptyString(parsed, "apiVersion"),
      registryRepo: readOptionalNonEmptyString(parsed, "registryRepo"),
      registryReposByOwner: readOptionalStringRecord(parsed, "registryReposByOwner"),
      pollIntervalMs: readOptionalInt(parsed, "pollIntervalMs", 1000),
      reconcileIntervalMs: readOptionalInt(parsed, "reconcileIntervalMs", 1000),
      enabled: readOptionalBool(parsed, "enabled"),
      budgetReserve: readOptionalInt(parsed, "budgetReserve", 0),
      since,
      collectRunnerBilling: readOptionalBool(parsed, "collectRunnerBilling"),
      actionsMonthlyBudgetUsd: readOptionalPositiveNumber(parsed, "actionsMonthlyBudgetUsd"),
      orgVariablePrefixes: readOptionalStringList(parsed, "orgVariablePrefixes"),
      failoverWorkflow: readOptionalNonEmptyString(parsed, "failoverWorkflow"),
      failoverRepository: readOptionalNonEmptyString(parsed, "failoverRepository"),
      failoverTargetTiers: readOptionalStringList(parsed, "failoverTargetTiers"),
      failoverRollbackTier: readOptionalNonEmptyString(parsed, "failoverRollbackTier"),
      ccarUrl: rawCcarUrl === undefined ? undefined : validateLoopbackCcarUrl(rawCcarUrl),
    }),
  });
}

export function loadMonitoredRepos(configPath?: string): readonly MonitoredRepoConfig[] {
  return loadMonitorConfig(configPath).repositories;
}

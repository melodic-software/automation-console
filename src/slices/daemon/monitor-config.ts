/**
 * Strict JSON monitor configuration loader for `slices/daemon`.
 * Fails fast on missing config files, unknown keys, or invalid field values,
 * and never accepts executable commands (like `tokenCmd`) from config files.
 */

import { existsSync, readFileSync } from "node:fs";

import { compactObject, isPlainObject } from "../../shared/guards.ts";
import type { KpiRollup } from "../../shared/kpi-types.ts";
import type {
  BottlenecksReport,
  CollectorErrorEntry,
  CollectorMetadata,
  FleetStatusReport,
  MonitoredRepoConfig,
  RateLimitBudgetState,
  RepoConventionSummary,
  RepoMainRedBreakdown,
  RepoSnapshotInput,
  SnapshotRunRecord,
  TraceQueryReport,
  WorktreeAuditReport,
} from "../../shared/types.ts";
import type { DiscoverySource } from "./account-discovery.ts";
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
  readonly perfBudgetMs?: number;
  /** Configured on/off default; an app override persisted in `settingsFilePath` wins. */
  readonly enabled?: boolean;
  /** Skip or refuse GitHub requests while a pool's remaining budget is below this count. */
  readonly budgetReserve?: number;
  /** Defaults to `settings.json` beside `cacheFilePath`; `null` keeps app overrides in memory. */
  readonly settingsFilePath?: string | null;
  /** Defaults to `etag-cache.json` beside `cacheFilePath`; `null` keeps the cache in memory. */
  readonly etagCacheFilePath?: string | null;
  /** Receives one structured line per cycle, skip, failure, and settings change. */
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
  readonly collectRunnerBilling?: boolean;
  readonly cacheFilePath?: string | null;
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
  readonly traces: TraceQueryReport;
  readonly worktrees: WorktreeAuditReport | null;
  readonly budget: RateLimitBudgetState;
  readonly repoConventions: readonly RepoConventionSummary[];
  readonly history: readonly KpiRollup[];
  readonly collector: CollectorMetadata;
  readonly mainRedDurationMs: number | null;
  readonly mainRedByRepo: readonly RepoMainRedBreakdown[];
  readonly recentRuns?: readonly SnapshotRunRecord[];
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
  readonly enabled?: boolean;
  readonly budgetReserve?: number;
  readonly since?: string;
  readonly collectRunnerBilling?: boolean;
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
  "enabled",
  "budgetReserve",
  "since",
  "collectRunnerBilling",
]);

function readOptionalStringList(
  raw: Record<string, unknown>,
  key: string,
): readonly string[] | undefined {
  if (!(key in raw) || raw[key] === undefined) return undefined;
  const val = raw[key];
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
  if (!(key in raw) || raw[key] === undefined) return undefined;
  const val = raw[key];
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

function readOptionalNonEmptyString(raw: Record<string, unknown>, key: string): string | undefined {
  if (!(key in raw) || raw[key] === undefined) return undefined;
  const val = raw[key];
  if (typeof val !== "string" || val.trim() === "") {
    throw new RangeError(`monitor config "${key}" must be a non-empty string`);
  }
  return val.trim();
}

function readOptionalInt(
  raw: Record<string, unknown>,
  key: string,
  min: number,
  prefix = "",
): number | undefined {
  if (!(key in raw) || raw[key] === undefined) return undefined;
  const val = raw[key];
  if (typeof val !== "number" || !Number.isInteger(val) || val < min) {
    const label = prefix ? `${prefix}.${key}` : key;
    throw new RangeError(`monitor config "${label}" must be an integer >= ${min}`);
  }
  return val;
}

function readOptionalBool(raw: Record<string, unknown>, key: string): boolean | undefined {
  if (!(key in raw) || raw[key] === undefined) return undefined;
  if (typeof raw[key] !== "boolean") {
    throw new RangeError(`monitor config "${key}" must be a boolean`);
  }
  return raw[key];
}

function parseRepoEntry(entry: unknown, index: number): MonitoredRepoConfig {
  const prefix = `repositories[${index}]`;
  if (!isPlainObject(entry)) {
    throw new RangeError(`monitor config "${prefix}" must be an object`);
  }
  const owner = readOptionalNonEmptyString(entry, "owner");
  const repo = readOptionalNonEmptyString(entry, "repo");
  if (!owner || !repo) {
    throw new RangeError(`monitor config "${prefix}" requires non-empty "owner" and "repo"`);
  }
  const configPath = readOptionalNonEmptyString(entry, "configPath");
  const defaultBranch = readOptionalNonEmptyString(entry, "defaultBranch");
  const maxConcurrent = readOptionalInt(entry, "maxConcurrent", 1, prefix);
  return Object.freeze({
    owner,
    repo,
    ...(configPath === undefined ? {} : { configPath }),
    ...(defaultBranch === undefined ? {} : { defaultBranch }),
    ...(maxConcurrent === undefined ? {} : { maxConcurrent }),
  });
}

function parseRepositoriesField(raw: Record<string, unknown>): readonly MonitoredRepoConfig[] {
  if (!("repositories" in raw) || raw.repositories === undefined) {
    return Object.freeze([]);
  }
  if (!Array.isArray(raw.repositories)) {
    throw new RangeError('monitor config "repositories" must be an array');
  }
  return Object.freeze(raw.repositories.map((entry, idx) => parseRepoEntry(entry, idx)));
}

function readConfigObject(configPath: string): Record<string, unknown> {
  if (configPath.trim() === "") {
    throw new RangeError("--config path must not be empty");
  }
  if (!existsSync(configPath)) {
    throw new Error(`monitor config file not found: ${configPath}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(configPath, "utf8")) as unknown;
  } catch (error) {
    throw new RangeError(
      `Invalid monitor config JSON in ${configPath}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!isPlainObject(parsed)) {
    throw new RangeError(`monitor config root must be a JSON object: ${configPath}`);
  }
  if ("tokenCmd" in parsed) {
    throw new RangeError(
      "tokenCmd is not allowed in monitor config files; pass --token-cmd on the CLI",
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

/**
 * Load monitor configuration JSON
 * (`{ org?, registryRepo?, repositories?, pollIntervalMs?, enabled?, budgetReserve?, since?, collectRunnerBilling? }`).
 */
export function loadMonitorConfig(configPath?: string): LoadedMonitorConfig {
  if (configPath === undefined) {
    return Object.freeze({ repositories: Object.freeze([]) });
  }
  const parsed = readConfigObject(configPath);
  const org = readOptionalNonEmptyString(parsed, "org");
  const orgs = readOptionalStringList(parsed, "orgs");
  const user = readOptionalNonEmptyString(parsed, "user");
  const users = readOptionalStringList(parsed, "users");
  const enterprise = readOptionalNonEmptyString(parsed, "enterprise");
  const enterprises = readOptionalStringList(parsed, "enterprises");
  const githubHost = readOptionalNonEmptyString(parsed, "githubHost");
  const apiVersion = readOptionalNonEmptyString(parsed, "apiVersion");
  const registryRepo = readOptionalNonEmptyString(parsed, "registryRepo");
  const registryReposByOwner = readOptionalStringRecord(parsed, "registryReposByOwner");
  const repositories = parseRepositoriesField(parsed);
  const pollIntervalMs = readOptionalInt(parsed, "pollIntervalMs", 1000);
  const enabled = readOptionalBool(parsed, "enabled");
  const budgetReserve = readOptionalInt(parsed, "budgetReserve", 0);
  const since = readOptionalNonEmptyString(parsed, "since");
  const collectRunnerBilling = readOptionalBool(parsed, "collectRunnerBilling");
  if (since !== undefined && !Number.isFinite(Date.parse(since))) {
    throw new RangeError(`Invalid since cutover timestamp in monitor config: "${since}"`);
  }

  return Object.freeze({
    repositories,
    ...compactObject({
      org,
      orgs,
      user,
      users,
      enterprise,
      enterprises,
      githubHost,
      apiVersion,
      registryRepo,
      registryReposByOwner,
      pollIntervalMs,
      enabled,
      budgetReserve,
      since,
      collectRunnerBilling,
    }),
  });
}

/**
 * Load multi-repo monitor configuration from a JSON file.
 */
export function loadMonitoredRepos(configPath?: string): readonly MonitoredRepoConfig[] {
  return loadMonitorConfig(configPath).repositories;
}

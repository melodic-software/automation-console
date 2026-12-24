import { existsSync, readFileSync } from "node:fs";
import { parseArgs } from "node:util";

import {
  compactObject,
  describeUnreadableFile,
  isPlainObject,
  parseBoundedInt,
  parseJsonFileText,
} from "./shared/guards.ts";
import type { MonitoredRepoConfig, RepoSnapshotInput } from "./shared/types.ts";
import { PACKAGE_VERSION } from "./shared/version.ts";

export const VERSION = PACKAGE_VERSION;
const DEFAULT_INTERVAL_MS = 60_000;

export interface CollectionConfig {
  readonly enabled: boolean;
  readonly pollIntervalMs: number;
  readonly budgetReserve?: number;
}

function parseWholeNumber(raw: string, name: string, min: number): number {
  return parseBoundedInt(raw, name, { min }) ?? min;
}

function parseOnOffEnv(
  env: Readonly<Record<string, string | undefined>>,
  name: string,
): boolean | undefined {
  const raw = env[name]?.trim().toLowerCase();
  if (!raw) return undefined;
  if (["on", "true", "1"].includes(raw)) return true;
  if (["off", "false", "0"].includes(raw)) return false;
  throw new RangeError(`${name} must be on or off (got "${raw}")`);
}

export function resolveRunnerBillingFlag(
  cliFlag: boolean | undefined,
  env: Readonly<Record<string, string | undefined>>,
  fileFlag: boolean | undefined,
): boolean {
  if (cliFlag) return true;
  return parseOnOffEnv(env, "AUTOMATION_CONSOLE_RUNNER_BILLING") ?? Boolean(fileFlag);
}

export function resolveCollectionConfig(
  values: {
    readonly interval?: string | undefined;
    readonly "interval-ms"?: string | undefined;
    readonly "budget-reserve"?: string | undefined;
  },
  env: Readonly<Record<string, string | undefined>>,
  file: {
    readonly enabled?: boolean;
    readonly pollIntervalMs?: number;
    readonly budgetReserve?: number;
  },
): CollectionConfig {
  const envInterval = env.AUTOMATION_CONSOLE_INTERVAL?.trim() || undefined;
  const pollIntervalMs =
    values.interval === undefined &&
    values["interval-ms"] === undefined &&
    envInterval !== undefined
      ? parseWholeNumber(envInterval, "AUTOMATION_CONSOLE_INTERVAL", 1) * 1000
      : parsePollIntervalMs(values.interval, values["interval-ms"], file.pollIntervalMs);
  const envEnabled = parseOnOffEnv(env, "AUTOMATION_CONSOLE_ENABLED");
  const reserveRaw =
    values["budget-reserve"] ?? (env.AUTOMATION_CONSOLE_BUDGET_RESERVE?.trim() || undefined);
  const budgetReserve =
    reserveRaw === undefined
      ? file.budgetReserve
      : parseWholeNumber(
          reserveRaw,
          values["budget-reserve"] === undefined
            ? "AUTOMATION_CONSOLE_BUDGET_RESERVE"
            : "--budget-reserve",
          0,
        );
  return Object.freeze({
    enabled: envEnabled ?? file.enabled ?? true,
    pollIntervalMs,
    ...(budgetReserve === undefined ? {} : { budgetReserve }),
  });
}

export function parseMonitorCliArgs(argv: readonly string[]) {
  return parseArgs({
    args: [...argv],
    allowPositionals: true,
    strict: true,
    options: {
      json: { type: "boolean", default: false },
      ndjson: { type: "boolean", default: false },
      pretty: { type: "boolean", default: false },
      config: { type: "string" },
      org: { type: "string", multiple: true },
      user: { type: "string", multiple: true },
      enterprise: { type: "string", multiple: true },
      "github-host": { type: "string" },
      "api-version": { type: "string" },
      "token-cmd": { type: "string" },
      input: { type: "string" },
      output: { type: "string" },
      serve: { type: "boolean", default: false },
      demo: { type: "boolean", default: false },
      bind: { type: "string" },
      title: { type: "string" },
      theme: { type: "string" },
      snapshot: { type: "string" },
      telemetry: { type: "string" },
      repo: { type: "string", multiple: true },
      "repo-dir": { type: "string" },
      "repos-root": { type: "string" },
      "stale-days": { type: "string" },
      "trace-id": { type: "string" },
      "entity-kind": { type: "string" },
      "entity-id": { type: "string" },
      pr: { type: "string" },
      issue: { type: "string" },
      host: { type: "string" },
      port: { type: "string" },
      interval: { type: "string" },
      "interval-ms": { type: "string" },
      "budget-reserve": { type: "string" },
      "perf-budget-ms": { type: "string" },
      since: { type: "string" },
      "events-file": { type: "string" },
      "artifacts-dir": { type: "string" },
      "hil-repo": { type: "string", multiple: true },
      "runner-billing": { type: "boolean", default: false },
      "actions-budget-usd": { type: "string" },
      "org-var-prefix": { type: "string", multiple: true },
      "failover-workflow": { type: "string" },
      "failover-repo": { type: "string" },
      "failover-tier": { type: "string", multiple: true },
      "rollback-tier": { type: "string" },
      "ccar-url": { type: "string" },
      once: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
      version: { type: "boolean", short: "v", default: false },
    },
  });
}

export function parsePositiveNumberFlag(raw: string | undefined, name: string): number | undefined {
  if (raw === undefined) return undefined;
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) {
    throw new RangeError(`${name} must be a positive number (got "${raw}")`);
  }
  return num;
}

export function parseRepoFlags(rawRepos: readonly string[] | undefined): MonitoredRepoConfig[] {
  const out: MonitoredRepoConfig[] = [];
  for (const item of rawRepos ?? []) {
    const [owner, repo, ...extra] = item.split("/").map((part) => part.trim());
    if (!owner || !repo || extra.length > 0) {
      throw new Error(`--repo must be owner/repo (got "${item}")`);
    }
    out.push(Object.freeze({ owner, repo }));
  }
  return out;
}

function parsePollIntervalMs(
  intervalSecRaw: string | undefined,
  intervalMsRaw: string | undefined,
  configPollIntervalMs: number | undefined,
): number {
  if (intervalSecRaw !== undefined) {
    const sec = Number(intervalSecRaw);
    if (!Number.isFinite(sec) || sec <= 0) {
      throw new RangeError(
        `--interval must be a positive number of seconds (got "${intervalSecRaw}")`,
      );
    }
    return Math.max(1000, Math.round(sec * 1000));
  }
  if (intervalMsRaw !== undefined) {
    const ms = Number(intervalMsRaw);
    if (!Number.isFinite(ms) || ms <= 0) {
      throw new RangeError(
        `--interval-ms must be a positive number of milliseconds (got "${intervalMsRaw}")`,
      );
    }
    return Math.max(1000, Math.round(ms));
  }
  if (
    configPollIntervalMs !== undefined &&
    Number.isFinite(configPollIntervalMs) &&
    configPollIntervalMs > 0
  ) {
    return Math.max(1000, Math.round(configPollIntervalMs));
  }
  return DEFAULT_INTERVAL_MS;
}

export function collectUniqueStrings(
  ...groups: readonly (readonly string[] | string | undefined)[]
): readonly string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const group of groups) {
    const list = typeof group === "string" ? [group] : (group ?? []);
    for (const item of list) {
      const clean = item.trim();
      if (clean && !seen.has(clean.toLowerCase())) {
        seen.add(clean.toLowerCase());
        out.push(clean);
      }
    }
  }
  return Object.freeze(out);
}

export interface ScopeOptionsInput {
  readonly org?: string | undefined;
  readonly orgs?: readonly string[] | undefined;
  readonly users?: readonly string[] | undefined;
  readonly enterprises?: readonly string[] | undefined;
  readonly githubHost?: string | undefined;
  readonly apiVersion?: string | undefined;
  readonly registryRepo?: string | undefined;
  readonly registryReposByOwner?: Readonly<Record<string, string>> | undefined;
}

export function extractScopeOptions(input: ScopeOptionsInput) {
  return compactObject({
    org: input.org || undefined,
    orgs: input.orgs?.length ? input.orgs : undefined,
    users: input.users?.length ? input.users : undefined,
    enterprises: input.enterprises?.length ? input.enterprises : undefined,
    githubHost: input.githubHost || undefined,
    apiVersion: input.apiVersion || undefined,
    registryRepo: input.registryRepo || undefined,
    registryReposByOwner: input.registryReposByOwner,
  });
}

export function hasAnyLiveScopeTarget(
  input: ScopeOptionsInput & { readonly configuredRepos: readonly MonitoredRepoConfig[] },
): boolean {
  return (
    Boolean(input.org) ||
    Boolean(input.orgs?.length) ||
    Boolean(input.users?.length) ||
    Boolean(input.enterprises?.length) ||
    input.configuredRepos.length > 0
  );
}

export function readFileOption(option: string, label: string, filePath: string): string {
  if (!existsSync(filePath)) throw new Error(`${label} not found: ${filePath}`);
  try {
    return readFileSync(filePath, "utf8");
  } catch (error) {
    throw new Error(describeUnreadableFile(`${label} ${filePath}`, option, error));
  }
}

function isRepoSnapshot(entry: unknown): entry is RepoSnapshotInput {
  return (
    isPlainObject(entry) &&
    typeof entry.owner === "string" &&
    typeof entry.repo === "string" &&
    Array.isArray(entry.prs)
  );
}

export function requireRepoSnapshots(
  file: string,
  entries: readonly unknown[],
): RepoSnapshotInput[] {
  const broken = entries.findIndex((entry) => !isRepoSnapshot(entry));
  if (broken !== -1) {
    throw new Error(
      `${file} has no repository snapshot at [${broken}]. Fix: write that entry as an object with the texts "owner" and "repo" and the list "prs", as fixtures/demo-snapshot.json does. Not a fix: placeholder values`,
    );
  }
  return entries.filter(isRepoSnapshot);
}

export function loadSnapshotFile(snapshotPath: string | undefined): RepoSnapshotInput[] {
  if (!snapshotPath) return [];
  const file = `snapshot file ${snapshotPath}`;
  const parsed = parseJsonFileText(
    file,
    readFileOption("--snapshot", "snapshot file", snapshotPath),
  );
  const entries = isPlainObject(parsed) ? parsed.repositories : parsed;
  if (Array.isArray(entries)) return requireRepoSnapshots(file, entries);
  throw new Error(
    `${file} has no list of repository snapshots. Fix: write the list as the whole file or under "repositories", as fixtures/demo-snapshot.json does. Not a fix: an empty list`,
  );
}

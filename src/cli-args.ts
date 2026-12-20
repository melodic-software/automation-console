/**
 * CLI option schema, help text, and argument parsing helpers for `automation-console`.
 */

import { existsSync, readFileSync } from "node:fs";
import { parseArgs } from "node:util";

import { renderRootHelp } from "./cli-commands.ts";
import type { MonitoredRepoConfig, RepoSnapshotInput } from "./shared/types.ts";

export const VERSION = "0.1.0";
export const DEFAULT_INTERVAL_MS = 60_000;
export const HELP_TEXT = renderRootHelp();

export interface CollectionConfig {
  readonly enabled: boolean;
  readonly pollIntervalMs: number;
  readonly budgetReserve?: number;
}

function parseWholeNumber(raw: string, name: string, min: number): number {
  const value = Number(raw);
  if (!/^\d+$/u.test(raw.trim()) || value < min) {
    throw new RangeError(`${name} must be a whole number >= ${min} (got "${raw}")`);
  }
  return value;
}

/**
 * Resolve live collection defaults: command-line option, then environment, then the
 * `--config` file (`enabled`, `pollIntervalMs`, `budgetReserve`), then built-in defaults.
 */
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
  const envEnabled = env.AUTOMATION_CONSOLE_ENABLED?.trim().toLowerCase() || "";
  if (envEnabled && !["on", "off", "true", "false", "1", "0"].includes(envEnabled)) {
    throw new RangeError(`AUTOMATION_CONSOLE_ENABLED must be on or off (got "${envEnabled}")`);
  }
  const reserveRaw =
    values["budget-reserve"] ?? (env.AUTOMATION_CONSOLE_BUDGET_RESERVE?.trim() || undefined);
  const budgetReserve =
    reserveRaw === undefined
      ? file.budgetReserve
      : parseWholeNumber(reserveRaw, "--budget-reserve", 0);
  return Object.freeze({
    enabled: envEnabled ? ["on", "true", "1"].includes(envEnabled) : (file.enabled ?? true),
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
      org: { type: "string" },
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
      once: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
      version: { type: "boolean", short: "v", default: false },
    },
  });
}

export function parseRepoFlags(rawRepos: readonly string[] | undefined): MonitoredRepoConfig[] {
  const out: MonitoredRepoConfig[] = [];
  for (const item of rawRepos ?? []) {
    const [owner, repo] = item.split("/");
    if (!owner || !repo) {
      throw new Error(`--repo must be owner/repo (got "${item}")`);
    }
    out.push(Object.freeze({ owner: owner.trim(), repo: repo.trim() }));
  }
  return out;
}

export function parsePollIntervalMs(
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

export function loadSnapshotFile(snapshotPath: string | undefined): RepoSnapshotInput[] {
  if (!snapshotPath) return [];
  if (!existsSync(snapshotPath)) {
    throw new Error(`snapshot file not found: ${snapshotPath}`);
  }
  const parsed = JSON.parse(readFileSync(snapshotPath, "utf8")) as unknown;
  if (Array.isArray(parsed)) return parsed as RepoSnapshotInput[];
  if (
    parsed &&
    typeof parsed === "object" &&
    Array.isArray((parsed as { repositories?: unknown }).repositories)
  ) {
    return (parsed as { repositories: RepoSnapshotInput[] }).repositories;
  }
  throw new Error("snapshot file must contain an array of repository snapshots");
}

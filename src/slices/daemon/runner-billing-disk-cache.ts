import { existsSync, readFileSync } from "node:fs";
import process from "node:process";

import { errorMessage, isPlainObject } from "../../shared/guards.ts";
import { writeFileAtomically } from "./atomic-file.ts";

const DEFAULT_MAX_ENTRIES = 2048;
export const SAFE_OS_KEY_RE = /^[A-Za-z0-9_.-]{1,32}$/u;

export interface RunBillingSummary {
  readonly totalBillableMs: number;
  readonly runDurationMs: number | null;
  readonly byOs: Readonly<Record<string, number>>;
}

export interface RunnerBillingDiskEntry {
  readonly key: string;
  readonly summary: RunBillingSummary | null;
}

export interface RunnerBillingDiskCacheOptions {
  readonly filePath: string;
  readonly maxEntries?: number;
  readonly onWarning?: (repository: string, message: string) => void;
}

export function readNonNegInt(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.round(value)
    : null;
}

function parseCachedSummary(raw: unknown): RunBillingSummary | null | undefined {
  if (raw === null) return null;
  if (!isPlainObject(raw)) return undefined;
  const totalBillableMs = readNonNegInt(raw.totalBillableMs);
  if (totalBillableMs === null) return undefined;
  const runDurationMs = readNonNegInt(raw.runDurationMs);
  if (raw.runDurationMs !== null && raw.runDurationMs !== undefined && runDurationMs === null) {
    return undefined;
  }
  const byOs: Record<string, number> = {};
  if (isPlainObject(raw.byOs)) {
    for (const [osKey, rawMs] of Object.entries(raw.byOs)) {
      const cleanOs = osKey.trim().toUpperCase();
      const ms = readNonNegInt(rawMs);
      if (SAFE_OS_KEY_RE.test(cleanOs) && ms !== null && ms > 0) byOs[cleanOs] = ms;
    }
  }
  return Object.freeze({ totalBillableMs, runDurationMs, byOs: Object.freeze(byOs) });
}

function collectValidBillingEntries(
  rawEntries: readonly unknown[],
  maxEntries: number,
): readonly RunnerBillingDiskEntry[] {
  const deduped = new Map<string, RunBillingSummary | null>();
  for (const item of rawEntries) {
    if (!isPlainObject(item) || typeof item.key !== "string") continue;
    const key = item.key.trim();
    const summary = key ? parseCachedSummary(item.summary) : undefined;
    if (summary === undefined) continue;
    if (deduped.has(key)) deduped.delete(key);
    deduped.set(key, summary);
  }
  const rows: RunnerBillingDiskEntry[] = [...deduped.entries()].map(([key, summary]) =>
    Object.freeze({ key, summary }),
  );
  const bounded = rows.length > maxEntries ? rows.slice(rows.length - maxEntries) : rows;
  return Object.freeze(bounded);
}

export function loadRunnerBillingDiskCache(
  options: RunnerBillingDiskCacheOptions,
): readonly RunnerBillingDiskEntry[] {
  const maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_MAX_ENTRIES);
  if (!existsSync(options.filePath)) return Object.freeze([]);
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(options.filePath, "utf8"));
  } catch (error) {
    const msg =
      error instanceof SyntaxError
        ? `${options.filePath} is not valid JSON, so the cache starts empty. Fix: delete the file; the console writes a new one. Not a fix: turning the cache off`
        : errorMessage(error);
    options.onWarning?.("*", `runner-billing disk cache read failed: ${msg}`);
    return Object.freeze([]);
  }
  if (!isPlainObject(parsed) || parsed.schemaVersion !== 1 || !Array.isArray(parsed.entries)) {
    return Object.freeze([]);
  }
  return collectValidBillingEntries(parsed.entries, maxEntries);
}

export function saveRunnerBillingDiskCache(
  options: RunnerBillingDiskCacheOptions & {
    readonly entries: readonly RunnerBillingDiskEntry[];
  },
): boolean {
  const maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_MAX_ENTRIES);
  const valid = options.entries.filter((e) => typeof e.key === "string" && e.key.trim() !== "");
  const bounded = valid.length > maxEntries ? valid.slice(valid.length - maxEntries) : valid;
  const payload = JSON.stringify({
    schemaVersion: 1,
    entries: bounded.map((e) => ({ key: e.key, summary: e.summary })),
  });
  const tmpPath = `${options.filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileAtomically(options.filePath, tmpPath, `${payload}\n`);
    return true;
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    options.onWarning?.("*", `runner-billing disk cache write failed: ${msg}`);
    return false;
  }
}

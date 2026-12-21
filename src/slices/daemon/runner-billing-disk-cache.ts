/**
 * Bounded, atomic JSON disk cache for completed GitHub Actions `/actions/runs/{id}/timing`
 * results (`runner-billing-cache.json`), persisted beside `artifact-cache.jsonl` so restarts
 * avoid cold-refetching immutable completed run timings.
 */

import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import process from "node:process";

const DEFAULT_MAX_ENTRIES = 2048;
const SAFE_OS_KEY_RE = /^[A-Za-z0-9_.-]{1,32}$/u;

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

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readNonNegInt(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.round(value)
    : null;
}

function parseCachedSummary(raw: unknown): RunBillingSummary | null | undefined {
  if (raw === null) return null;
  if (!isPlainRecord(raw)) return undefined;
  const totalBillableMs = readNonNegInt(raw.totalBillableMs);
  if (totalBillableMs === null) return undefined;
  const runDurationMs = raw.runDurationMs === null ? null : readNonNegInt(raw.runDurationMs);
  if (raw.runDurationMs !== null && raw.runDurationMs !== undefined && runDurationMs === null) {
    return undefined;
  }
  const byOs: Record<string, number> = {};
  if (isPlainRecord(raw.byOs)) {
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
    if (!isPlainRecord(item) || typeof item.key !== "string") continue;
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

/** Load bounded runner-billing timing cache entries from disk, degrading gracefully on errors. */
export function loadRunnerBillingDiskCache(
  options: RunnerBillingDiskCacheOptions,
): readonly RunnerBillingDiskEntry[] {
  const maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_MAX_ENTRIES);
  if (!existsSync(options.filePath)) return Object.freeze([]);
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(options.filePath, "utf8"));
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    options.onWarning?.("*", `runner-billing disk cache read failed: ${msg}`);
    return Object.freeze([]);
  }
  if (!isPlainRecord(parsed) || parsed.schemaVersion !== 1 || !Array.isArray(parsed.entries)) {
    return Object.freeze([]);
  }
  return collectValidBillingEntries(parsed.entries, maxEntries);
}

/** Atomically persist bounded runner-billing timing entries to disk with mode 0600. */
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
  const dir = path.dirname(options.filePath);
  const tmpPath = `${options.filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(tmpPath, `${payload}\n`, { encoding: "utf8", mode: 0o600 });
    renameSync(tmpPath, options.filePath);
    return true;
  } catch (error) {
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath);
    } catch {}
    const msg = error instanceof Error ? error.message : String(error);
    options.onWarning?.("*", `runner-billing disk cache write failed: ${msg}`);
    return false;
  }
}

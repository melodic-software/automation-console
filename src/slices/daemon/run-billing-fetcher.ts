/**
 * Selective, permanently-cached GitHub Actions `/actions/runs/{id}/timing` billable runner-minute
 * extractor. Strictly read-only (`$0.00`), ETag-cached, and rate-limit bounded per cycle.
 */

import { runWithConcurrency } from "./concurrency.ts";
import type { GitHubEtagClient } from "./github-etag-client.ts";
import { createLruCache, estimateJsonBytes } from "./lru-cache.ts";
import {
  loadRunnerBillingDiskCache,
  type RunBillingSummary,
  saveRunnerBillingDiskCache,
} from "./runner-billing-disk-cache.ts";

export type { RunBillingSummary };

const MAX_CACHED_RUN_BILLING = 2048;
const MAX_CACHED_RUN_BILLING_BYTES = 4 * 1024 * 1024;
const DEFAULT_MAX_COLD_BILLING_FETCHES_PER_CYCLE = 8;
const SAFE_OS_KEY_RE = /^[A-Za-z0-9_.-]{1,32}$/u;

interface CollectRunBillingParams {
  readonly owner: string;
  readonly repo: string;
  readonly repoKey: string;
  readonly runs: readonly Record<string, unknown>[];
  readonly coldBudget?: { remaining: number };
}

export interface RunBillingFetcher {
  readonly collectForRuns: (
    params: CollectRunBillingParams,
  ) => Promise<ReadonlyMap<number, RunBillingSummary>>;
  readonly createCycleBudget: () => { remaining: number };
  readonly flush: () => boolean;
  readonly size: () => number;
}

interface PendingBillingFetch {
  readonly runId: number;
  readonly cacheKey: string;
}

type BillingCache = ReturnType<typeof createLruCache<string, RunBillingSummary | null>>;

function readTrimmed(raw: unknown): string {
  return typeof raw === "string" ? raw.trim().toLowerCase() : "";
}

function readNonNegInt(raw: unknown): number | null {
  return typeof raw === "number" && Number.isFinite(raw) && raw >= 0 ? Math.round(raw) : null;
}

function parseBillableByOs(billable: unknown): {
  readonly byOs: Readonly<Record<string, number>>;
  readonly totalBillableMs: number;
} {
  const byOs: Record<string, number> = {};
  let totalBillableMs = 0;
  if (!billable || typeof billable !== "object" || Array.isArray(billable)) {
    return { byOs: Object.freeze(byOs), totalBillableMs };
  }
  for (const [rawOs, entry] of Object.entries(billable as Record<string, unknown>)) {
    const osKey = rawOs.trim().toUpperCase();
    if (!SAFE_OS_KEY_RE.test(osKey) || !entry || typeof entry !== "object") continue;
    const ms = readNonNegInt((entry as Record<string, unknown>).total_ms);
    if (ms !== null && ms > 0) {
      byOs[osKey] = ms;
      totalBillableMs += ms;
    }
  }
  return { byOs: Object.freeze(byOs), totalBillableMs };
}

/** Parse GitHub REST `/actions/runs/{id}/timing` response into billable runner ms by OS. */
export function parseRunTimingBilling(raw: unknown): RunBillingSummary | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const { byOs, totalBillableMs } = parseBillableByOs(rec.billable);
  const runDurationMs = readNonNegInt(rec.run_duration_ms);
  if (totalBillableMs === 0 && runDurationMs === null) return null;
  return Object.freeze({ totalBillableMs, runDurationMs, byOs });
}

function isEligibleCompletedRun(run: Record<string, unknown>): boolean {
  if (!run || typeof run !== "object" || typeof run.id !== "number") return false;
  if (readTrimmed(run.status) !== "completed") return false;
  return readTrimmed(run.conclusion) !== "skipped";
}

function resolveRunAttempt(run: Record<string, unknown>): number {
  return typeof run.run_attempt === "number" &&
    Number.isFinite(run.run_attempt) &&
    run.run_attempt >= 1
    ? Math.floor(run.run_attempt)
    : 1;
}

function planBillingFetches(
  params: CollectRunBillingParams,
  out: Map<number, RunBillingSummary>,
  completedCache: BillingCache,
  coldBudget: { remaining: number },
): PendingBillingFetch[] {
  const toFetch: PendingBillingFetch[] = [];
  for (const run of params.runs) {
    if (!isEligibleCompletedRun(run)) continue;
    const runId = run.id as number;
    const cacheKey = `${params.repoKey}:${runId}:${resolveRunAttempt(run)}`;
    const cached = completedCache.get(cacheKey);
    if (cached !== undefined) {
      if (cached !== null) out.set(runId, cached);
      continue;
    }
    if (coldBudget.remaining > 0) {
      coldBudget.remaining -= 1;
      toFetch.push({ runId, cacheKey });
    }
  }
  return toFetch;
}

interface FetchSingleRunBillingInput {
  readonly client: GitHubEtagClient;
  readonly repoPrefix: string;
  readonly repoKey: string;
  readonly item: PendingBillingFetch;
  readonly completedCache: BillingCache;
  readonly onMutated: () => void;
  readonly onWarning?: ((repository: string, message: string) => void) | undefined;
}

async function fetchSingleRunBilling(
  input: FetchSingleRunBillingInput,
): Promise<{ readonly runId: number; readonly summary: RunBillingSummary | null }> {
  const { client, repoPrefix, repoKey, item, completedCache, onMutated, onWarning } = input;
  try {
    const res = await client.getJson<Record<string, unknown>>(
      `${repoPrefix}/actions/runs/${item.runId}/timing`,
    );
    const summary = parseRunTimingBilling(res.data);
    completedCache.set(item.cacheKey, summary, estimateJsonBytes(summary ?? {}));
    onMutated();
    return { runId: item.runId, summary };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("HTTP 404") || msg.includes("HTTP 410")) {
      completedCache.set(item.cacheKey, null, 32);
      onMutated();
    } else {
      onWarning?.(repoKey, `run billing timing fetch failed for run ${item.runId}: ${msg}`);
    }
    return { runId: item.runId, summary: null };
  }
}

/**
 * Create a permanently-cached `/actions/runs/{id}/timing` fetcher for completed workflow runs.
 * Optionally persists entries atomically to `cacheFilePath` across restarts.
 */
export function createRunBillingFetcher(
  client: GitHubEtagClient,
  options: {
    readonly maxColdFetchesPerCycle?: number;
    readonly cacheFilePath?: string | null;
    readonly onWarning?: (repository: string, message: string) => void;
  } = {},
): RunBillingFetcher {
  const completedCache = createLruCache<string, RunBillingSummary | null>(
    MAX_CACHED_RUN_BILLING,
    MAX_CACHED_RUN_BILLING_BYTES,
  );
  const diskPath =
    typeof options.cacheFilePath === "string" && options.cacheFilePath.trim() !== ""
      ? options.cacheFilePath.trim()
      : null;
  let dirty = false;

  if (diskPath !== null) {
    const hydrated = loadRunnerBillingDiskCache({
      filePath: diskPath,
      maxEntries: MAX_CACHED_RUN_BILLING,
      ...(options.onWarning ? { onWarning: options.onWarning } : {}),
    });
    for (const entry of hydrated) {
      completedCache.set(
        entry.key,
        entry.summary,
        entry.summary ? estimateJsonBytes(entry.summary) : 32,
      );
    }
  }

  const maxColdFetches = Math.max(
    1,
    options.maxColdFetchesPerCycle ?? DEFAULT_MAX_COLD_BILLING_FETCHES_PER_CYCLE,
  );

  async function collectForRuns(
    params: CollectRunBillingParams,
  ): Promise<ReadonlyMap<number, RunBillingSummary>> {
    const out = new Map<number, RunBillingSummary>();
    const coldBudget = params.coldBudget ?? { remaining: maxColdFetches };
    const toFetch = planBillingFetches(params, out, completedCache, coldBudget);
    if (toFetch.length === 0) return out;
    const repoPrefix = `/repos/${encodeURIComponent(params.owner)}/${encodeURIComponent(params.repo)}`;
    const fetched = await runWithConcurrency(toFetch, 4, (item) =>
      fetchSingleRunBilling({
        client,
        repoPrefix,
        repoKey: params.repoKey,
        item,
        completedCache,
        onMutated: () => {
          dirty = true;
        },
        onWarning: options.onWarning,
      }),
    );
    for (const entry of fetched) {
      if (entry.summary) out.set(entry.runId, entry.summary);
    }
    return out;
  }

  function flush(): boolean {
    if (diskPath === null || !dirty) return false;
    dirty = false;
    return saveRunnerBillingDiskCache({
      filePath: diskPath,
      entries: [...completedCache.entries()].map(([key, summary]) => ({ key, summary })),
      maxEntries: MAX_CACHED_RUN_BILLING,
      ...(options.onWarning ? { onWarning: options.onWarning } : {}),
    });
  }

  return Object.freeze({
    collectForRuns,
    createCycleBudget: () => ({ remaining: maxColdFetches }),
    flush,
    size: () => completedCache.size(),
  });
}

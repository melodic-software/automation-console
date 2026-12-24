import { readLowerToken } from "../../shared/kpi-types.ts";
import { readTrimmedStr } from "../../shared/telemetry-usage.ts";
import type { RepoVisibility } from "../../shared/types.ts";
import { runWithConcurrency } from "./concurrency.ts";
import type { GitHubEtagClient } from "./github-etag-client.ts";
import { parseRunAttempt } from "./job-timing-fetcher.ts";
import { createLruCache, estimateJsonBytes } from "./lru-cache.ts";
import {
  loadRunnerBillingDiskCache,
  type RunBillingSummary,
  readNonNegInt,
  SAFE_OS_KEY_RE,
  saveRunnerBillingDiskCache,
} from "./runner-billing-disk-cache.ts";

export type { RunBillingSummary };

const MAX_CACHED_RUN_BILLING = 2048;
const MAX_CACHED_RUN_BILLING_BYTES = 4 * 1024 * 1024;
const DEFAULT_MAX_COLD_BILLING_FETCHES_PER_CYCLE = 8;

const STANDARD_FREE_RUNNER_RE =
  /^(?:ubuntu-(?:latest|slim|\d{2}\.\d{2}(?:-arm)?)|windows-(?:latest|\d{4}(?:-arm)?)|macos-(?:latest|\d{2}(?:-intel)?)|self-hosted|linux|x64|arm64)$/iu;

interface CollectRunBillingParams {
  readonly owner: string;
  readonly repo: string;
  readonly repoKey: string;
  readonly runs: readonly Record<string, unknown>[];
  readonly visibility?: RepoVisibility | "unknown";
  readonly runnerLabelsByRunKey?: ReadonlyMap<string, readonly string[]>;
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
  if (readLowerToken(run.status) !== "completed") return false;
  return readLowerToken(run.conclusion) !== "skipped";
}

function readRunLabels(run: Record<string, unknown>): readonly string[] {
  const raw = Array.isArray(run.labels)
    ? run.labels
    : Array.isArray(run.runner_labels)
      ? run.runner_labels
      : Array.isArray(run.runnerLabels)
        ? run.runnerLabels
        : [];
  const labels: string[] = [];
  for (const entry of raw) {
    if (typeof entry === "string" && entry.trim() !== "") labels.push(entry.trim());
  }
  return labels;
}

function isStandardFreePublicRun(
  visibility: RepoVisibility | "unknown" | undefined,
  run: Record<string, unknown>,
  runKey: string,
  runnerLabelsByRunKey: ReadonlyMap<string, readonly string[]> | undefined,
): boolean {
  if (visibility !== "public") return false;
  const runLabels = readRunLabels(run);
  const jobLabels = runnerLabelsByRunKey?.get(runKey) ?? [];
  const labels = runLabels.length > 0 ? runLabels : jobLabels;
  return labels.length > 0 && labels.every((label) => STANDARD_FREE_RUNNER_RE.test(label));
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
    const attempt = parseRunAttempt(run.run_attempt);
    const runKey = `${runId}:${attempt}`;
    if (isStandardFreePublicRun(params.visibility, run, runKey, params.runnerLabelsByRunKey)) {
      continue;
    }
    const cacheKey = `${params.repoKey}:${runKey}`;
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
  const diskPath = readTrimmedStr(options.cacheFilePath) ?? null;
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
    const saved = saveRunnerBillingDiskCache({
      filePath: diskPath,
      entries: [...completedCache.entries()].map(([key, summary]) => ({ key, summary })),
      maxEntries: MAX_CACHED_RUN_BILLING,
      ...(options.onWarning ? { onWarning: options.onWarning } : {}),
    });
    dirty = !saved;
    return saved;
  }

  return Object.freeze({
    collectForRuns,
    createCycleBudget: () => ({ remaining: maxColdFetches }),
    flush,
    size: () => completedCache.size(),
  });
}

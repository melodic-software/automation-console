import { runWithConcurrency } from "./concurrency.ts";
import type { GitHubEtagClient } from "./github-etag-client.ts";
import { createLruCache, estimateJsonBytes } from "./lru-cache.ts";
import { parseIsoMs } from "./telemetry-since.ts";

const MAX_CACHED_JOB_TIMINGS = 2048;
const MAX_CACHED_JOB_BYTES = 8 * 1024 * 1024;
const DEFAULT_MAX_COLD_JOB_FETCHES_PER_CYCLE = 8;
const ACTIVE_RUN_LONG_THRESHOLD_MS = 600_000;
const DEFAULT_SLOW_THRESHOLD_MS = 300_000;
const JOBS_PER_PAGE = 100;
const DEFAULT_MAX_JOB_PAGES = 10;

interface PerJobTiming {
  readonly id: number;
  readonly name: string;
  readonly queueWaitMs: number;
  readonly execDurationMs: number;
  readonly url?: string;
  readonly labels?: readonly string[];
}

export interface JobLevelTimingSummary {
  readonly initialQueueWaitMs: number;
  readonly interJobHopWaitMs: number;
  readonly totalQueueWaitMs: number;
  readonly trueJobExecMs: number;
  readonly jobs: readonly PerJobTiming[];
  readonly allRunnerLabels?: readonly string[];
}

interface ParsedJobTiming {
  readonly id: number;
  readonly name: string;
  readonly createdMs: number;
  readonly startedMs: number;
  readonly completedMs: number | null;
  readonly queueWaitMs: number;
  readonly execDurationMs: number;
  readonly url?: string;
  readonly labels?: readonly string[];
}

function readTrimmedString(raw: unknown): string {
  return typeof raw === "string" ? raw.trim() : "";
}

function diffNonNegMs(startMs: number | null, endMs: number | null): number {
  return startMs !== null && endMs !== null && endMs >= startMs ? endMs - startMs : 0;
}

function parseSingleJobTiming(
  job: Record<string, unknown>,
  fallbackId: number,
): ParsedJobTiming | null {
  if (!job || typeof job !== "object") return null;
  const conclusion = readTrimmedString(job.conclusion).toLowerCase();
  if (conclusion === "skipped" || conclusion === "cancelled") return null;
  const createdMs = parseIsoMs(job.created_at);
  const startedMs = parseIsoMs(job.started_at);
  if (createdMs === null || startedMs === null) return null;
  const status = readTrimmedString(job.status).toLowerCase();
  const completedMs = status === "completed" ? parseIsoMs(job.completed_at) : null;
  const id = typeof job.id === "number" && Number.isFinite(job.id) ? job.id : fallbackId;
  const name = readTrimmedString(job.name) || `job-${id}`;
  const url = readTrimmedString(job.html_url);
  const rawLabels = Array.isArray(job.labels) ? job.labels : [];
  const labels = rawLabels
    .filter((entry): entry is string => typeof entry === "string" && entry.trim() !== "")
    .map((entry) => entry.trim());
  return {
    id,
    name,
    createdMs,
    startedMs,
    completedMs,
    queueWaitMs: Math.max(0, startedMs - createdMs),
    execDurationMs: diffNonNegMs(startedMs, completedMs),
    ...(url ? { url } : {}),
    ...(labels.length > 0 ? { labels: Object.freeze(labels) } : {}),
  };
}

function computeUnionCompletedExecMs(parsed: readonly ParsedJobTiming[]): number {
  let unionMs = 0;
  let curStart: number | null = null;
  let curEnd = 0;
  for (const item of parsed) {
    if (item.completedMs === null || item.completedMs <= item.startedMs) continue;
    if (curStart === null) {
      curStart = item.startedMs;
      curEnd = item.completedMs;
    } else if (item.startedMs <= curEnd) {
      curEnd = Math.max(curEnd, item.completedMs);
    } else {
      unionMs += curEnd - curStart;
      curStart = item.startedMs;
      curEnd = item.completedMs;
    }
  }
  return curStart === null ? unionMs : unionMs + (curEnd - curStart);
}

interface ActiveJobCluster {
  readonly startMs: number;
  endMs: number;
  earliestCreatedMs: number;
  earliestCompletedMs: number | null;
}

function minNullable(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return Math.min(a, b);
}

function buildActiveJobClusters(parsed: readonly ParsedJobTiming[]): ActiveJobCluster[] {
  const clusters: ActiveJobCluster[] = [];
  for (const item of parsed) {
    const itemEnd = item.completedMs ?? item.startedMs;
    const prev = clusters.at(-1);
    if (!prev || item.startedMs > prev.endMs) {
      clusters.push({
        startMs: item.startedMs,
        endMs: itemEnd,
        earliestCreatedMs: item.createdMs,
        earliestCompletedMs: item.completedMs,
      });
    } else {
      prev.endMs = Math.max(prev.endMs, itemEnd);
      prev.earliestCreatedMs = Math.min(prev.earliestCreatedMs, item.createdMs);
      prev.earliestCompletedMs = minNullable(prev.earliestCompletedMs, item.completedMs);
    }
  }
  return clusters;
}

function computeSerialHopWaitMs(parsed: readonly ParsedJobTiming[]): number {
  const clusters = buildActiveJobClusters(parsed);
  let hopWaitMs = 0;
  let earliestPriorCompletedMs: number | null = null;
  let prev: ActiveJobCluster | undefined;
  for (const cur of clusters) {
    if (
      prev &&
      earliestPriorCompletedMs !== null &&
      cur.earliestCreatedMs >= earliestPriorCompletedMs
    ) {
      hopWaitMs += cur.startMs - prev.endMs;
    }
    earliestPriorCompletedMs = minNullable(earliestPriorCompletedMs, cur.earliestCompletedMs);
    prev = cur;
  }
  return hopWaitMs;
}

function collectCompleteRunnerLabels(
  rawJobs: readonly Record<string, unknown>[],
): readonly string[] | undefined {
  const out: string[] = [];
  for (const job of rawJobs) {
    if (!job || typeof job !== "object") continue;
    if (readTrimmedString(job.conclusion).toLowerCase() === "skipped") continue;
    const raw = Array.isArray(job.labels) ? job.labels : [];
    const labels = raw
      .filter((entry): entry is string => typeof entry === "string" && entry.trim() !== "")
      .map((entry) => entry.trim());
    if (labels.length === 0) return undefined;
    out.push(...labels);
  }
  return out.length > 0 ? Object.freeze(out) : undefined;
}

export function computeJobLevelRunTiming(
  rawJobs: readonly Record<string, unknown>[],
): JobLevelTimingSummary | null {
  const parsed: ParsedJobTiming[] = [];
  for (const job of rawJobs) {
    const entry = parseSingleJobTiming(job, parsed.length + 1);
    if (entry) parsed.push(entry);
  }
  if (parsed.length === 0) return null;
  parsed.sort((a, b) => a.startedMs - b.startedMs || a.createdMs - b.createdMs || a.id - b.id);
  const initialQueueWaitMs = parsed[0]?.queueWaitMs ?? 0;
  const interJobHopWaitMs = computeSerialHopWaitMs(parsed);
  const trueJobExecMs = computeUnionCompletedExecMs(parsed);
  const allRunnerLabels = collectCompleteRunnerLabels(rawJobs);
  const jobs: PerJobTiming[] = parsed.map((item) =>
    Object.freeze({
      id: item.id,
      name: item.name,
      queueWaitMs: item.queueWaitMs,
      execDurationMs: item.execDurationMs,
      ...(item.url ? { url: item.url } : {}),
      ...(item.labels ? { labels: item.labels } : {}),
    }),
  );
  return Object.freeze({
    initialQueueWaitMs,
    interJobHopWaitMs,
    totalQueueWaitMs: initialQueueWaitMs + interJobHopWaitMs,
    trueJobExecMs,
    jobs: Object.freeze(jobs),
    ...(allRunnerLabels ? { allRunnerLabels } : {}),
  });
}

interface CollectRunsParams {
  readonly owner: string;
  readonly repo: string;
  readonly repoKey: string;
  readonly runs: readonly Record<string, unknown>[];
  readonly observedAtMs: number;
  readonly slowThresholdMs?: number;
}

export interface JobTimingFetcher {
  readonly collectForRuns: (
    params: CollectRunsParams,
  ) => Promise<ReadonlyMap<string, JobLevelTimingSummary>>;
  readonly size: () => number;
}

export function parseRunAttempt(raw: unknown): number {
  return typeof raw === "number" && Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : 1;
}

function shouldInspectRunJobs(
  run: Record<string, unknown>,
  observedAtMs: number,
  slowThresholdMs: number,
): { readonly inspect: boolean; readonly cachePermanently: boolean } {
  const status = readTrimmedString(run.status).toLowerCase();
  const conclusion = readTrimmedString(run.conclusion).toLowerCase();
  const startedMs = parseIsoMs(run.run_started_at);
  const createdMs = parseIsoMs(run.created_at);

  if (status === "completed") {
    if (conclusion === "skipped" || conclusion === "cancelled") {
      return { inspect: false, cachePermanently: false };
    }
    const attempt = parseRunAttempt(run.run_attempt);
    const wallExecMs = diffNonNegMs(startedMs, parseIsoMs(run.updated_at));
    const queueMs = attempt === 1 ? diffNonNegMs(createdMs, startedMs) : 0;
    const flagged =
      wallExecMs > slowThresholdMs || queueMs > slowThresholdMs || (attempt >= 2 && wallExecMs > 0);
    return { inspect: flagged, cachePermanently: true };
  }

  const startRef = startedMs ?? createdMs;
  const activeLong =
    (status === "in_progress" || status === "queued") &&
    startRef !== null &&
    observedAtMs - startRef > ACTIVE_RUN_LONG_THRESHOLD_MS;
  return { inspect: activeLong, cachePermanently: false };
}

function hasMoreJobPages(
  hasNextPage: boolean | undefined,
  pageLen: number,
  totalObserved: number,
  totalCount: number | null,
): boolean {
  if (hasNextPage) return true;
  if (hasNextPage !== undefined || pageLen < JOBS_PER_PAGE) return false;
  return totalCount === null || totalObserved < totalCount;
}

async function fetchPaginatedRunJobs(
  client: GitHubEtagClient,
  baseRoute: string,
  maxJobPages: number,
): Promise<{ readonly rawJobs: Record<string, unknown>[]; readonly truncated: boolean }> {
  const rawJobs: Record<string, unknown>[] = [];
  for (let page = 1; page <= maxJobPages; page += 1) {
    const route = `${baseRoute}&page=${page}`;
    const res = await client.getJson<{ total_count?: number; jobs?: Record<string, unknown>[] }>(
      route,
    );
    const pageJobs = Array.isArray(res.data?.jobs) ? res.data.jobs : [];
    rawJobs.push(...pageJobs);
    const totalCount =
      typeof res.data?.total_count === "number" && Number.isFinite(res.data.total_count)
        ? res.data.total_count
        : null;
    if (hasMoreJobPages(res.hasNextPage, pageJobs.length, rawJobs.length, totalCount)) {
      if (page === maxJobPages) return { rawJobs, truncated: true };
      continue;
    }
    return { rawJobs, truncated: totalCount !== null && totalCount > rawJobs.length };
  }
  return { rawJobs, truncated: false };
}

interface PendingJobFetchItem {
  readonly runId: number;
  readonly attempt: number;
  readonly runKey: string;
  readonly cacheKey: string;
  readonly cachePermanently: boolean;
}

type CompletedJobCache = ReturnType<typeof createLruCache<string, JobLevelTimingSummary | null>>;

function planRunJobFetches(
  params: CollectRunsParams,
  out: Map<string, JobLevelTimingSummary>,
  completedCache: CompletedJobCache,
  maxColdFetches: number,
): PendingJobFetchItem[] {
  const threshold = params.slowThresholdMs ?? DEFAULT_SLOW_THRESHOLD_MS;
  const toFetch: PendingJobFetchItem[] = [];
  for (const run of params.runs) {
    if (!run || typeof run !== "object" || typeof run.id !== "number") continue;
    const attempt = parseRunAttempt(run.run_attempt);
    const runKey = `${run.id}:${attempt}`;
    const cacheKey = `${params.repoKey}:${runKey}`;
    const cached = completedCache.get(cacheKey);
    if (cached !== undefined) {
      if (cached !== null) out.set(runKey, cached);
      continue;
    }
    if (toFetch.length >= maxColdFetches) continue;
    const decision = shouldInspectRunJobs(run, params.observedAtMs, threshold);
    if (!decision.inspect) continue;
    toFetch.push({
      runId: run.id,
      attempt,
      runKey,
      cacheKey,
      cachePermanently: decision.cachePermanently,
    });
  }
  return toFetch;
}

export function createJobTimingFetcher(
  client: GitHubEtagClient,
  options: {
    readonly maxColdFetchesPerCycle?: number;
    readonly maxJobPages?: number;
    readonly onLimit?: (repository: string, message: string) => void;
  } = {},
): JobTimingFetcher {
  const completedCache = createLruCache<string, JobLevelTimingSummary | null>(
    MAX_CACHED_JOB_TIMINGS,
    MAX_CACHED_JOB_BYTES,
  );
  const maxColdFetches = Math.max(
    1,
    options.maxColdFetchesPerCycle ?? DEFAULT_MAX_COLD_JOB_FETCHES_PER_CYCLE,
  );
  const maxJobPages = Math.max(1, options.maxJobPages ?? DEFAULT_MAX_JOB_PAGES);
  const onLimit = options.onLimit;

  async function collectForRuns(
    params: CollectRunsParams,
  ): Promise<ReadonlyMap<string, JobLevelTimingSummary>> {
    const out = new Map<string, JobLevelTimingSummary>();
    const toFetch = planRunJobFetches(params, out, completedCache, maxColdFetches);
    if (toFetch.length === 0) return out;

    const repoPrefix = `/repos/${encodeURIComponent(params.owner)}/${encodeURIComponent(params.repo)}`;
    const fetched = await runWithConcurrency(toFetch, 4, async (item) => {
      const baseRoute =
        item.attempt >= 2
          ? `${repoPrefix}/actions/runs/${item.runId}/attempts/${item.attempt}/jobs?per_page=${JOBS_PER_PAGE}`
          : `${repoPrefix}/actions/runs/${item.runId}/jobs?per_page=${JOBS_PER_PAGE}`;
      try {
        const { rawJobs, truncated } = await fetchPaginatedRunJobs(client, baseRoute, maxJobPages);
        if (truncated) {
          onLimit?.(
            params.repoKey,
            `Jobs · run ${item.runId} truncated after ${rawJobs.length} jobs`,
          );
          return { runKey: item.runKey, summary: null };
        }
        const summary = computeJobLevelRunTiming(rawJobs);
        if (item.cachePermanently) {
          completedCache.set(item.cacheKey, summary, estimateJsonBytes(summary ?? {}));
        }
        return { runKey: item.runKey, summary };
      } catch {
        return { runKey: item.runKey, summary: null };
      }
    });

    for (const entry of fetched) {
      if (entry.summary) out.set(entry.runKey, entry.summary);
    }
    return out;
  }

  return Object.freeze({
    collectForRuns,
    size: () => completedCache.size(),
  });
}

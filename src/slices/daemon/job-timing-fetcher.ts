/**
 * Selective, permanently-cached GitHub Actions `/actions/runs/{id}/jobs` timing extractor.
 * Computes exact `initialQueueWaitMs`, `interJobHopWaitMs`, and `trueJobExecMs` per run.
 */

import { runWithConcurrency } from "./concurrency.ts";
import type { GitHubEtagClient } from "./github-etag-client.ts";
import { createLruCache, estimateJsonBytes } from "./lru-cache.ts";

const MAX_CACHED_JOB_TIMINGS = 2048;
const MAX_CACHED_JOB_BYTES = 8 * 1024 * 1024;
const DEFAULT_MAX_COLD_JOB_FETCHES_PER_CYCLE = 8;
const ACTIVE_RUN_LONG_THRESHOLD_MS = 600_000;
const DEFAULT_SLOW_THRESHOLD_MS = 300_000;

export interface PerJobTiming {
  readonly id: number;
  readonly name: string;
  readonly queueWaitMs: number;
  readonly execDurationMs: number;
  readonly url?: string;
}

export interface JobLevelTimingSummary {
  readonly initialQueueWaitMs: number;
  readonly interJobHopWaitMs: number;
  readonly totalQueueWaitMs: number;
  readonly trueJobExecMs: number;
  readonly jobs: readonly PerJobTiming[];
}

function parseIsoMs(raw: unknown): number | null {
  if (typeof raw !== "string" || raw.trim() === "") return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Compute exact initial queue wait, inter-job hop wait, and true job execution time
 * from a GitHub Actions `/actions/runs/{id}/jobs` payload.
 */
export function computeJobLevelRunTiming(
  rawJobs: readonly Record<string, unknown>[],
): JobLevelTimingSummary | null {
  const parsed: Array<{
    readonly id: number;
    readonly name: string;
    readonly createdMs: number;
    readonly startedMs: number;
    readonly completedMs: number | null;
    readonly queueWaitMs: number;
    readonly execDurationMs: number;
    readonly url?: string;
  }> = [];

  for (const job of rawJobs) {
    if (!job || typeof job !== "object") continue;
    const status = typeof job.status === "string" ? job.status.trim().toLowerCase() : "";
    const conclusion =
      typeof job.conclusion === "string" ? job.conclusion.trim().toLowerCase() : "";
    if (conclusion === "skipped" || conclusion === "cancelled") continue;
    const createdMs = parseIsoMs(job.created_at);
    const startedMs = parseIsoMs(job.started_at);
    if (createdMs === null || startedMs === null) continue;
    const completedMs = status === "completed" ? parseIsoMs(job.completed_at) : null;
    const queueWaitMs = Math.max(0, startedMs - createdMs);
    const execDurationMs =
      completedMs !== null && completedMs >= startedMs ? completedMs - startedMs : 0;
    const id = typeof job.id === "number" && Number.isFinite(job.id) ? job.id : parsed.length + 1;
    const name =
      typeof job.name === "string" && job.name.trim() !== "" ? job.name.trim() : `job-${id}`;
    const url =
      typeof job.html_url === "string" && job.html_url.trim() !== ""
        ? job.html_url.trim()
        : undefined;
    parsed.push({
      id,
      name,
      createdMs,
      startedMs,
      completedMs,
      queueWaitMs,
      execDurationMs,
      ...(url ? { url } : {}),
    });
  }

  if (parsed.length === 0) return null;
  parsed.sort((a, b) => a.startedMs - b.startedMs || a.createdMs - b.createdMs || a.id - b.id);

  const initialQueueWaitMs = parsed[0]?.queueWaitMs ?? 0;
  let interJobHopWaitMs = 0;
  let trueJobExecMs = 0;
  const jobs: PerJobTiming[] = [];

  for (let i = 0; i < parsed.length; i += 1) {
    const item = parsed[i];
    if (!item) continue;
    if (i > 0) interJobHopWaitMs += item.queueWaitMs;
    trueJobExecMs += item.execDurationMs;
    jobs.push(
      Object.freeze({
        id: item.id,
        name: item.name,
        queueWaitMs: item.queueWaitMs,
        execDurationMs: item.execDurationMs,
        ...(item.url ? { url: item.url } : {}),
      }),
    );
  }

  return Object.freeze({
    initialQueueWaitMs,
    interJobHopWaitMs,
    totalQueueWaitMs: initialQueueWaitMs + interJobHopWaitMs,
    trueJobExecMs,
    jobs: Object.freeze(jobs),
  });
}

export interface JobTimingFetcher {
  readonly collectForRuns: (params: {
    readonly owner: string;
    readonly repo: string;
    readonly repoKey: string;
    readonly runs: readonly Record<string, unknown>[];
    readonly observedAtMs: number;
    readonly slowThresholdMs?: number;
  }) => Promise<ReadonlyMap<string, JobLevelTimingSummary>>;
  readonly size: () => number;
}

function shouldInspectRunJobs(
  run: Record<string, unknown>,
  observedAtMs: number,
  slowThresholdMs: number,
): { readonly inspect: boolean; readonly cachePermanently: boolean } {
  const status = typeof run.status === "string" ? run.status.trim().toLowerCase() : "";
  const conclusion = typeof run.conclusion === "string" ? run.conclusion.trim().toLowerCase() : "";
  const startedMs = parseIsoMs(run.run_started_at);
  const createdMs = parseIsoMs(run.created_at);
  const updatedMs = parseIsoMs(run.updated_at);
  const attempt =
    typeof run.run_attempt === "number" && Number.isFinite(run.run_attempt) && run.run_attempt >= 1
      ? Math.floor(run.run_attempt)
      : 1;

  if (status === "completed") {
    if (conclusion === "skipped" || conclusion === "cancelled") {
      return { inspect: false, cachePermanently: false };
    }
    const wallExecMs =
      startedMs !== null && updatedMs !== null && updatedMs >= startedMs
        ? updatedMs - startedMs
        : 0;
    const queueMs =
      attempt === 1 && createdMs !== null && startedMs !== null && startedMs >= createdMs
        ? startedMs - createdMs
        : 0;
    const flagged =
      wallExecMs > slowThresholdMs || queueMs > slowThresholdMs || (attempt >= 2 && wallExecMs > 0);
    return { inspect: flagged, cachePermanently: true };
  }

  if (status === "in_progress" || status === "queued") {
    const startRef = startedMs ?? createdMs;
    if (startRef !== null && observedAtMs - startRef > ACTIVE_RUN_LONG_THRESHOLD_MS) {
      return { inspect: true, cachePermanently: false };
    }
  }
  return { inspect: false, cachePermanently: false };
}

/**
 * Create a selective, permanently-cached `/actions/runs/{id}/jobs` fetcher.
 */
export function createJobTimingFetcher(
  client: GitHubEtagClient,
  options: { readonly maxColdFetchesPerCycle?: number } = {},
): JobTimingFetcher {
  const completedCache = createLruCache<string, JobLevelTimingSummary | null>(
    MAX_CACHED_JOB_TIMINGS,
    MAX_CACHED_JOB_BYTES,
  );
  const maxColdFetches = Math.max(
    1,
    options.maxColdFetchesPerCycle ?? DEFAULT_MAX_COLD_JOB_FETCHES_PER_CYCLE,
  );

  async function collectForRuns(params: {
    readonly owner: string;
    readonly repo: string;
    readonly repoKey: string;
    readonly runs: readonly Record<string, unknown>[];
    readonly observedAtMs: number;
    readonly slowThresholdMs?: number;
  }): Promise<ReadonlyMap<string, JobLevelTimingSummary>> {
    const threshold = params.slowThresholdMs ?? DEFAULT_SLOW_THRESHOLD_MS;
    const out = new Map<string, JobLevelTimingSummary>();
    const toFetch: Array<{
      readonly runId: number;
      readonly attempt: number;
      readonly runKey: string;
      readonly cacheKey: string;
      readonly cachePermanently: boolean;
    }> = [];

    for (const run of params.runs) {
      if (!run || typeof run !== "object" || typeof run.id !== "number") continue;
      const attempt =
        typeof run.run_attempt === "number" &&
        Number.isFinite(run.run_attempt) &&
        run.run_attempt >= 1
          ? Math.floor(run.run_attempt)
          : 1;
      const runKey = `${run.id}:${attempt}`;
      const cacheKey = `${params.repoKey}:${runKey}`;
      const cached = completedCache.get(cacheKey);
      if (cached !== undefined) {
        if (cached !== null) out.set(runKey, cached);
        continue;
      }
      if (toFetch.length >= maxColdFetches) continue;
      const decision = shouldInspectRunJobs(run, params.observedAtMs, threshold);
      if (decision.inspect) {
        toFetch.push({
          runId: run.id,
          attempt,
          runKey,
          cacheKey,
          cachePermanently: decision.cachePermanently,
        });
      }
    }

    if (toFetch.length === 0) return out;

    const repoPrefix = `/repos/${encodeURIComponent(params.owner)}/${encodeURIComponent(params.repo)}`;
    const fetched = await runWithConcurrency(toFetch, 4, async (item) => {
      const route =
        item.attempt >= 2
          ? `${repoPrefix}/actions/runs/${item.runId}/attempts/${item.attempt}/jobs?per_page=100`
          : `${repoPrefix}/actions/runs/${item.runId}/jobs?per_page=100`;
      try {
        const res = await client.getJson<{ jobs?: Record<string, unknown>[] }>(route);
        const rawJobs = Array.isArray(res.data?.jobs) ? res.data.jobs : [];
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

/**
 * Workflow run timing extraction and 0ms OTel artifact duration backfill helpers.
 */

export {
  computeJobLevelRunTiming,
  type JobLevelTimingSummary,
} from "./job-timing-fetcher.ts";
export { parseIsoMs } from "./telemetry-since.ts";

import { mapRecordSpans, parsePositiveRunAttempt, readSpanRunRef } from "./otlp-record-spans.ts";
import { parseIsoMs } from "./telemetry-since.ts";

const NANOS_PER_MS = 1_000_000n;

export interface WorkflowRunTiming {
  readonly startMs: number;
  readonly endMs: number;
  readonly durationMs: number;
  readonly execStartMs?: number | null;
  readonly execDurationMs?: number | null;
  readonly url?: string;
}

export interface ExtractedRunTiming {
  readonly startMs: number | null;
  readonly endMs: number | null;
  readonly durationMs: number | null;
}

/**
 * Extract real workflow run timing, preferring `run_started_at -> updated_at`
 * and falling back to `created_at -> updated_at` when missing or zero-length.
 */
export function extractWorkflowRunTiming(run: Record<string, unknown>): ExtractedRunTiming {
  const endMs = parseIsoMs(run.updated_at);
  const startedMs = parseIsoMs(run.run_started_at);
  const createdMs = parseIsoMs(run.created_at);

  if (startedMs !== null && endMs !== null && endMs > startedMs) {
    return { startMs: startedMs, endMs, durationMs: endMs - startedMs };
  }
  if (createdMs !== null && endMs !== null && endMs > createdMs) {
    return { startMs: createdMs, endMs, durationMs: endMs - createdMs };
  }
  const fallbackStart = startedMs ?? createdMs;
  if (fallbackStart !== null && endMs !== null && endMs >= fallbackStart) {
    return {
      startMs: fallbackStart,
      endMs,
      durationMs: endMs - fallbackStart,
    };
  }
  return { startMs: fallbackStart, endMs, durationMs: null };
}

/**
 * Extract actual job execution duration (`run_started_at -> updated_at`) without
 * falling back to `created_at -> updated_at` (which conflates runner queue wait
 * with slow test execution). Returns `null` if either timestamp is missing or inverted.
 */
export function extractExecutionDurationMs(run: Record<string, unknown>): number | null {
  const startedMs = parseIsoMs(run.run_started_at);
  const endMs = parseIsoMs(run.updated_at);
  if (startedMs === null || endMs === null || endMs < startedMs) {
    return null;
  }
  return Math.max(0, endMs - startedMs);
}

/**
 * Extract runner queue wait duration (`created_at -> run_started_at`), clamped at `>= 0`.
 * Returns `null` when timestamps are missing or when `run_attempt >= 2` (GitHub retains
 * attempt-1 `created_at` on re-runs, which would fabricate multi-hour queue waits).
 */
export function extractQueueWaitMs(run: Record<string, unknown>): number | null {
  const attempt = parsePositiveRunAttempt(run.run_attempt);
  if (attempt !== null && attempt >= 2) {
    return null;
  }
  const createdMs = parseIsoMs(run.created_at);
  const startedMs = parseIsoMs(run.run_started_at);
  if (createdMs === null || startedMs === null) {
    return null;
  }
  return Math.max(0, startedMs - createdMs);
}

/**
 * Build a map of positive workflow run timings keyed by `<runId>:<attempt>`.
 */
export function collectPositiveRunTimings(
  runs: readonly Record<string, unknown>[],
): Map<string, WorkflowRunTiming> {
  const out = new Map<string, WorkflowRunTiming>();
  for (const run of runs) {
    if (!run || typeof run !== "object") continue;
    if (typeof run.id !== "number") continue;
    const status = typeof run.status === "string" ? run.status.toLowerCase() : "";
    if (status !== "completed") continue;
    const timing = extractWorkflowRunTiming(run);
    const execStartMs = parseIsoMs(run.run_started_at);
    const execDurationMs = extractExecutionDurationMs(run);
    const htmlUrl =
      typeof run.html_url === "string" && run.html_url.trim() !== ""
        ? run.html_url.trim()
        : undefined;
    if (
      timing.startMs !== null &&
      timing.endMs !== null &&
      timing.durationMs !== null &&
      timing.durationMs > 0
    ) {
      const attempt = parsePositiveRunAttempt(run.run_attempt) ?? 1;
      out.set(`${run.id}:${attempt}`, {
        startMs: timing.startMs,
        endMs: timing.endMs,
        durationMs: timing.durationMs,
        execStartMs,
        execDurationMs,
        ...(htmlUrl ? { url: htmlUrl } : {}),
      });
    }
  }
  return out;
}

function lookupRunTiming(
  runTimingById: ReadonlyMap<string, WorkflowRunTiming>,
  runId: string,
  attempt: number,
): WorkflowRunTiming | undefined {
  return runTimingById.get(`${runId}:${attempt}`) ?? runTimingById.get(runId);
}

function spanNeedsDurationBackfill(span: Record<string, unknown>): boolean {
  if (!span.startTimeUnixNano || !span.endTimeUnixNano) return true;
  try {
    const startNs = BigInt(String(span.startTimeUnixNano));
    const endNs = BigInt(String(span.endTimeUnixNano));
    return endNs <= startNs;
  } catch {
    return true;
  }
}

function resolveBackfillStartMs(timing: WorkflowRunTiming): number | null {
  const { execStartMs, execDurationMs } = timing;
  if (execDurationMs === undefined) return timing.startMs;
  return execDurationMs !== null && execDurationMs > 0 ? (execStartMs ?? null) : null;
}

function toUnixNano(ms: number): string {
  return String(BigInt(Math.max(0, Math.round(ms))) * NANOS_PER_MS);
}

function backfillSpanTiming(
  span: Record<string, unknown>,
  runTimingById: ReadonlyMap<string, WorkflowRunTiming>,
): Record<string, unknown> {
  if (!spanNeedsDurationBackfill(span)) return span;
  const runRef = readSpanRunRef(span.attributes);
  if (!runRef) return span;
  const timing = lookupRunTiming(runTimingById, runRef.runId, runRef.attempt ?? 1);
  const startMs = timing ? resolveBackfillStartMs(timing) : null;
  if (!timing || startMs === null) return span;
  return Object.freeze({
    ...span,
    startTimeUnixNano: toUnixNano(startMs),
    endTimeUnixNano: toUnixNano(timing.endMs),
  });
}

/**
 * Backfill 0ms OTLP artifact spans and `lane-outcome` records using real GitHub Actions
 * workflow run durations matched by `runId`.
 */
export function enrichArtifactRecordsWithRunTiming(
  records: readonly Record<string, unknown>[],
  runTimingById: ReadonlyMap<string, WorkflowRunTiming>,
): Record<string, unknown>[] {
  if (runTimingById.size === 0) return [...records];
  return records.map((rec) => {
    if (!rec || typeof rec !== "object") return rec;
    if (Array.isArray(rec.resourceSpans)) {
      return mapRecordSpans(rec, (span) => backfillSpanTiming(span, runTimingById));
    }
    if (rec.kind === "lane-outcome" && rec.runId != null) {
      const attempt = parsePositiveRunAttempt(rec.runAttempt) ?? 1;
      const timing = lookupRunTiming(runTimingById, String(rec.runId).trim(), attempt);
      if (timing) {
        const currentDur = typeof rec.durationMs === "number" ? rec.durationMs : 0;
        const backfillDur =
          timing.execDurationMs === undefined ? timing.durationMs : timing.execDurationMs;
        const shouldBackfillDur = currentDur <= 0 && backfillDur !== null && backfillDur > 0;
        const shouldBackfillUrl =
          typeof rec.url !== "string" && typeof timing.url === "string" && timing.url !== "";
        if (shouldBackfillDur || shouldBackfillUrl) {
          return Object.freeze({
            ...rec,
            ...(shouldBackfillDur ? { durationMs: backfillDur } : {}),
            ...(shouldBackfillUrl ? { url: timing.url } : {}),
          });
        }
      }
    }
    return rec;
  });
}

/**
 * Collect `repo#prNumber` keys already covered by artifact or file `pr-ci-hold` events.
 */
export function collectCoveredCiHoldKeys(events: readonly Record<string, unknown>[]): Set<string> {
  const covered = new Set<string>();
  for (const ev of events) {
    if (!ev || typeof ev !== "object" || ev.kind !== "pr-ci-hold") continue;
    const rawPr = ev.prNumber ?? (ev.entityKind === "pr" ? ev.entityId : undefined) ?? ev.pr;
    const prNum =
      typeof rawPr === "number"
        ? rawPr
        : typeof rawPr === "string" && /^\d+$/u.test(rawPr.trim())
          ? Number(rawPr.trim())
          : null;
    if (prNum === null || !Number.isFinite(prNum)) continue;
    const repoName =
      typeof ev.repository === "string" && ev.repository.trim() !== "" ? ev.repository.trim() : "*";
    covered.add(`${repoName}#${prNum}`);
  }
  return covered;
}

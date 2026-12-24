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

export function extractExecutionDurationMs(run: Record<string, unknown>): number | null {
  const startedMs = parseIsoMs(run.run_started_at);
  const endMs = parseIsoMs(run.updated_at);
  if (startedMs === null || endMs === null || endMs < startedMs) {
    return null;
  }
  return Math.max(0, endMs - startedMs);
}

export function extractQueueWaitMs(run: Record<string, unknown>): number | null {
  const attempt = parsePositiveRunAttempt(run.run_attempt);
  const rerunKeepsFirstAttemptCreatedAt = attempt !== null && attempt >= 2;
  if (rerunKeepsFirstAttemptCreatedAt) {
    return null;
  }
  const createdMs = parseIsoMs(run.created_at);
  const startedMs = parseIsoMs(run.run_started_at);
  if (createdMs === null || startedMs === null) {
    return null;
  }
  return Math.max(0, startedMs - createdMs);
}

function isCompletedRun(run: Record<string, unknown>): boolean {
  return typeof run.status === "string" && run.status.toLowerCase() === "completed";
}

function nonBlankText(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

function readPositiveRunTiming(run: Record<string, unknown>): WorkflowRunTiming | null {
  const { startMs, endMs, durationMs } = extractWorkflowRunTiming(run);
  if (startMs === null || endMs === null || durationMs === null || durationMs <= 0) return null;
  const url = nonBlankText(run.html_url);
  return {
    startMs,
    endMs,
    durationMs,
    execStartMs: parseIsoMs(run.run_started_at),
    execDurationMs: extractExecutionDurationMs(run),
    ...(url === null ? {} : { url }),
  };
}

export function collectPositiveRunTimings(
  runs: readonly Record<string, unknown>[],
): Map<string, WorkflowRunTiming> {
  const out = new Map<string, WorkflowRunTiming>();
  for (const run of runs) {
    if (!run || typeof run.id !== "number" || !isCompletedRun(run)) continue;
    const timing = readPositiveRunTiming(run);
    if (timing === null) continue;
    out.set(`${run.id}:${parsePositiveRunAttempt(run.run_attempt) ?? 1}`, timing);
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

function missingOutcomeDuration(
  rec: Record<string, unknown>,
  timing: WorkflowRunTiming,
): number | null {
  if (typeof rec.durationMs === "number" && rec.durationMs > 0) return null;
  const durationMs =
    timing.execDurationMs === undefined ? timing.durationMs : timing.execDurationMs;
  return durationMs !== null && durationMs > 0 ? durationMs : null;
}

function backfillOutcomeTiming(
  rec: Record<string, unknown>,
  runTimingById: ReadonlyMap<string, WorkflowRunTiming>,
): Record<string, unknown> {
  const attempt = parsePositiveRunAttempt(rec.runAttempt) ?? 1;
  const timing = lookupRunTiming(runTimingById, String(rec.runId).trim(), attempt);
  if (!timing) return rec;
  const durationMs = missingOutcomeDuration(rec, timing);
  const url = typeof rec.url === "string" ? undefined : timing.url;
  if (durationMs === null && !url) return rec;
  return Object.freeze({
    ...rec,
    ...(durationMs === null ? {} : { durationMs }),
    ...(url ? { url } : {}),
  });
}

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
    const isOutcomeOfRun = rec.kind === "lane-outcome" && rec.runId != null;
    return isOutcomeOfRun ? backfillOutcomeTiming(rec, runTimingById) : rec;
  });
}

function readHoldPrNumber(ev: Record<string, unknown>): number | null {
  const raw = ev.prNumber ?? (ev.entityKind === "pr" ? ev.entityId : undefined) ?? ev.pr;
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  if (typeof raw !== "string" || !/^\d+$/u.test(raw.trim())) return null;
  const parsed = Number(raw.trim());
  return Number.isFinite(parsed) ? parsed : null;
}

export function collectCoveredCiHoldKeys(events: readonly Record<string, unknown>[]): Set<string> {
  const covered = new Set<string>();
  for (const ev of events) {
    if (ev?.kind !== "pr-ci-hold") continue;
    const prNum = readHoldPrNumber(ev);
    if (prNum !== null) covered.add(`${nonBlankText(ev.repository) ?? "*"}#${prNum}`);
  }
  return covered;
}

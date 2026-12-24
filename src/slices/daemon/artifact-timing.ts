export {
  computeJobLevelRunTiming,
  type JobLevelTimingSummary,
} from "./job-timing-fetcher.ts";
export { parseIsoMs } from "./telemetry-since.ts";

import { parseUnixNanoMs } from "../../shared/otlp-span-outcomes.ts";
import { tryNormalizeOutcomeToken } from "../../shared/telemetry-schema-records.ts";
import { asObj, readTrimmedStr } from "../../shared/telemetry-usage.ts";
import {
  collectRecordSpans,
  mapRecordSpans,
  parsePositiveRunAttempt,
  readSpanRunRef,
} from "./otlp-record-spans.ts";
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

function extractCompletedRunTimingEntry(
  run: Record<string, unknown>,
): readonly [string, WorkflowRunTiming] | null {
  if (!run || typeof run !== "object" || typeof run.id !== "number") return null;
  if (typeof run.status !== "string" || run.status.toLowerCase() !== "completed") return null;
  const timing = extractWorkflowRunTiming(run);
  if (
    timing.startMs === null ||
    timing.endMs === null ||
    timing.durationMs === null ||
    timing.durationMs <= 0
  ) {
    return null;
  }
  const htmlUrl = readTrimmedStr(run.html_url);
  const attempt = parsePositiveRunAttempt(run.run_attempt) ?? 1;
  return [
    `${run.id}:${attempt}`,
    {
      startMs: timing.startMs,
      endMs: timing.endMs,
      durationMs: timing.durationMs,
      execStartMs: parseIsoMs(run.run_started_at),
      execDurationMs: extractExecutionDurationMs(run),
      ...(htmlUrl ? { url: htmlUrl } : {}),
    },
  ];
}

export function collectPositiveRunTimings(
  runs: readonly Record<string, unknown>[],
): Map<string, WorkflowRunTiming> {
  const out = new Map<string, WorkflowRunTiming>();
  for (const run of runs) {
    const entry = extractCompletedRunTimingEntry(run);
    if (entry) out.set(entry[0], entry[1]);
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

function readPositiveSpanBounds(
  span: Record<string, unknown>,
): { readonly startMs: number; readonly endMs: number } | null {
  const startMs = parseUnixNanoMs(span.startTimeUnixNano);
  const endMs = parseUnixNanoMs(span.endTimeUnixNano);
  if (startMs !== null && endMs !== null && endMs > startMs) return { startMs, endMs };
  return null;
}

interface DerivedChildTimings {
  readonly derivedByRunKey: ReadonlyMap<string, WorkflowRunTiming>;
  readonly derivedBySpanId: ReadonlyMap<string, WorkflowRunTiming>;
  readonly rootCountByRunKey: ReadonlyMap<string, number>;
}

function mergeEnvelope(
  map: Map<string, { startMs: number; endMs: number }>,
  key: string,
  bounds: { readonly startMs: number; readonly endMs: number },
): void {
  const prev = map.get(key);
  map.set(key, {
    startMs: prev ? Math.min(prev.startMs, bounds.startMs) : bounds.startMs,
    endMs: prev ? Math.max(prev.endMs, bounds.endMs) : bounds.endMs,
  });
}

function toTimingMap(
  envelopes: ReadonlyMap<string, { readonly startMs: number; readonly endMs: number }>,
): Map<string, WorkflowRunTiming> {
  const out = new Map<string, WorkflowRunTiming>();
  for (const [key, env] of envelopes) {
    const durationMs = env.endMs - env.startMs;
    if (durationMs > 0) out.set(key, { startMs: env.startMs, endMs: env.endMs, durationMs });
  }
  return out;
}

function recordChildSpanTiming(
  span: Record<string, unknown>,
  runEnvelopes: Map<string, { startMs: number; endMs: number }>,
  spanEnvelopes: Map<string, { startMs: number; endMs: number }>,
  rootCountByRunKey: Map<string, number>,
): void {
  const runRef = readSpanRunRef(span.attributes);
  if (!runRef) return;
  const runKey = `${runRef.runId}:${runRef.attempt ?? 1}`;
  const parentId = readTrimmedStr(span.parentSpanId);
  if (!parentId) rootCountByRunKey.set(runKey, (rootCountByRunKey.get(runKey) ?? 0) + 1);
  const bounds = readPositiveSpanBounds(span);
  if (!bounds) return;
  mergeEnvelope(runEnvelopes, runKey, bounds);
  if (parentId) mergeEnvelope(spanEnvelopes, `${parentId}\0${runKey}`, bounds);
}

function collectChildSpanTimings(records: readonly Record<string, unknown>[]): DerivedChildTimings {
  const runEnvelopes = new Map<string, { startMs: number; endMs: number }>();
  const spanEnvelopes = new Map<string, { startMs: number; endMs: number }>();
  const rootCountByRunKey = new Map<string, number>();
  for (const rec of records) {
    if (!rec || typeof rec !== "object" || !Array.isArray(rec.resourceSpans)) continue;
    for (const span of collectRecordSpans(rec)) {
      recordChildSpanTiming(span, runEnvelopes, spanEnvelopes, rootCountByRunKey);
    }
  }
  return {
    derivedByRunKey: toTimingMap(runEnvelopes),
    derivedBySpanId: toTimingMap(spanEnvelopes),
    rootCountByRunKey,
  };
}

function normalizeSpanOutcomeAttributes(attributes: unknown): unknown {
  if (!Array.isArray(attributes)) return attributes;
  let changed = false;
  const next = attributes.map((entry) => {
    const attr = asObj(entry);
    if (attr?.key !== "cicd.pipeline.task.run.result") return entry;
    const val = asObj(attr.value);
    if (!val || typeof val.stringValue !== "string") return entry;
    const normalized = tryNormalizeOutcomeToken(val.stringValue);
    if (normalized === undefined || normalized === val.stringValue) return entry;
    changed = true;
    return Object.freeze({ ...attr, value: Object.freeze({ ...val, stringValue: normalized }) });
  });
  return changed ? Object.freeze(next) : attributes;
}

function lookupDerivedWrapperTiming(
  baseSpan: Record<string, unknown>,
  runKey: string,
  derived: DerivedChildTimings,
): WorkflowRunTiming | undefined {
  const spanId = readTrimmedStr(baseSpan.spanId);
  const fromDirectChild = spanId ? derived.derivedBySpanId.get(`${spanId}\0${runKey}`) : undefined;
  if (fromDirectChild) return fromDirectChild;
  const isSoleRoot =
    !readTrimmedStr(baseSpan.parentSpanId) && derived.rootCountByRunKey.get(runKey) === 1;
  return isSoleRoot ? derived.derivedByRunKey.get(runKey) : undefined;
}

function backfillSpanTiming(
  span: Record<string, unknown>,
  runTimingById: ReadonlyMap<string, WorkflowRunTiming>,
  derived: DerivedChildTimings,
): Record<string, unknown> {
  const nextAttrs = normalizeSpanOutcomeAttributes(span.attributes);
  const baseSpan: Record<string, unknown> =
    nextAttrs === span.attributes ? span : Object.freeze({ ...span, attributes: nextAttrs });
  if (!spanNeedsDurationBackfill(baseSpan)) return baseSpan;
  const runRef = readSpanRunRef(baseSpan.attributes);
  if (!runRef) return baseSpan;
  const attempt = runRef.attempt ?? 1;
  const runKey = `${runRef.runId}:${attempt}`;
  const timing =
    lookupRunTiming(runTimingById, runRef.runId, attempt) ??
    lookupDerivedWrapperTiming(baseSpan, runKey, derived);
  const startMs = timing ? resolveBackfillStartMs(timing) : null;
  if (!timing || startMs === null) return baseSpan;
  return Object.freeze({
    ...baseSpan,
    startTimeUnixNano: toUnixNano(startMs),
    endTimeUnixNano: toUnixNano(timing.endMs),
  });
}

function lookupDerivedOutcomeTiming(
  rec: Record<string, unknown>,
  runKey: string,
  derived: DerivedChildTimings,
): WorkflowRunTiming | undefined {
  const spanId = readTrimmedStr(rec.spanId);
  const bySpan = spanId ? derived.derivedBySpanId.get(`${spanId}\0${runKey}`) : undefined;
  if (bySpan) return bySpan;
  return derived.rootCountByRunKey.get(runKey) === 1
    ? derived.derivedByRunKey.get(runKey)
    : undefined;
}

function backfillLaneOutcomeRecord(
  rec: Record<string, unknown>,
  runTimingById: ReadonlyMap<string, WorkflowRunTiming>,
  derived: DerivedChildTimings,
): Record<string, unknown> {
  if (rec.kind !== "lane-outcome" || rec.runId == null) return rec;
  const attempt = parsePositiveRunAttempt(rec.runAttempt) ?? 1;
  const runId = String(rec.runId).trim();
  const runKey = `${runId}:${attempt}`;
  const timing =
    lookupRunTiming(runTimingById, runId, attempt) ??
    lookupDerivedOutcomeTiming(rec, runKey, derived);
  if (!timing) return rec;
  const currentDur = typeof rec.durationMs === "number" ? rec.durationMs : 0;
  const backfillDur =
    timing.execDurationMs === undefined ? timing.durationMs : timing.execDurationMs;
  const shouldBackfillDur = currentDur <= 0 && backfillDur !== null && backfillDur > 0;
  const shouldBackfillUrl =
    typeof rec.url !== "string" && typeof timing.url === "string" && timing.url !== "";
  if (!shouldBackfillDur && !shouldBackfillUrl) return rec;
  return Object.freeze({
    ...rec,
    ...(shouldBackfillDur ? { durationMs: backfillDur } : {}),
    ...(shouldBackfillUrl ? { url: timing.url } : {}),
  });
}

const EMPTY_DERIVED_TIMINGS: DerivedChildTimings = {
  derivedByRunKey: new Map(),
  derivedBySpanId: new Map(),
  rootCountByRunKey: new Map(),
};

export function enrichArtifactRecordsWithRunTiming(
  records: readonly Record<string, unknown>[],
  runTimingById: ReadonlyMap<string, WorkflowRunTiming>,
  options: { readonly deriveFromChildSpans?: boolean } = {},
): Record<string, unknown>[] {
  const deriveFromChildren = options.deriveFromChildSpans ?? true;
  if (!deriveFromChildren && runTimingById.size === 0) return [...records];
  const derived = deriveFromChildren ? collectChildSpanTimings(records) : EMPTY_DERIVED_TIMINGS;
  return records.map((rec) => {
    if (!rec || typeof rec !== "object") return rec;
    if (Array.isArray(rec.resourceSpans)) {
      return mapRecordSpans(rec, (span) => backfillSpanTiming(span, runTimingById, derived));
    }
    return backfillLaneOutcomeRecord(rec, runTimingById, derived);
  });
}

function parsePrNumber(rawPr: unknown): number | null {
  if (typeof rawPr === "number" && Number.isFinite(rawPr)) return rawPr;
  if (typeof rawPr === "string" && /^\d+$/u.test(rawPr.trim())) {
    const parsed = Number(rawPr.trim());
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function extractCiHoldKey(ev: Record<string, unknown>): string | null {
  if (!ev || typeof ev !== "object" || ev.kind !== "pr-ci-hold") return null;
  const rawPr = ev.prNumber ?? (ev.entityKind === "pr" ? ev.entityId : undefined) ?? ev.pr;
  const prNum = parsePrNumber(rawPr);
  if (prNum === null) return null;
  const repoName = readTrimmedStr(ev.repository) ?? "*";
  return `${repoName}#${prNum}`;
}

export function collectCoveredCiHoldKeys(events: readonly Record<string, unknown>[]): Set<string> {
  const covered = new Set<string>();
  for (const ev of events) {
    const key = extractCiHoldKey(ev);
    if (key !== null) covered.add(key);
  }
  return covered;
}

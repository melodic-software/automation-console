/**
 * Reconcile OTLP `resourceSpans` span candidates against paired `lane-outcome`
 * and `workflow-run` records for KPI rollups without double-counting runs.
 * Zero Node builtins, zero I/O.
 */

import { extractOtlpSpanOutcomes, type OtlpSpanOutcomeCandidate } from "./otlp-span-outcomes.ts";
import { normalizeConsoleTelemetryRecord } from "./telemetry-normalizer.ts";
import { asObj, readTrimmedStr } from "./telemetry-schema-records.ts";

function usageTotal(usage: unknown): number {
  const u = asObj(usage);
  if (!u) return 0;
  let sum = 0;
  for (const key of [
    "input",
    "output",
    "cacheRead",
    "cacheCreation",
    "inputTokens",
    "outputTokens",
    "cacheReadTokens",
    "cacheCreationTokens",
  ]) {
    const v = u[key];
    if (typeof v === "number" && Number.isFinite(v) && v > 0) sum += v;
  }
  return sum;
}

function readPositiveNum(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function readCleanId(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return typeof value === "string" ? value.trim() : "";
}

function readAttemptStr(ev: Record<string, unknown>): string {
  for (const key of ["runAttempt", "attempt", "run_attempt"] as const) {
    const val = ev[key];
    if (typeof val === "number" && Number.isFinite(val) && val >= 1) return String(Math.floor(val));
    if (typeof val === "string" && /^\d+$/u.test(val.trim())) {
      const n = Number(val.trim());
      if (Number.isSafeInteger(n) && n >= 1) return String(n);
    }
  }
  return "1";
}

function outcomeHasMetrics(ev: Record<string, unknown>): boolean {
  return (
    usageTotal(ev.usage) > 0 ||
    readPositiveNum(ev.costUsd) > 0 ||
    (Array.isArray(ev.models) && ev.models.length > 0) ||
    readTrimmedStr(ev.credential) !== undefined
  );
}

function areReposCompatible(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const repoA = readTrimmedStr(a.repository, a.repo)?.toLowerCase();
  const repoB = readTrimmedStr(b.repository, b.repo)?.toLowerCase();
  if (!repoA || repoA === "unknown" || !repoB || repoB === "unknown") return true;
  return repoA === repoB;
}

function areSubIdsCompatible(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  for (const key of ["legId", "shardId"] as const) {
    const valA = readTrimmedStr(a[key]);
    const valB = readTrimmedStr(b[key]);
    if (valA && valB && valA !== valB) return false;
  }
  return true;
}

const POSITIVE_METRIC_KEYS = ["costUsd", "turns", "maxTurns", "durationMs"] as const;
const BACKFILL_STRING_KEYS = [
  "credential",
  "stopReason",
  "failureClass",
  "handoffReason",
  "fallbackReason",
  "entityKind",
  "entityId",
  "traceId",
  "spanId",
  "parentSpanId",
  "repository",
  "spendCategory",
] as const;

function readSpanKey(rec: Record<string, unknown>): string {
  const traceId = readCleanId(rec.traceId);
  const spanId = readCleanId(rec.spanId);
  return traceId && spanId ? `${traceId}:${spanId}` : "";
}

function hasNonEmptyModels(rec: Record<string, unknown>): boolean {
  return Array.isArray(rec.models) && rec.models.length > 0;
}

function mergePositiveMetricFields(
  existing: Record<string, unknown>,
  span: Record<string, unknown>,
  next: Record<string, unknown>,
): boolean {
  let changed = false;
  for (const key of POSITIVE_METRIC_KEYS) {
    const spanVal = readPositiveNum(span[key]);
    if (spanVal > 0 && readPositiveNum(existing[key]) === 0) {
      next[key] = spanVal;
      changed = true;
    }
  }
  return changed;
}

function mergeMissingStringFields(
  existing: Record<string, unknown>,
  span: Record<string, unknown>,
  next: Record<string, unknown>,
): boolean {
  let changed = false;
  for (const key of BACKFILL_STRING_KEYS) {
    const existingStr = readTrimmedStr(existing[key]);
    const spanStr = readTrimmedStr(span[key]);
    if (!existingStr && spanStr) {
      next[key] = spanStr;
      changed = true;
    }
  }
  return changed;
}

function shouldBackfillLane(
  existingLane: string | undefined,
  spanLane: string | undefined,
): boolean {
  return (
    (!existingLane || existingLane === "unknown") && Boolean(spanLane && spanLane !== "unknown")
  );
}

/**
 * Enrich an existing `lane-outcome` or `workflow-run` record with missing/stronger
 * telemetry metrics from a paired OTLP span candidate.
 */
export function enrichOutcomeFromSpan(
  existing: Record<string, unknown>,
  span: Record<string, unknown>,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...existing };
  let changed = false;

  if (usageTotal(span.usage) > usageTotal(existing.usage)) {
    next.usage = span.usage;
    changed = true;
  }
  if (mergePositiveMetricFields(existing, span, next)) changed = true;
  if (!hasNonEmptyModels(existing) && hasNonEmptyModels(span)) {
    next.models = span.models;
    changed = true;
  }
  if (mergeMissingStringFields(existing, span, next)) changed = true;
  if (existing.handoff === undefined && typeof span.handoff === "boolean") {
    next.handoff = span.handoff;
    changed = true;
  }
  const spanLane = readTrimmedStr(span.lane);
  if (shouldBackfillLane(readTrimmedStr(existing.lane), spanLane)) {
    next.lane = spanLane;
    changed = true;
  }
  return changed ? Object.freeze(next) : existing;
}

function isRunLaneEligible(
  ev: Record<string, unknown>,
  span: OtlpSpanOutcomeCandidate,
  runKey: { readonly runId: string; readonly attempt: string },
  alreadyEnriched: boolean,
): boolean {
  if (readCleanId(ev.runId) !== runKey.runId) return false;
  if (readAttemptStr(ev) !== runKey.attempt) return false;
  if (!areReposCompatible(ev, span.record)) return false;
  if (!areSubIdsCompatible(ev, span.record)) return false;
  return !(span.hasTelemetryMetrics && alreadyEnriched);
}

function canUseStageFallback(
  ev: Record<string, unknown>,
  span: OtlpSpanOutcomeCandidate,
  spanStage: string,
): boolean {
  if (spanStage === "" || spanStage === "unknown") return false;
  const evStage = readCleanId(ev.stage).toLowerCase();
  if (evStage !== spanStage) return false;
  if (!span.hasTelemetryMetrics) return true;
  const evLane = readCleanId(ev.lane).toLowerCase();
  return !outcomeHasMetrics(ev) && (evLane === evStage || evLane === "");
}

function findRunLaneMatch(
  outcomes: readonly number[],
  events: readonly Record<string, unknown>[],
  span: OtlpSpanOutcomeCandidate,
  pass2Enriched: ReadonlySet<number>,
): number | null {
  const spanRunId = readCleanId(span.record.runId);
  if (spanRunId === "") return null;
  const runKey = { runId: spanRunId, attempt: readAttemptStr(span.record) };
  const spanLane = readCleanId(span.record.lane).toLowerCase();
  const spanStage = readCleanId(span.record.stage).toLowerCase();
  const hasKnownLane = spanLane !== "" && spanLane !== "unknown";

  let stageFallbackIdx: number | null = null;
  for (const idx of outcomes) {
    const ev = events[idx];
    if (!ev || !isRunLaneEligible(ev, span, runKey, pass2Enriched.has(idx))) continue;
    if (hasKnownLane && readCleanId(ev.lane).toLowerCase() === spanLane) return idx;
    if (stageFallbackIdx === null && canUseStageFallback(ev, span, spanStage)) {
      stageFallbackIdx = idx;
    }
  }
  return stageFallbackIdx;
}

function mergeSpanCandidate(
  prev: OtlpSpanOutcomeCandidate,
  candidate: OtlpSpanOutcomeCandidate,
): OtlpSpanOutcomeCandidate {
  return {
    record: enrichOutcomeFromSpan(prev.record, candidate.record),
    hasTelemetryMetrics: prev.hasTelemetryMetrics || candidate.hasTelemetryMetrics,
    hasAnyGenAiUsage: prev.hasAnyGenAiUsage || candidate.hasAnyGenAiUsage,
    isSyntheticFallback: prev.isSyntheticFallback && candidate.isSyntheticFallback,
  };
}

function addOrMergeSpanCandidate(
  candidate: OtlpSpanOutcomeCandidate,
  spanCandidates: OtlpSpanOutcomeCandidate[],
  spanIndexByKey: Map<string, number>,
): void {
  const spanKey = readSpanKey(candidate.record);
  if (spanKey !== "") {
    const prevIdx = spanIndexByKey.get(spanKey);
    if (prevIdx !== undefined) {
      const prev = spanCandidates[prevIdx];
      if (prev) spanCandidates[prevIdx] = mergeSpanCandidate(prev, candidate);
      return;
    }
    spanIndexByKey.set(spanKey, spanCandidates.length);
  }
  spanCandidates.push(candidate);
}

function addNormalizedRecord(
  ev: Record<string, unknown>,
  normalized: Record<string, unknown>[],
  outcomeIndices: number[],
  outcomeIndexBySpanKey: Map<string, number>,
): void {
  const kind = typeof ev.kind === "string" ? ev.kind : "";
  if (kind !== "lane-outcome" && kind !== "workflow-run") {
    normalized.push(ev);
    return;
  }
  const spanKey = readSpanKey(ev);
  if (spanKey) {
    const existingIdx = outcomeIndexBySpanKey.get(spanKey);
    const existingEv = existingIdx === undefined ? undefined : normalized[existingIdx];
    if (existingIdx !== undefined && existingEv) {
      normalized[existingIdx] = enrichOutcomeFromSpan(existingEv, ev);
      return;
    }
  }
  const idx = normalized.length;
  normalized.push(ev);
  outcomeIndices.push(idx);
  if (spanKey) outcomeIndexBySpanKey.set(spanKey, idx);
}

interface SpanMatchState {
  readonly consumed: Set<number>;
  readonly metricEnriched: Set<number>;
}

function matchSpansBySpanKey(
  spanCandidates: readonly OtlpSpanOutcomeCandidate[],
  normalized: Record<string, unknown>[],
  outcomeIndexBySpanKey: ReadonlyMap<string, number>,
  state: SpanMatchState,
): void {
  for (let i = 0; i < spanCandidates.length; i += 1) {
    const candidate = spanCandidates[i];
    if (!candidate) continue;
    const spanKey = readSpanKey(candidate.record);
    if (!spanKey) continue;
    const matchedIdx = outcomeIndexBySpanKey.get(spanKey);
    const target = matchedIdx === undefined ? undefined : normalized[matchedIdx];
    if (matchedIdx !== undefined && target) {
      normalized[matchedIdx] = enrichOutcomeFromSpan(target, candidate.record);
      if (candidate.hasTelemetryMetrics) state.metricEnriched.add(matchedIdx);
      state.consumed.add(i);
    }
  }
}

function matchSpansByRunLane(
  spanCandidates: readonly OtlpSpanOutcomeCandidate[],
  normalized: Record<string, unknown>[],
  outcomeIndices: readonly number[],
  state: SpanMatchState,
): void {
  for (let i = 0; i < spanCandidates.length; i += 1) {
    if (state.consumed.has(i)) continue;
    const candidate = spanCandidates[i];
    if (!candidate) continue;
    const matchedIdx = findRunLaneMatch(
      outcomeIndices,
      normalized,
      candidate,
      state.metricEnriched,
    );
    const target = matchedIdx === null ? undefined : normalized[matchedIdx];
    if (matchedIdx !== null && target) {
      normalized[matchedIdx] = enrichOutcomeFromSpan(target, candidate.record);
      if (candidate.hasTelemetryMetrics) state.metricEnriched.add(matchedIdx);
      state.consumed.add(i);
    }
  }
}

function appendUnmatchedSpans(
  spanCandidates: readonly OtlpSpanOutcomeCandidate[],
  normalized: Record<string, unknown>[],
  consumed: ReadonlySet<number>,
): void {
  for (let i = 0; i < spanCandidates.length; i += 1) {
    if (consumed.has(i)) continue;
    const candidate = spanCandidates[i];
    if (!candidate) continue;
    if (
      candidate.hasTelemetryMetrics ||
      (candidate.hasAnyGenAiUsage && !candidate.isSyntheticFallback)
    ) {
      normalized.push(candidate.record);
    }
  }
}

/**
 * Normalize console telemetry events and reconcile OTLP `resourceSpans` records
 * against paired `lane-outcome` / `workflow-run` records without double-counting runs.
 */
export function reconcileTelemetryEvents(
  events: readonly Record<string, unknown>[],
): readonly Record<string, unknown>[] {
  const normalized: Record<string, unknown>[] = [];
  const outcomeIndices: number[] = [];
  const outcomeIndexBySpanKey = new Map<string, number>();
  const spanCandidates: OtlpSpanOutcomeCandidate[] = [];
  const spanIndexByKey = new Map<string, number>();

  for (const rawEv of events) {
    if (!rawEv || typeof rawEv !== "object") continue;
    if (Array.isArray(rawEv.resourceSpans)) {
      for (const candidate of extractOtlpSpanOutcomes(rawEv)) {
        addOrMergeSpanCandidate(candidate, spanCandidates, spanIndexByKey);
      }
      continue;
    }
    const ev = normalizeConsoleTelemetryRecord(rawEv);
    addNormalizedRecord(ev, normalized, outcomeIndices, outcomeIndexBySpanKey);
  }

  const state: SpanMatchState = { consumed: new Set<number>(), metricEnriched: new Set<number>() };
  matchSpansBySpanKey(spanCandidates, normalized, outcomeIndexBySpanKey, state);
  matchSpansByRunLane(spanCandidates, normalized, outcomeIndices, state);
  appendUnmatchedSpans(spanCandidates, normalized, state.consumed);

  return normalized;
}

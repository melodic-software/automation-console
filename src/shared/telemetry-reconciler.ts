/**
 * Reconcile OTLP `resourceSpans` span candidates against paired `lane-outcome`
 * and `workflow-run` records for KPI rollups without double-counting runs.
 * Zero Node builtins, zero I/O.
 */

import { extractOtlpSpanOutcomes, type OtlpSpanOutcomeCandidate } from "./otlp-span-outcomes.ts";
import { buildOutcomeIdentityKey } from "./telemetry-entity.ts";
import { normalizeConsoleTelemetryRecord } from "./telemetry-normalizer.ts";
import {
  areLanesCompatible,
  areReposCompatible,
  areSubIdsCompatible,
  enrichOutcomeFromSpan,
  outcomeHasMetrics,
  readAttemptStr,
  readCleanId,
  readSpanKey,
} from "./telemetry-reconciler-merge.ts";

export { enrichOutcomeFromSpan };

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
  const key = buildOutcomeIdentityKey(candidate.record) || readSpanKey(candidate.record);
  if (key !== "") {
    const prevIdx = spanIndexByKey.get(key);
    if (prevIdx !== undefined) {
      const prev = spanCandidates[prevIdx];
      if (prev) spanCandidates[prevIdx] = mergeSpanCandidate(prev, candidate);
      return;
    }
    spanIndexByKey.set(key, spanCandidates.length);
  }
  spanCandidates.push(candidate);
}

function addNormalizedRecord(
  ev: Record<string, unknown>,
  normalized: Record<string, unknown>[],
  outcomeIndices: number[],
  outcomeIndexByIdentityKey: Map<string, number>,
  outcomeIndicesBySpanKey: Map<string, number[]>,
): void {
  const kind = typeof ev.kind === "string" ? ev.kind : "";
  if (kind !== "lane-outcome" && kind !== "workflow-run") {
    normalized.push(ev);
    return;
  }
  const identityKey = buildOutcomeIdentityKey(ev);
  if (identityKey) {
    const existingIdx = outcomeIndexByIdentityKey.get(identityKey);
    const existingEv = existingIdx === undefined ? undefined : normalized[existingIdx];
    if (existingIdx !== undefined && existingEv) {
      normalized[existingIdx] = enrichOutcomeFromSpan(existingEv, ev);
      return;
    }
  }
  const idx = normalized.length;
  normalized.push(ev);
  outcomeIndices.push(idx);
  if (identityKey) outcomeIndexByIdentityKey.set(identityKey, idx);
  const spanKey = readSpanKey(ev);
  if (spanKey) {
    const bucket = outcomeIndicesBySpanKey.get(spanKey) ?? [];
    bucket.push(idx);
    outcomeIndicesBySpanKey.set(spanKey, bucket);
  }
}

interface SpanMatchState {
  readonly consumed: Set<number>;
  readonly metricEnriched: Set<number>;
}

function isSpanCandidateCompatible(
  ev: Record<string, unknown> | undefined,
  candidateRecord: Record<string, unknown>,
): boolean {
  return (
    ev !== undefined &&
    areReposCompatible(ev, candidateRecord) &&
    areLanesCompatible(ev, candidateRecord) &&
    areSubIdsCompatible(ev, candidateRecord)
  );
}

function findSpanKeyMatch(
  candidateRecord: Record<string, unknown>,
  normalized: readonly Record<string, unknown>[],
  outcomeIndexByIdentityKey: ReadonlyMap<string, number>,
  outcomeIndicesBySpanKey: ReadonlyMap<string, readonly number[]>,
): number | undefined {
  const identityKey = buildOutcomeIdentityKey(candidateRecord);
  const directMatch = identityKey ? outcomeIndexByIdentityKey.get(identityKey) : undefined;
  if (directMatch !== undefined) return directMatch;
  const spanKey = readSpanKey(candidateRecord);
  const candidatesForSpan = spanKey ? outcomeIndicesBySpanKey.get(spanKey) : undefined;
  return candidatesForSpan?.find((idx) =>
    isSpanCandidateCompatible(normalized[idx], candidateRecord),
  );
}

function matchSpansBySpanKey(
  spanCandidates: readonly OtlpSpanOutcomeCandidate[],
  normalized: Record<string, unknown>[],
  outcomeIndexByIdentityKey: ReadonlyMap<string, number>,
  outcomeIndicesBySpanKey: ReadonlyMap<string, readonly number[]>,
  state: SpanMatchState,
): void {
  for (let i = 0; i < spanCandidates.length; i += 1) {
    const candidate = spanCandidates[i];
    if (!candidate) continue;
    const matchedIdx = findSpanKeyMatch(
      candidate.record,
      normalized,
      outcomeIndexByIdentityKey,
      outcomeIndicesBySpanKey,
    );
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

function isFailureOutcome(outcome: unknown): boolean {
  const token = readCleanId(outcome).toLowerCase();
  return token === "failure" || token === "timeout" || token === "error";
}

function normalizeFailureSpanLane(record: Record<string, unknown>): Record<string, unknown> {
  const rawLane = typeof record.lane === "string" ? record.lane.trim() : "";
  if (!rawLane.toLowerCase().endsWith(":run-failure")) return record;
  return { ...record, lane: rawLane.slice(0, -":run-failure".length) };
}

function hasNonSyntheticFailedOutcomeForRun(
  failedOutcomes: readonly Record<string, unknown>[],
  spanRecord: Record<string, unknown>,
): boolean {
  const spanRunId = readCleanId(spanRecord.runId);
  if (spanRunId === "") return false;
  const spanAttempt = readAttemptStr(spanRecord);
  const comparableSpan = normalizeFailureSpanLane(spanRecord);
  return failedOutcomes.some(
    (ev) =>
      readCleanId(ev.runId) === spanRunId &&
      readAttemptStr(ev) === spanAttempt &&
      areReposCompatible(ev, comparableSpan) &&
      areLanesCompatible(ev, comparableSpan),
  );
}

function appendUnmatchedSpans(
  spanCandidates: readonly OtlpSpanOutcomeCandidate[],
  normalized: Record<string, unknown>[],
  consumed: ReadonlySet<number>,
): void {
  const nonSyntheticFailedOutcomes = normalized.filter((ev) => {
    const kind = typeof ev.kind === "string" ? ev.kind : "";
    return (
      (kind === "lane-outcome" || kind === "workflow-run") &&
      !ev.synthetic &&
      isFailureOutcome(ev.outcome)
    );
  });
  for (let i = 0; i < spanCandidates.length; i += 1) {
    if (consumed.has(i)) continue;
    const candidate = spanCandidates[i];
    if (!candidate) continue;
    const isFailedSpan = isFailureOutcome(candidate.record.outcome);
    if (
      !candidate.hasTelemetryMetrics &&
      candidate.isSyntheticFallback &&
      isFailedSpan &&
      hasNonSyntheticFailedOutcomeForRun(nonSyntheticFailedOutcomes, candidate.record)
    ) {
      continue;
    }
    if (candidate.hasTelemetryMetrics || !candidate.isSyntheticFallback || isFailedSpan) {
      normalized.push(candidate.record);
      if (!candidate.isSyntheticFallback && isFailedSpan) {
        nonSyntheticFailedOutcomes.push(candidate.record);
      }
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
  const outcomeIndexByIdentityKey = new Map<string, number>();
  const outcomeIndicesBySpanKey = new Map<string, number[]>();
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
    addNormalizedRecord(
      ev,
      normalized,
      outcomeIndices,
      outcomeIndexByIdentityKey,
      outcomeIndicesBySpanKey,
    );
  }

  const state: SpanMatchState = { consumed: new Set<number>(), metricEnriched: new Set<number>() };
  matchSpansBySpanKey(
    spanCandidates,
    normalized,
    outcomeIndexByIdentityKey,
    outcomeIndicesBySpanKey,
    state,
  );
  matchSpansByRunLane(spanCandidates, normalized, outcomeIndices, state);
  appendUnmatchedSpans(spanCandidates, normalized, state.consumed);

  return normalized;
}

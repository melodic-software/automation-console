import { extractOtlpSpanOutcomes, type OtlpSpanOutcomeCandidate } from "./otlp-span-outcomes.ts";
import { buildOutcomeIdentityKey, readAttemptStr } from "./telemetry-entity.ts";
import { normalizeConsoleTelemetryRecord } from "./telemetry-normalizer.ts";
import {
  areLanesCompatible,
  areReposCompatible,
  areSubIdsCompatible,
  enrichOutcomeFromSpan,
  outcomeHasMetrics,
  readCleanId,
  readSpanKey,
} from "./telemetry-reconciler-merge.ts";

function isRunLaneEligible(
  ev: Record<string, unknown>,
  span: OtlpSpanOutcomeCandidate,
  attempt: string,
  alreadyEnriched: boolean,
): boolean {
  if (readAttemptStr(ev) !== attempt) return false;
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
  events: readonly Record<string, unknown>[],
  indicesByRunId: ReadonlyMap<string, readonly number[]>,
  span: OtlpSpanOutcomeCandidate,
  metricEnriched: ReadonlySet<number>,
): number | undefined {
  const attempt = readAttemptStr(span.record);
  const spanLane = readCleanId(span.record.lane).toLowerCase();
  const spanStage = readCleanId(span.record.stage).toLowerCase();
  const hasKnownLane = spanLane !== "" && spanLane !== "unknown";

  let stageFallbackIdx: number | undefined;
  for (const idx of indicesByRunId.get(readCleanId(span.record.runId)) ?? []) {
    const ev = events[idx];
    if (!ev || !isRunLaneEligible(ev, span, attempt, metricEnriched.has(idx))) continue;
    if (hasKnownLane && readCleanId(ev.lane).toLowerCase() === spanLane) return idx;
    if (stageFallbackIdx === undefined && canUseStageFallback(ev, span, spanStage)) {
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

interface OutcomeIndex {
  readonly byIdentityKey: Map<string, number>;
  readonly bySpanKey: Map<string, number[]>;
  readonly byRunId: Map<string, number[]>;
}

function pushToBucket(buckets: Map<string, number[]>, key: string, idx: number): void {
  if (key === "") return;
  const bucket = buckets.get(key);
  if (bucket) bucket.push(idx);
  else buckets.set(key, [idx]);
}

function isOutcomeRecord(ev: Record<string, unknown>): boolean {
  return ev.kind === "lane-outcome" || ev.kind === "workflow-run";
}

function addNormalizedRecord(
  ev: Record<string, unknown>,
  normalized: Record<string, unknown>[],
  index: OutcomeIndex,
): void {
  if (!isOutcomeRecord(ev)) {
    normalized.push(ev);
    return;
  }
  const identityKey = buildOutcomeIdentityKey(ev);
  if (identityKey) {
    const existingIdx = index.byIdentityKey.get(identityKey);
    const existingEv = existingIdx === undefined ? undefined : normalized[existingIdx];
    if (existingIdx !== undefined && existingEv) {
      normalized[existingIdx] = enrichOutcomeFromSpan(existingEv, ev);
      return;
    }
  }
  const idx = normalized.length;
  normalized.push(ev);
  if (identityKey) index.byIdentityKey.set(identityKey, idx);
  pushToBucket(index.bySpanKey, readSpanKey(ev), idx);
  pushToBucket(index.byRunId, readCleanId(ev.runId), idx);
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
  index: OutcomeIndex,
): number | undefined {
  const identityKey = buildOutcomeIdentityKey(candidateRecord);
  const directMatch = identityKey ? index.byIdentityKey.get(identityKey) : undefined;
  if (directMatch !== undefined) return directMatch;
  const spanKey = readSpanKey(candidateRecord);
  const candidatesForSpan = spanKey ? index.bySpanKey.get(spanKey) : undefined;
  return candidatesForSpan?.find((idx) =>
    isSpanCandidateCompatible(normalized[idx], candidateRecord),
  );
}

function matchSpans(
  spanCandidates: readonly OtlpSpanOutcomeCandidate[],
  normalized: Record<string, unknown>[],
  state: SpanMatchState,
  findMatch: (candidate: OtlpSpanOutcomeCandidate) => number | undefined,
): void {
  for (const [i, candidate] of spanCandidates.entries()) {
    if (state.consumed.has(i)) continue;
    const matchedIdx = findMatch(candidate);
    const target = matchedIdx === undefined ? undefined : normalized[matchedIdx];
    if (matchedIdx === undefined || !target) continue;
    normalized[matchedIdx] = enrichOutcomeFromSpan(target, candidate.record);
    if (candidate.hasTelemetryMetrics) state.metricEnriched.add(matchedIdx);
    state.consumed.add(i);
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

function hasReportedHarnessProblems(record: Record<string, unknown>): boolean {
  const count = record.harnessProblemsCount;
  if (typeof count === "number" && Number.isFinite(count) && count > 0) return true;
  return Array.isArray(record.harnessProblems) && record.harnessProblems.length > 0;
}

function appendUnmatchedSpans(
  spanCandidates: readonly OtlpSpanOutcomeCandidate[],
  normalized: Record<string, unknown>[],
  consumed: ReadonlySet<number>,
): void {
  const nonSyntheticFailedOutcomes = normalized.filter((ev) => {
    return isOutcomeRecord(ev) && !ev.synthetic && isFailureOutcome(ev.outcome);
  });
  for (let i = 0; i < spanCandidates.length; i += 1) {
    if (consumed.has(i)) continue;
    const candidate = spanCandidates[i];
    if (!candidate) continue;
    const isFailedSpan = isFailureOutcome(candidate.record.outcome);
    const hasHarnessProblems = hasReportedHarnessProblems(candidate.record);
    if (
      !candidate.hasTelemetryMetrics &&
      !hasHarnessProblems &&
      candidate.isSyntheticFallback &&
      isFailedSpan &&
      hasNonSyntheticFailedOutcomeForRun(nonSyntheticFailedOutcomes, candidate.record)
    ) {
      continue;
    }
    if (
      candidate.hasTelemetryMetrics ||
      !candidate.isSyntheticFallback ||
      isFailedSpan ||
      hasHarnessProblems
    ) {
      normalized.push(candidate.record);
      if (!candidate.isSyntheticFallback && isFailedSpan) {
        nonSyntheticFailedOutcomes.push(candidate.record);
      }
    }
  }
}

export function reconcileTelemetryEvents(
  events: readonly Record<string, unknown>[],
): readonly Record<string, unknown>[] {
  const normalized: Record<string, unknown>[] = [];
  const index: OutcomeIndex = {
    byIdentityKey: new Map(),
    bySpanKey: new Map(),
    byRunId: new Map(),
  };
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
    addNormalizedRecord(ev, normalized, index);
  }

  const state: SpanMatchState = { consumed: new Set<number>(), metricEnriched: new Set<number>() };
  matchSpans(spanCandidates, normalized, state, (candidate) =>
    findSpanKeyMatch(candidate.record, normalized, index),
  );
  matchSpans(spanCandidates, normalized, state, (candidate) =>
    findRunLaneMatch(normalized, index.byRunId, candidate, state.metricEnriched),
  );
  appendUnmatchedSpans(spanCandidates, normalized, state.consumed);

  return normalized;
}

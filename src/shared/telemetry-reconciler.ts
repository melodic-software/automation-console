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
  for (const key of ["costUsd", "turns", "maxTurns", "durationMs"] as const) {
    const spanVal = readPositiveNum(span[key]);
    if (spanVal > 0 && readPositiveNum(existing[key]) === 0) {
      next[key] = spanVal;
      changed = true;
    }
  }
  if (
    (!Array.isArray(existing.models) || existing.models.length === 0) &&
    Array.isArray(span.models) &&
    span.models.length > 0
  ) {
    next.models = span.models;
    changed = true;
  }
  for (const key of [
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
  ] as const) {
    const existingStr = readTrimmedStr(existing[key]);
    const spanStr = readTrimmedStr(span[key]);
    if (!existingStr && spanStr) {
      next[key] = spanStr;
      changed = true;
    }
  }
  if (existing.handoff === undefined && typeof span.handoff === "boolean") {
    next.handoff = span.handoff;
    changed = true;
  }
  const existingLane = readTrimmedStr(existing.lane);
  const spanLane = readTrimmedStr(span.lane);
  if ((!existingLane || existingLane === "unknown") && spanLane && spanLane !== "unknown") {
    next.lane = spanLane;
    changed = true;
  }
  return changed ? Object.freeze(next) : existing;
}

function findRunLaneMatch(
  outcomes: readonly number[],
  events: readonly Record<string, unknown>[],
  span: OtlpSpanOutcomeCandidate,
  pass2Enriched: ReadonlySet<number>,
): number | null {
  const spanRunId = readCleanId(span.record.runId);
  if (spanRunId === "") return null;
  const spanAttempt = readAttemptStr(span.record);
  const spanLane = readCleanId(span.record.lane).toLowerCase();
  const spanStage = readCleanId(span.record.stage).toLowerCase();

  let stageFallbackIdx: number | null = null;
  for (const idx of outcomes) {
    const ev = events[idx];
    if (!ev) continue;
    if (readCleanId(ev.runId) !== spanRunId) continue;
    if (readAttemptStr(ev) !== spanAttempt) continue;
    if (!areReposCompatible(ev, span.record)) continue;
    if (!areSubIdsCompatible(ev, span.record)) continue;
    if (span.hasTelemetryMetrics && pass2Enriched.has(idx)) continue;

    const evLane = readCleanId(ev.lane).toLowerCase();
    const evStage = readCleanId(ev.stage).toLowerCase();
    if (spanLane !== "" && spanLane !== "unknown" && evLane === spanLane) {
      return idx;
    }
    if (
      stageFallbackIdx === null &&
      spanStage !== "" &&
      spanStage !== "unknown" &&
      evStage === spanStage &&
      (!span.hasTelemetryMetrics ||
        (!outcomeHasMetrics(ev) && (evLane === evStage || evLane === "")))
    ) {
      stageFallbackIdx = idx;
    }
  }
  return stageFallbackIdx;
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
        const traceId = readCleanId(candidate.record.traceId);
        const spanId = readCleanId(candidate.record.spanId);
        const spanKey = traceId && spanId ? `${traceId}:${spanId}` : "";
        if (spanKey !== "") {
          const prevIdx = spanIndexByKey.get(spanKey);
          if (prevIdx !== undefined) {
            const prev = spanCandidates[prevIdx];
            if (prev) {
              const mergedRec = enrichOutcomeFromSpan(prev.record, candidate.record);
              spanCandidates[prevIdx] = {
                record: mergedRec,
                hasTelemetryMetrics: prev.hasTelemetryMetrics || candidate.hasTelemetryMetrics,
                hasAnyGenAiUsage: prev.hasAnyGenAiUsage || candidate.hasAnyGenAiUsage,
                isSyntheticFallback: prev.isSyntheticFallback && candidate.isSyntheticFallback,
              };
            }
            continue;
          }
          spanIndexByKey.set(spanKey, spanCandidates.length);
        }
        spanCandidates.push(candidate);
      }
      continue;
    }

    const ev = normalizeConsoleTelemetryRecord(rawEv);
    const idx = normalized.length;
    normalized.push(ev);
    const kind = typeof ev.kind === "string" ? ev.kind : "";
    if (kind === "lane-outcome" || kind === "workflow-run") {
      outcomeIndices.push(idx);
      const traceId = readCleanId(ev.traceId);
      const spanId = readCleanId(ev.spanId);
      if (traceId && spanId) {
        const spanKey = `${traceId}:${spanId}`;
        const existingIdx = outcomeIndexBySpanKey.get(spanKey);
        const existingEv = existingIdx === undefined ? undefined : normalized[existingIdx];
        if (existingEv === undefined || (!outcomeHasMetrics(existingEv) && outcomeHasMetrics(ev))) {
          outcomeIndexBySpanKey.set(spanKey, idx);
        }
      }
    }
  }

  const consumed = new Set<number>();
  for (let i = 0; i < spanCandidates.length; i += 1) {
    const candidate = spanCandidates[i];
    if (!candidate) continue;
    const traceId = readCleanId(candidate.record.traceId);
    const spanId = readCleanId(candidate.record.spanId);
    if (!traceId || !spanId) continue;
    const matchedIdx = outcomeIndexBySpanKey.get(`${traceId}:${spanId}`);
    const target = matchedIdx === undefined ? undefined : normalized[matchedIdx];
    if (matchedIdx !== undefined && target) {
      normalized[matchedIdx] = enrichOutcomeFromSpan(target, candidate.record);
      consumed.add(i);
    }
  }

  const pass2Enriched = new Set<number>();
  for (let i = 0; i < spanCandidates.length; i += 1) {
    if (consumed.has(i)) continue;
    const candidate = spanCandidates[i];
    if (!candidate) continue;
    const matchedIdx = findRunLaneMatch(outcomeIndices, normalized, candidate, pass2Enriched);
    const target = matchedIdx === null ? undefined : normalized[matchedIdx];
    if (matchedIdx !== null && target) {
      normalized[matchedIdx] = enrichOutcomeFromSpan(target, candidate.record);
      if (candidate.hasTelemetryMetrics) pass2Enriched.add(matchedIdx);
      consumed.add(i);
    }
  }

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

  return normalized;
}

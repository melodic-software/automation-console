/**
 * Pure field-merge and compatibility helpers for `telemetry-reconciler.ts`.
 * Zero Node builtins, zero I/O.
 */

import {
  extractDiscloseLimits,
  extractHarnessProblems,
  mergeHarnessProblemLists,
} from "./harness-problems.ts";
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
    "reasoning",
    "reasoningTokens",
  ]) {
    const v = u[key];
    if (typeof v === "number" && Number.isFinite(v) && v > 0) sum += v;
  }
  return sum;
}

function readPositiveNum(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

export function readCleanId(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return typeof value === "string" ? value.trim() : "";
}

export function readAttemptStr(ev: Record<string, unknown>): string {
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

export function outcomeHasMetrics(ev: Record<string, unknown>): boolean {
  return (
    usageTotal(ev.usage) > 0 ||
    readPositiveNum(ev.costUsd) > 0 ||
    (Array.isArray(ev.models) && ev.models.length > 0) ||
    readTrimmedStr(ev.credential) !== undefined
  );
}

export function areReposCompatible(
  a: Record<string, unknown>,
  b: Record<string, unknown>,
): boolean {
  const repoA = readTrimmedStr(a.repository, a.repo)?.toLowerCase();
  const repoB = readTrimmedStr(b.repository, b.repo)?.toLowerCase();
  if (!repoA || repoA === "unknown" || !repoB || repoB === "unknown") return true;
  return repoA === repoB;
}

export function areSubIdsCompatible(
  a: Record<string, unknown>,
  b: Record<string, unknown>,
): boolean {
  for (const key of ["legId", "shardId"] as const) {
    const valA = readTrimmedStr(a[key]);
    const valB = readTrimmedStr(b[key]);
    if (valA && valB && valA !== valB) return false;
  }
  return true;
}

export function areLanesCompatible(
  a: Record<string, unknown>,
  b: Record<string, unknown>,
): boolean {
  const laneA = readTrimmedStr(a.lane)?.toLowerCase();
  const laneB = readTrimmedStr(b.lane)?.toLowerCase();
  if (!laneA || laneA === "unknown" || !laneB || laneB === "unknown") return true;
  return laneA === laneB;
}

const POSITIVE_METRIC_KEYS = ["costUsd", "turns", "maxTurns", "durationMs"] as const;
const BACKFILL_STRING_KEYS = [
  "credential",
  "credentialKind",
  "costSource",
  "harness",
  "stopReason",
  "failureClass",
  "handoffReason",
  "fallbackReason",
  "headSha",
  "traceId",
  "spanId",
  "parentSpanId",
  "repository",
  "spendCategory",
] as const;

export function readSpanKey(rec: Record<string, unknown>): string {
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

function sameStringList(
  a: readonly string[] | undefined,
  b: readonly string[] | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  return a.every((item, idx) => item === b[idx]);
}

function mergeHarnessProblemsIntoNext(
  existing: Record<string, unknown>,
  span: Record<string, unknown>,
  next: Record<string, unknown>,
): boolean {
  const existingProblems = extractHarnessProblems(existing);
  const spanProblems = extractHarnessProblems(span);
  if (spanProblems.count === undefined && spanProblems.entries === undefined) return false;
  const mergedList = mergeHarnessProblemLists(existingProblems.entries, spanProblems.entries);
  const mergedCount = Math.max(
    mergedList?.length ?? 0,
    existingProblems.count ?? 0,
    spanProblems.count ?? 0,
  );
  let changed = false;
  if (
    mergedList !== undefined &&
    (!sameStringList(existingProblems.entries, mergedList) ||
      existing.harnessProblems === undefined)
  ) {
    next.harnessProblems = mergedList;
    changed = true;
  }
  if (mergedCount > (existingProblems.count ?? -1) || existing.harnessProblemsCount === undefined) {
    next.harnessProblemsCount = mergedCount;
    changed = true;
  }
  return changed;
}

function mergeDiscloseLimitsIntoNext(
  existing: Record<string, unknown>,
  span: Record<string, unknown>,
  next: Record<string, unknown>,
): boolean {
  const existingLimits = extractDiscloseLimits(existing);
  const spanLimits = extractDiscloseLimits(span);
  if (!spanLimits) return false;
  const mergedLimits = existingLimits
    ? Object.freeze({ ...spanLimits, ...existingLimits })
    : spanLimits;
  if (
    existingLimits &&
    existing.discloseLimits !== undefined &&
    mergedLimits.maxTurns === existingLimits.maxTurns &&
    mergedLimits.timeoutMs === existingLimits.timeoutMs &&
    mergedLimits.notice === existingLimits.notice
  ) {
    return false;
  }
  next.discloseLimits = mergedLimits;
  return true;
}

function mergeHarnessAndEntityFields(
  existing: Record<string, unknown>,
  span: Record<string, unknown>,
  next: Record<string, unknown>,
): boolean {
  let changed = false;
  if (!readTrimmedStr(existing.entityKind) && !readTrimmedStr(existing.entityId)) {
    const spanKind = readTrimmedStr(span.entityKind);
    const spanId = readTrimmedStr(span.entityId);
    if (spanKind && spanId) {
      next.entityKind = spanKind;
      next.entityId = spanId;
      changed = true;
    }
  }
  if (mergeHarnessProblemsIntoNext(existing, span, next)) changed = true;
  if (mergeDiscloseLimitsIntoNext(existing, span, next)) changed = true;
  return changed;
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
  if (mergeHarnessAndEntityFields(existing, span, next)) changed = true;
  return changed ? Object.freeze(next) : existing;
}

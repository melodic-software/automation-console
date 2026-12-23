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
    sum += readPositiveNum(u[key]);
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

export function outcomeHasMetrics(ev: Record<string, unknown>): boolean {
  return (
    usageTotal(ev.usage) > 0 ||
    readPositiveNum(ev.costUsd) > 0 ||
    hasNonEmptyModels(ev) ||
    readTrimmedStr(ev.credential) !== undefined
  );
}

function knownValuesMatch(a: string | undefined, b: string | undefined): boolean {
  const valA = a?.toLowerCase();
  const valB = b?.toLowerCase();
  if (!valA || valA === "unknown" || !valB || valB === "unknown") return true;
  return valA === valB;
}

export function areReposCompatible(
  a: Record<string, unknown>,
  b: Record<string, unknown>,
): boolean {
  return knownValuesMatch(
    readTrimmedStr(a.repository, a.repo),
    readTrimmedStr(b.repository, b.repo),
  );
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
  return knownValuesMatch(readTrimmedStr(a.lane), readTrimmedStr(b.lane));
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
  patch: Record<string, unknown>,
): void {
  for (const key of POSITIVE_METRIC_KEYS) {
    const spanVal = readPositiveNum(span[key]);
    if (spanVal > 0 && readPositiveNum(existing[key]) === 0) {
      patch[key] = spanVal;
    }
  }
}

function mergeMissingStringFields(
  existing: Record<string, unknown>,
  span: Record<string, unknown>,
  patch: Record<string, unknown>,
): void {
  for (const key of BACKFILL_STRING_KEYS) {
    const existingStr = readTrimmedStr(existing[key]);
    const spanStr = readTrimmedStr(span[key]);
    if (!existingStr && spanStr) {
      patch[key] = spanStr;
    }
  }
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

function mergeHarnessProblems(
  existing: Record<string, unknown>,
  span: Record<string, unknown>,
  patch: Record<string, unknown>,
): void {
  const existingProblems = extractHarnessProblems(existing);
  const spanProblems = extractHarnessProblems(span);
  if (spanProblems.count === undefined && spanProblems.entries === undefined) return;
  const mergedList = mergeHarnessProblemLists(existingProblems.entries, spanProblems.entries);
  const mergedCount = Math.max(
    mergedList?.length ?? 0,
    existingProblems.count ?? 0,
    spanProblems.count ?? 0,
  );
  if (
    mergedList !== undefined &&
    (!sameStringList(existingProblems.entries, mergedList) ||
      existing.harnessProblems === undefined)
  ) {
    patch.harnessProblems = mergedList;
  }
  if (mergedCount > (existingProblems.count ?? -1) || existing.harnessProblemsCount === undefined) {
    patch.harnessProblemsCount = mergedCount;
  }
}

function mergeDiscloseLimits(
  existing: Record<string, unknown>,
  span: Record<string, unknown>,
  patch: Record<string, unknown>,
): void {
  const existingLimits = extractDiscloseLimits(existing);
  const spanLimits = extractDiscloseLimits(span);
  if (!spanLimits) return;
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
    return;
  }
  patch.discloseLimits = mergedLimits;
}

function mergeHarnessAndEntityFields(
  existing: Record<string, unknown>,
  span: Record<string, unknown>,
  patch: Record<string, unknown>,
): void {
  if (!readTrimmedStr(existing.entityKind) && !readTrimmedStr(existing.entityId)) {
    const spanKind = readTrimmedStr(span.entityKind);
    const spanId = readTrimmedStr(span.entityId);
    if (spanKind && spanId) {
      patch.entityKind = spanKind;
      patch.entityId = spanId;
    }
  }
  mergeHarnessProblems(existing, span, patch);
  mergeDiscloseLimits(existing, span, patch);
}

/**
 * Enrich an existing `lane-outcome` or `workflow-run` record with missing/stronger
 * telemetry metrics from a paired OTLP span candidate.
 */
export function enrichOutcomeFromSpan(
  existing: Record<string, unknown>,
  span: Record<string, unknown>,
): Record<string, unknown> {
  const patch: Record<string, unknown> = {};

  if (usageTotal(span.usage) > usageTotal(existing.usage)) {
    patch.usage = span.usage;
  }
  mergePositiveMetricFields(existing, span, patch);
  if (!hasNonEmptyModels(existing) && hasNonEmptyModels(span)) {
    patch.models = span.models;
  }
  mergeMissingStringFields(existing, span, patch);
  if (existing.handoff === undefined && typeof span.handoff === "boolean") {
    patch.handoff = span.handoff;
  }
  const spanLane = readTrimmedStr(span.lane);
  if (shouldBackfillLane(readTrimmedStr(existing.lane), spanLane)) {
    patch.lane = spanLane;
  }
  mergeHarnessAndEntityFields(existing, span, patch);
  return Object.keys(patch).length > 0 ? Object.freeze({ ...existing, ...patch }) : existing;
}

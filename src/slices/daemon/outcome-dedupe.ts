/**
 * Deduplicate `lane-outcome` records by identity while merging complementary fields
 * (for example `usage` and `costUsd` from `run-result` alongside lifecycle metadata).
 */

import {
  extractDiscloseLimits,
  extractHarnessProblems,
  mergeHarnessProblemLists,
} from "../../shared/harness-problems.ts";

function asObj(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function usageScore(usage: unknown): number {
  const u = asObj(usage);
  if (!u) return 0;
  let total = 0;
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
    if (typeof u[key] === "number" && Number.isFinite(u[key]) && u[key] > 0) {
      total += u[key];
    }
  }
  return total;
}

const POSITIVE_NUM_KEYS = ["costUsd", "durationMs", "turns", "maxTurns"] as const;
const FALLBACK_STR_KEYS = [
  "credential",
  "costSource",
  "failureClass",
  "stopReason",
  "handoffReason",
  "fallbackReason",
  "headSha",
  "spendCategory",
  "entityKind",
  "entityId",
  "recordedAt",
] as const;

function readFiniteNum(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function mergeNumericMetrics(
  merged: Record<string, unknown>,
  existing: Record<string, unknown>,
): void {
  for (const key of POSITIVE_NUM_KEYS) {
    if (readFiniteNum(existing[key]) > 0 && readFiniteNum(merged[key]) <= 0) {
      merged[key] = existing[key];
    } else if (merged[key] === undefined && existing[key] !== undefined) {
      merged[key] = existing[key];
    }
  }
}

function mergeFallbackStrings(
  merged: Record<string, unknown>,
  existing: Record<string, unknown>,
): void {
  for (const key of FALLBACK_STR_KEYS) {
    const cur = merged[key];
    const prev = existing[key];
    if ((cur === undefined || cur === "") && prev !== undefined && prev !== "") {
      merged[key] = prev;
    }
  }
}

function mergeUsageAndModels(
  merged: Record<string, unknown>,
  existing: Record<string, unknown>,
  incoming: Record<string, unknown>,
): void {
  const keepExistingUsage =
    usageScore(existing.usage) > usageScore(incoming.usage) ||
    (!asObj(incoming.usage) && asObj(existing.usage));
  if (keepExistingUsage) merged.usage = existing.usage;
  const incomingHasModels = Array.isArray(incoming.models) && incoming.models.length > 0;
  if (!incomingHasModels && Array.isArray(existing.models) && existing.models.length > 0) {
    merged.models = existing.models;
  }
  if (typeof existing.handoff === "boolean" && merged.handoff === undefined) {
    merged.handoff = existing.handoff;
  }
}

function mergeHarnessMetadata(
  merged: Record<string, unknown>,
  existing: Record<string, unknown>,
  incoming: Record<string, unknown>,
): void {
  const existingHp = extractHarnessProblems(existing);
  const incomingHp = extractHarnessProblems(incoming);
  const mergedProblems = mergeHarnessProblemLists(existingHp.entries, incomingHp.entries);
  if (mergedProblems !== undefined) merged.harnessProblems = mergedProblems;
  if (existingHp.count !== undefined || incomingHp.count !== undefined) {
    merged.harnessProblemsCount = Math.max(
      mergedProblems?.length ?? 0,
      existingHp.count ?? 0,
      incomingHp.count ?? 0,
    );
  }
  const existingLimits = extractDiscloseLimits(existing);
  const incomingLimits = extractDiscloseLimits(incoming);
  if (existingLimits && incomingLimits) {
    merged.discloseLimits = Object.freeze({ ...existingLimits, ...incomingLimits });
  } else if (existingLimits || incomingLimits) {
    merged.discloseLimits = incomingLimits ?? existingLimits;
  }
}

function mergeOutcomeRecords(
  existing: Record<string, unknown>,
  incoming: Record<string, unknown>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...existing, ...incoming };
  mergeNumericMetrics(merged, existing);
  mergeFallbackStrings(merged, existing);
  mergeUsageAndModels(merged, existing, incoming);
  mergeHarnessMetadata(merged, existing, incoming);
  return Object.freeze(merged);
}

function normalizeIdentityToken(value: unknown): string | undefined {
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : undefined;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed === "" ? undefined : trimmed;
  }
  return undefined;
}

export function dedupeAndMergeOutcomeRecords(
  records: readonly Record<string, unknown>[],
): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const indexByKey = new Map<string, number>();
  for (const r of records) {
    const repository = normalizeIdentityToken(r.repository);
    const runId = normalizeIdentityToken(r.runId);
    const spanId = normalizeIdentityToken(r.spanId);
    if (r.kind !== "lane-outcome" || !repository || !runId || !spanId) {
      out.push(r);
      continue;
    }
    const key = JSON.stringify([
      repository,
      runId,
      normalizeIdentityToken(r.runAttempt) ?? "1",
      normalizeIdentityToken(r.lane),
      normalizeIdentityToken(r.legId),
      normalizeIdentityToken(r.shardId),
      spanId,
    ]);
    const existingIdx = indexByKey.get(key);
    if (existingIdx === undefined) {
      indexByKey.set(key, out.length);
      out.push(r);
    } else {
      const existing = out[existingIdx];
      if (existing) out[existingIdx] = mergeOutcomeRecords(existing, r);
    }
  }
  return out;
}

/**
 * Deduplicate `lane-outcome` records by identity while merging complementary fields
 * (for example `usage` and `costUsd` from `run-result` alongside lifecycle metadata).
 */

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
  ]) {
    if (typeof u[key] === "number" && Number.isFinite(u[key]) && u[key] > 0) {
      total += u[key];
    }
  }
  return total;
}

function mergeOutcomeRecords(
  existing: Record<string, unknown>,
  incoming: Record<string, unknown>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...existing, ...incoming };
  for (const key of [
    "costUsd",
    "durationMs",
    "turns",
    "maxTurns",
    "credential",
    "failureClass",
    "stopReason",
    "handoffReason",
    "fallbackReason",
    "spendCategory",
    "entityKind",
    "entityId",
  ]) {
    if (
      (merged[key] === undefined || merged[key] === "") &&
      existing[key] !== undefined &&
      existing[key] !== ""
    ) {
      merged[key] = existing[key];
    }
  }
  if (
    usageScore(existing.usage) > usageScore(incoming.usage) ||
    (!asObj(incoming.usage) && asObj(existing.usage))
  ) {
    merged.usage = existing.usage;
  }
  if (
    (!Array.isArray(incoming.models) || incoming.models.length === 0) &&
    Array.isArray(existing.models) &&
    existing.models.length > 0
  ) {
    merged.models = existing.models;
  }
  if (typeof existing.handoff === "boolean" && merged.handoff === undefined) {
    merged.handoff = existing.handoff;
  }
  if (
    (!merged.recordedAt || merged.recordedAt === "") &&
    typeof existing.recordedAt === "string" &&
    existing.recordedAt !== ""
  ) {
    merged.recordedAt = existing.recordedAt;
  }
  return Object.freeze(merged);
}

export function dedupeAndMergeOutcomeRecords(
  records: readonly Record<string, unknown>[],
): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const indexByKey = new Map<string, number>();
  for (const r of records) {
    if (r.kind !== "lane-outcome" || !r.repository || !r.runId || !r.spanId) {
      out.push(r);
      continue;
    }
    const key = JSON.stringify([
      r.repository,
      r.runId,
      r.runAttempt,
      r.lane,
      r.legId,
      r.shardId,
      r.spanId,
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

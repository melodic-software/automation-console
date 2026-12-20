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

function mergeOutcomeRecords(
  existing: Record<string, unknown>,
  incoming: Record<string, unknown>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...existing, ...incoming };
  for (const key of ["costUsd", "durationMs", "turns", "maxTurns"]) {
    const mergedVal =
      typeof merged[key] === "number" && Number.isFinite(merged[key]) ? merged[key] : 0;
    const existingVal =
      typeof existing[key] === "number" && Number.isFinite(existing[key]) ? existing[key] : 0;
    if (existingVal > 0 && mergedVal <= 0) {
      merged[key] = existingVal;
    } else if (merged[key] === undefined && existing[key] !== undefined) {
      merged[key] = existing[key];
    }
  }
  for (const key of [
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

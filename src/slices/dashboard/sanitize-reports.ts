/**
 * Strict boundary coercion for worktree audit reports and rate-limit budget snapshots.
 * Zero I/O.
 */

import type {
  RateLimitBudgetState,
  SnapshotRunRecord,
  WorktreeAuditReport,
} from "../../shared/types.ts";
import { toFiniteNumber, toNullableFiniteNumber } from "./formatters.ts";

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function toStr(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function isExplicitTrue(value: unknown): boolean {
  return typeof value === "boolean" && value;
}

export function sanitizeBudgetState(raw: RateLimitBudgetState): RateLimitBudgetState {
  const r = asRecord(raw);
  return Object.freeze({
    requestsSent: toFiniteNumber(r.requestsSent),
    notModifiedHits: toFiniteNumber(r.notModifiedHits),
    remaining: toNullableFiniteNumber(r.remaining),
    limit: toNullableFiniteNumber(r.limit),
    resetAtIso: typeof r.resetAtIso === "string" ? r.resetAtIso : null,
    peakUtilizationRatio: toFiniteNumber(r.peakUtilizationRatio),
  });
}

export function sanitizeWorktreeReport(
  raw: WorktreeAuditReport,
  fallbackObservedAt: string,
): WorktreeAuditReport {
  const r = asRecord(raw);
  const rawEntries = Array.isArray(r.entries) ? r.entries : [];
  const entries = Object.freeze(
    rawEntries.map((entry) => {
      const wt = asRecord(entry);
      const reasons = Array.isArray(wt.reasons) ? wt.reasons.map((item) => String(item ?? "")) : [];
      return Object.freeze({
        path: toStr(wt.path),
        ...(typeof wt.repository === "string" ? { repository: wt.repository } : {}),
        ...(typeof wt.statusChecked === "boolean" ? { statusChecked: wt.statusChecked } : {}),
        branch: toStr(wt.branch),
        headSha: toStr(wt.headSha),
        dirty: isExplicitTrue(wt.dirty),
        detached: isExplicitTrue(wt.detached),
        locked: isExplicitTrue(wt.locked),
        stale: isExplicitTrue(wt.stale),
        reasons: Object.freeze(reasons),
      });
    }),
  );

  return Object.freeze({
    schemaVersion: 1 as const,
    observedAt: toStr(r.observedAt, fallbackObservedAt) || fallbackObservedAt,
    readOnly: true as const,
    totalWorktrees: toFiniteNumber(r.totalWorktrees, entries.length),
    dirtyCount: toFiniteNumber(r.dirtyCount),
    staleCount: toFiniteNumber(r.staleCount),
    lockedCount: toFiniteNumber(r.lockedCount),
    entries,
  });
}

function optTrimmedStr(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
}

function sanitizeSingleRecentRun(entry: unknown): SnapshotRunRecord | null {
  const rec = asRecord(entry);
  const runId = optTrimmedStr(rec.runId);
  if (!runId) return null;
  const repository = optTrimmedStr(rec.repository);
  const stage = optTrimmedStr(rec.stage);
  const status = optTrimmedStr(rec.status);
  const harness = optTrimmedStr(rec.harness);
  const model = optTrimmedStr(rec.model);
  const recordedAt = optTrimmedStr(rec.recordedAt);
  const durationMs = toNullableFiniteNumber(rec.durationMs);
  const costUsd = toNullableFiniteNumber(rec.costUsd);
  const runUrl = optTrimmedStr(rec.runUrl);
  const entityKind = optTrimmedStr(rec.entityKind);
  const entityId = optTrimmedStr(rec.entityId);
  return Object.freeze({
    runId,
    ...(repository ? { repository } : {}),
    ...(stage ? { stage } : {}),
    ...(status ? { status } : {}),
    ...(harness ? { harness } : {}),
    ...(model ? { model } : {}),
    ...(recordedAt ? { recordedAt } : {}),
    ...(durationMs !== null && durationMs >= 0 ? { durationMs } : {}),
    ...(costUsd !== null && costUsd >= 0 ? { costUsd } : {}),
    ...(runUrl ? { runUrl } : {}),
    ...(entityKind ? { entityKind } : {}),
    ...(entityId ? { entityId } : {}),
  });
}

export function sanitizeRecentRuns(raw: unknown): readonly SnapshotRunRecord[] {
  if (!Array.isArray(raw)) return Object.freeze([]);
  const out: SnapshotRunRecord[] = [];
  for (const entry of raw) {
    const rec = sanitizeSingleRecentRun(entry);
    if (rec) out.push(rec);
  }
  return Object.freeze(out);
}

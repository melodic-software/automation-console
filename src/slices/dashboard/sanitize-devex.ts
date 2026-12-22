/**
 * Strict boundary coercion for empirical DevEx & outer-loop KPI rollup fields
 * (`devexLatency`, `reviewRounds`, expanded `postMergeRevert`, `evalBaselines`, and `outerLoop`).
 * Zero Node builtins, zero I/O. Guarantees zero `NaN` / `undefined`.
 */

import type {
  ComputedKpiPostMergeRevert,
  KpiDevExLatency,
  KpiEvalBaselineSuite,
  KpiEvalBaselines,
  KpiLatencyPhaseStats,
  KpiRepoRevertRework,
  KpiRepoReviewRounds,
  KpiRevertTrendBucket,
  KpiReviewRounds,
  RepoOuterLoopAdoption,
} from "../../shared/kpi-types.ts";
import { toFiniteNumber, toNullableFiniteNumber } from "./formatters.ts";

function asRec(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function nonNegInt(value: unknown): number {
  return Math.max(0, Math.round(toFiniteNumber(value)));
}

function nonNegNum(value: unknown): number {
  return Math.max(0, toFiniteNumber(value));
}

function optNonNegNum(value: unknown): number | null {
  const num = toNullableFiniteNumber(value);
  return num !== null && num >= 0 ? num : null;
}

function optUnitRatio(value: unknown): number | null {
  const num = toNullableFiniteNumber(value);
  if (num === null || num < 0 || num > 1) return null;
  return Math.round(num * 10_000) / 10_000;
}

function optStr(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed || null;
}

function sanitizePhaseStats(raw: unknown): KpiLatencyPhaseStats {
  const p = asRec(raw);
  return Object.freeze({
    count: nonNegInt(p.count),
    p50Ms: optNonNegNum(p.p50Ms),
    p90Ms: optNonNegNum(p.p90Ms),
  });
}

function isExplicitTrue(value: unknown): boolean {
  return typeof value === "boolean" && value;
}

function sanitizeDevExLatency(raw: unknown): KpiDevExLatency {
  const r = asRec(raw);
  return Object.freeze({
    pushToApprovalMs: sanitizePhaseStats(r.pushToApprovalMs),
    approvalToMergeMs: sanitizePhaseStats(r.approvalToMergeMs),
    mergeToReleaseMs: sanitizePhaseStats(r.mergeToReleaseMs),
    pendingReleaseCount: nonNegInt(r.pendingReleaseCount),
  });
}

function sanitizeRepoReviewRounds(raw: unknown): readonly KpiRepoReviewRounds[] {
  if (!Array.isArray(raw)) return Object.freeze([]);
  const out: KpiRepoReviewRounds[] = [];
  for (const entry of raw) {
    const rec = asRec(entry);
    const repository = optStr(rec.repository);
    if (!repository) continue;
    out.push(
      Object.freeze({
        repository,
        prCount: nonNegInt(rec.prCount),
        reviewRoundsP50: optNonNegNum(rec.reviewRoundsP50),
        reviewRoundsP95: optNonNegNum(rec.reviewRoundsP95),
        maxReviewRounds: optNonNegNum(rec.maxReviewRounds),
      }),
    );
  }
  out.sort(
    (a, b) =>
      (b.reviewRoundsP95 ?? -1) - (a.reviewRoundsP95 ?? -1) ||
      b.prCount - a.prCount ||
      a.repository.localeCompare(b.repository),
  );
  return Object.freeze(out);
}

function sanitizeReviewRounds(raw: unknown): KpiReviewRounds {
  const r = asRec(raw);
  return Object.freeze({
    prCount: nonNegInt(r.prCount),
    reviewRoundsP50: optNonNegNum(r.reviewRoundsP50),
    reviewRoundsP95: optNonNegNum(r.reviewRoundsP95),
    maxReviewRounds: optNonNegNum(r.maxReviewRounds),
    byRepo: sanitizeRepoReviewRounds(r.byRepo),
  });
}

function sanitizeRepoReverts(raw: unknown): readonly KpiRepoRevertRework[] {
  if (!Array.isArray(raw)) return Object.freeze([]);
  const out: KpiRepoRevertRework[] = [];
  for (const entry of raw) {
    const rec = asRec(entry);
    const repository = optStr(rec.repository);
    if (!repository) continue;
    const totalMerges = nonNegInt(rec.totalMerges);
    const explicitReverts = nonNegInt(rec.explicitReverts);
    const labeledReverts = nonNegInt(rec.labeledReverts);
    const silentReverts = nonNegInt(rec.silentReverts);
    const totalReverts = Math.max(nonNegInt(rec.totalReverts), silentReverts);
    const fixForwardMerges = nonNegInt(rec.fixForwardMerges);
    out.push(
      Object.freeze({
        repository,
        totalMerges,
        explicitReverts,
        labeledReverts,
        silentReverts,
        totalReverts,
        revertRate: nonNegNum(rec.revertRate),
        revertRatePer1k: nonNegNum(rec.revertRatePer1k),
        fixForwardMerges,
        fixForwardRate: nonNegNum(rec.fixForwardRate),
      }),
    );
  }
  out.sort(
    (a, b) =>
      b.totalReverts - a.totalReverts ||
      b.fixForwardRate - a.fixForwardRate ||
      a.repository.localeCompare(b.repository),
  );
  return Object.freeze(out);
}

function sanitizeRevertWindows(raw: unknown): readonly KpiRevertTrendBucket[] {
  if (!Array.isArray(raw)) return Object.freeze([]);
  const out: KpiRevertTrendBucket[] = [];
  for (const entry of raw) {
    const rec = asRec(entry);
    const win = optStr(rec.window);
    if (!win) continue;
    out.push(
      Object.freeze({
        window: win,
        totalMerges: nonNegInt(rec.totalMerges),
        totalReverts: nonNegInt(rec.totalReverts),
        explicitReverts: nonNegInt(rec.explicitReverts),
        labeledReverts: nonNegInt(rec.labeledReverts),
        silentReverts: nonNegInt(rec.silentReverts),
        revertRatePer1k: nonNegNum(rec.revertRatePer1k),
        fixForwardMerges: nonNegInt(rec.fixForwardMerges),
        fixForwardRate: nonNegNum(rec.fixForwardRate),
      }),
    );
  }
  out.sort((a, b) => a.window.localeCompare(b.window));
  return Object.freeze(out);
}

function sanitizePostMergeRevert(raw: unknown): ComputedKpiPostMergeRevert {
  const rev = asRec(raw);
  const totalMerges = nonNegInt(rev.totalMerges);
  const revertedMerges = nonNegInt(rev.revertedMerges);
  const explicitReverts = nonNegInt(
    rev.explicitReverts === undefined ? revertedMerges : rev.explicitReverts,
  );
  const labeledReverts = nonNegInt(rev.labeledReverts);
  const silentReverts = nonNegInt(rev.silentReverts);
  const revertRate = nonNegNum(rev.revertRate);
  const revertRatePer1k =
    rev.revertRatePer1k === undefined
      ? totalMerges > 0
        ? Math.round((revertedMerges / totalMerges) * 100_000) / 100
        : 0
      : nonNegNum(rev.revertRatePer1k);
  const fixForwardMerges = nonNegInt(rev.fixForwardMerges);
  const fixForwardRate =
    rev.fixForwardRate === undefined
      ? totalMerges > 0
        ? Math.round((fixForwardMerges / totalMerges) * 10_000) / 10_000
        : 0
      : nonNegNum(rev.fixForwardRate);
  return Object.freeze({
    totalMerges,
    revertedMerges,
    revertRate,
    explicitReverts,
    labeledReverts,
    silentReverts,
    revertRatePer1k,
    fixForwardMerges,
    fixForwardRate,
    byRepo: sanitizeRepoReverts(rev.byRepo),
    byWindow: sanitizeRevertWindows(rev.byWindow),
  });
}

function sanitizeEvalSuites(raw: unknown): readonly KpiEvalBaselineSuite[] {
  if (!Array.isArray(raw)) return Object.freeze([]);
  const out: KpiEvalBaselineSuite[] = [];
  for (const entry of raw) {
    const rec = asRec(entry);
    const suite = optStr(rec.suite);
    if (!suite) continue;
    out.push(
      Object.freeze({
        suite,
        repository: optStr(rec.repository) ?? "unknown",
        recall: optUnitRatio(rec.recall),
        precision: optUnitRatio(rec.precision),
        baselinePass: typeof rec.baselinePass === "boolean" ? rec.baselinePass : null,
        casesEvaluated: nonNegInt(rec.casesEvaluated),
        lastRunAt: optStr(rec.lastRunAt),
        runCount: nonNegInt(rec.runCount),
      }),
    );
  }
  out.sort((a, b) => a.repository.localeCompare(b.repository) || a.suite.localeCompare(b.suite));
  return Object.freeze(out);
}

function sanitizeEvalBaselines(raw: unknown): KpiEvalBaselines {
  const r = asRec(raw);
  return Object.freeze({
    recall: optUnitRatio(r.recall),
    precision: optUnitRatio(r.precision),
    baselinePass: typeof r.baselinePass === "boolean" ? r.baselinePass : null,
    casesEvaluated: nonNegInt(r.casesEvaluated),
    lastRunAt: optStr(r.lastRunAt),
    runCount: nonNegInt(r.runCount),
    failingSuites: nonNegInt(r.failingSuites),
    suites: sanitizeEvalSuites(r.suites),
  });
}

/** Sanitize optional per-repository outer-loop capability adoption flags. */
export function sanitizeOuterLoopFlags(raw: unknown): RepoOuterLoopAdoption | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = asRec(raw);
  return Object.freeze({
    incremental: isExplicitTrue(r.incremental),
    unblock: isExplicitTrue(r.unblock),
    redMainRecovery: isExplicitTrue(r.redMainRecovery),
    telemetrySchedule: isExplicitTrue(r.telemetrySchedule),
    policyFile: isExplicitTrue(r.policyFile),
  });
}

/** Sanitize all empirical DevEx rollup fields together for `sanitizeKpiRollup`. */
export function sanitizeDevExRollupFields(rawRollup: Record<string, unknown>) {
  return Object.freeze({
    postMergeRevert: sanitizePostMergeRevert(rawRollup.postMergeRevert),
    devexLatency: sanitizeDevExLatency(rawRollup.devexLatency),
    reviewRounds: sanitizeReviewRounds(rawRollup.reviewRounds),
    evalBaselines: sanitizeEvalBaselines(rawRollup.evalBaselines),
  });
}

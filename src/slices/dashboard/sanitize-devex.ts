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
import {
  asRecord,
  collectRecords,
  isExplicitTrue,
  nonNegInt,
  nonNegNum,
  optNonNegNum,
  optTrimmed,
} from "./coerce.ts";
import { toNullableFiniteNumber } from "./formatters.ts";

function optUnitRatio(value: unknown): number | null {
  const num = toNullableFiniteNumber(value);
  if (num === null || num < 0 || num > 1) return null;
  return Math.round(num * 10_000) / 10_000;
}

function optStr(value: unknown): string | null {
  return optTrimmed(value) ?? null;
}

function sanitizePhaseStats(raw: unknown): KpiLatencyPhaseStats {
  const p = asRecord(raw);
  return Object.freeze({
    count: nonNegInt(p.count),
    p50Ms: optNonNegNum(p.p50Ms),
    p90Ms: optNonNegNum(p.p90Ms),
  });
}

function sanitizeDevExLatency(raw: unknown): KpiDevExLatency {
  const r = asRecord(raw);
  return Object.freeze({
    pushToApprovalMs: sanitizePhaseStats(r.pushToApprovalMs),
    approvalToMergeMs: sanitizePhaseStats(r.approvalToMergeMs),
    mergeToReleaseMs: sanitizePhaseStats(r.mergeToReleaseMs),
    pendingReleaseCount: nonNegInt(r.pendingReleaseCount),
  });
}

function sanitizeRepoReviewRounds(raw: unknown): readonly KpiRepoReviewRounds[] {
  return collectRecords<KpiRepoReviewRounds>(
    raw,
    (rec) => {
      const repository = optStr(rec.repository);
      if (!repository) return null;
      return {
        repository,
        prCount: nonNegInt(rec.prCount),
        reviewRoundsP50: optNonNegNum(rec.reviewRoundsP50),
        reviewRoundsP95: optNonNegNum(rec.reviewRoundsP95),
        maxReviewRounds: optNonNegNum(rec.maxReviewRounds),
      };
    },
    (a, b) =>
      (b.reviewRoundsP95 ?? -1) - (a.reviewRoundsP95 ?? -1) ||
      b.prCount - a.prCount ||
      a.repository.localeCompare(b.repository),
  );
}

function sanitizeReviewRounds(raw: unknown): KpiReviewRounds {
  const r = asRecord(raw);
  return Object.freeze({
    prCount: nonNegInt(r.prCount),
    reviewRoundsP50: optNonNegNum(r.reviewRoundsP50),
    reviewRoundsP95: optNonNegNum(r.reviewRoundsP95),
    maxReviewRounds: optNonNegNum(r.maxReviewRounds),
    byRepo: sanitizeRepoReviewRounds(r.byRepo),
  });
}

function sanitizeRepoReverts(raw: unknown): readonly KpiRepoRevertRework[] {
  return collectRecords<KpiRepoRevertRework>(
    raw,
    (rec) => {
      const repository = optStr(rec.repository);
      if (!repository) return null;
      const totalMerges = nonNegInt(rec.totalMerges);
      const explicitReverts = nonNegInt(rec.explicitReverts);
      const labeledReverts = nonNegInt(rec.labeledReverts);
      const silentReverts = nonNegInt(rec.silentReverts);
      const totalReverts = Math.max(nonNegInt(rec.totalReverts), silentReverts);
      const fixForwardMerges = nonNegInt(rec.fixForwardMerges);
      return {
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
      };
    },
    (a, b) =>
      b.totalReverts - a.totalReverts ||
      b.fixForwardRate - a.fixForwardRate ||
      a.repository.localeCompare(b.repository),
  );
}

function sanitizeRevertWindows(raw: unknown): readonly KpiRevertTrendBucket[] {
  return collectRecords<KpiRevertTrendBucket>(
    raw,
    (rec) => {
      const win = optStr(rec.window);
      if (!win) return null;
      return {
        window: win,
        totalMerges: nonNegInt(rec.totalMerges),
        totalReverts: nonNegInt(rec.totalReverts),
        explicitReverts: nonNegInt(rec.explicitReverts),
        labeledReverts: nonNegInt(rec.labeledReverts),
        silentReverts: nonNegInt(rec.silentReverts),
        revertRatePer1k: nonNegNum(rec.revertRatePer1k),
        fixForwardMerges: nonNegInt(rec.fixForwardMerges),
        fixForwardRate: nonNegNum(rec.fixForwardRate),
      };
    },
    (a, b) => a.window.localeCompare(b.window),
  );
}

function sanitizePostMergeRevert(raw: unknown): ComputedKpiPostMergeRevert {
  const rev = asRecord(raw);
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
  return collectRecords<KpiEvalBaselineSuite>(
    raw,
    (rec) => {
      const suite = optStr(rec.suite);
      if (!suite) return null;
      return {
        suite,
        repository: optStr(rec.repository) ?? "unknown",
        recall: optUnitRatio(rec.recall),
        precision: optUnitRatio(rec.precision),
        baselinePass: typeof rec.baselinePass === "boolean" ? rec.baselinePass : null,
        casesEvaluated: nonNegInt(rec.casesEvaluated),
        lastRunAt: optStr(rec.lastRunAt),
        runCount: nonNegInt(rec.runCount),
      };
    },
    (a, b) => a.repository.localeCompare(b.repository) || a.suite.localeCompare(b.suite),
  );
}

function sanitizeEvalBaselines(raw: unknown): KpiEvalBaselines {
  const r = asRecord(raw);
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

export function sanitizeOuterLoopFlags(raw: unknown): RepoOuterLoopAdoption | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = asRecord(raw);
  return Object.freeze({
    incremental: isExplicitTrue(r.incremental),
    unblock: isExplicitTrue(r.unblock),
    redMainRecovery: isExplicitTrue(r.redMainRecovery),
    telemetrySchedule: isExplicitTrue(r.telemetrySchedule),
    policyFile: isExplicitTrue(r.policyFile),
  });
}

export function sanitizeDevExRollupFields(rawRollup: Record<string, unknown>) {
  return Object.freeze({
    postMergeRevert: sanitizePostMergeRevert(rawRollup.postMergeRevert),
    devexLatency: sanitizeDevExLatency(rawRollup.devexLatency),
    reviewRounds: sanitizeReviewRounds(rawRollup.reviewRounds),
    evalBaselines: sanitizeEvalBaselines(rawRollup.evalBaselines),
  });
}

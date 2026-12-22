/**
 * Pure empirical DevEx & outer-loop bottleneck diagnostics (FIG B review rounds,
 * FIG D eval baseline regressions, and FIG E revert / fix-forward rework spikes).
 * Zero I/O.
 */

import type { ComputedKpiPostMergeRevert, ComputedKpiRollup } from "../../shared/kpi-types.ts";
import type { BottleneckFinding } from "../../shared/types.ts";

const REVIEW_ROUNDS_WARN_P95 = 7;
const REVIEW_ROUNDS_HIGH_P95 = 12;
const FIX_FORWARD_MIN_COUNT = 3;
const FIX_FORWARD_WARN_RATE = 0.25;

function isExplicitFalse(value: boolean | null | undefined): boolean {
  return typeof value === "boolean" && !value;
}

/** Format a concise post-merge revert summary including explicit, labeled, silent, and per-1k rate. */
export function formatPostMergeRevertSummary(rev: ComputedKpiPostMergeRevert): string {
  const breakdown: string[] = [];
  if (rev.explicitReverts > 0) breakdown.push(`${rev.explicitReverts} explicit`);
  if (rev.labeledReverts > 0) breakdown.push(`${rev.labeledReverts} labeled`);
  if (rev.silentReverts > 0) breakdown.push(`${rev.silentReverts} silent`);
  const detail = breakdown.length > 0 ? ` (${breakdown.join(", ")})` : "";
  const rateSuffix = rev.totalMerges > 0 ? ` [${rev.revertRatePer1k.toFixed(1)}/1k]` : "";
  return `${rev.revertedMerges} post-merge revert(s)${detail}${rateSuffix}`;
}

function buildEvalBaselineFinding(kpiRollup: ComputedKpiRollup): BottleneckFinding | null {
  const evals = kpiRollup.evalBaselines;
  if (!isExplicitFalse(evals.baselinePass) && evals.failingSuites <= 0) return null;
  const failedSuites = evals.suites.filter((s) => isExplicitFalse(s.baselinePass));
  const firstRepo = failedSuites[0]?.repository;
  const repoScope = failedSuites.length === 1 && firstRepo !== "unknown" ? firstRepo : undefined;
  const recallText = evals.recall === null ? "n/a" : `${(evals.recall * 100).toFixed(1)}%`;
  const precText = evals.precision === null ? "n/a" : `${(evals.precision * 100).toFixed(1)}%`;
  return Object.freeze({
    id: "kpi-eval-baseline",
    category: "eval-baseline" as const,
    severity: "high" as const,
    ...(repoScope ? { repository: repoScope } : {}),
    metric: "evalBaselines.failingSuites",
    threshold: 0,
    summary: `Eval baseline failed (${evals.failingSuites} failing suite(s); recall ${recallText}, precision ${precText}, ${evals.casesEvaluated} cases)`,
    metricValue: Math.max(1, evals.failingSuites),
  });
}

function buildReviewRoundsFinding(kpiRollup: ComputedKpiRollup): BottleneckFinding | null {
  const rounds = kpiRollup.reviewRounds;
  const p95 = rounds.reviewRoundsP95;
  if (p95 === null || p95 < REVIEW_ROUNDS_WARN_P95) return null;
  const worst = rounds.byRepo[0];
  const repoScope = rounds.byRepo.length === 1 && worst ? worst.repository : undefined;
  const worstNote = worst
    ? ` (highest: ${worst.repository} p95 ${worst.reviewRoundsP95 ?? 0})`
    : "";
  return Object.freeze({
    id: "kpi-review-rounds",
    category: "review-rounds" as const,
    severity: p95 >= REVIEW_ROUNDS_HIGH_P95 ? ("high" as const) : ("medium" as const),
    ...(repoScope ? { repository: repoScope } : {}),
    metric: "reviewRounds.reviewRoundsP95",
    threshold: REVIEW_ROUNDS_WARN_P95,
    summary: `Review rounds p95 is ${p95} (p50 ${rounds.reviewRoundsP50 ?? 0}, n=${rounds.prCount})${worstNote}`,
    metricValue: p95,
  });
}

function buildFixForwardFinding(kpiRollup: ComputedKpiRollup): BottleneckFinding | null {
  const rev = kpiRollup.postMergeRevert;
  if (rev.fixForwardMerges < FIX_FORWARD_MIN_COUNT || rev.fixForwardRate < FIX_FORWARD_WARN_RATE) {
    return null;
  }
  const worstRepo = [...rev.byRepo].sort(
    (a, b) => b.fixForwardRate - a.fixForwardRate || b.fixForwardMerges - a.fixForwardMerges,
  )[0];
  const repoNote = worstRepo
    ? ` (top: ${worstRepo.repository} ${(worstRepo.fixForwardRate * 100).toFixed(1)}%)`
    : "";
  const repoScope = rev.byRepo.length === 1 && worstRepo ? worstRepo.repository : undefined;
  return Object.freeze({
    id: "kpi-fix-forward-rate",
    category: "revert-rate" as const,
    severity: "medium" as const,
    ...(repoScope ? { repository: repoScope } : {}),
    metric: "postMergeRevert.fixForwardRate",
    threshold: FIX_FORWARD_WARN_RATE,
    summary: `Fix-forward rework rate ${(rev.fixForwardRate * 100).toFixed(1)}% (${rev.fixForwardMerges}/${rev.totalMerges} merges)${repoNote}`,
    metricValue: rev.fixForwardRate,
  });
}

/**
 * Emit actionable bottlenecks when eval baselines fail, P95 review rounds spike,
 * or fix-forward rework climbs past threshold.
 */
export function buildDevExBottlenecks(kpiRollup: ComputedKpiRollup): readonly BottleneckFinding[] {
  const candidates = [
    buildEvalBaselineFinding(kpiRollup),
    buildReviewRoundsFinding(kpiRollup),
    buildFixForwardFinding(kpiRollup),
  ];
  return Object.freeze(candidates.filter((item): item is BottleneckFinding => item !== null));
}

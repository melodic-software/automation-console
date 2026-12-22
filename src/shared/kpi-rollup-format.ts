/**
 * Markdown formatter for console KPI rollups.
 * Zero Node builtins, zero I/O.
 */

import type { KpiRollup } from "./kpi-types.ts";

function fmtMs(v: number | null): string {
  return v === null ? "n/a" : `${Math.round(v)} ms`;
}

function pct(v: number): string {
  return `${(v * 100).toFixed(1)}%`;
}

function formatReleasePhase(rollup: KpiRollup): string {
  const devex = rollup.devexLatency;
  if (!devex) return "n/a";
  if (devex.mergeToReleaseMs.count > 0) {
    return `${fmtMs(devex.mergeToReleaseMs.p50Ms)} / ${fmtMs(devex.mergeToReleaseMs.p90Ms)}`;
  }
  return devex.pendingReleaseCount > 0 ? `pending (${devex.pendingReleaseCount})` : "n/a";
}

function formatEvalMarkdownRow(rollup: KpiRollup): string | null {
  const evals = rollup.evalBaselines;
  if (!evals || evals.runCount <= 0) return null;
  const passText = evals.baselinePass === null ? "pending" : evals.baselinePass ? "pass" : "fail";
  const recallText = evals.recall === null ? "n/a" : pct(evals.recall);
  const precText = evals.precision === null ? "n/a" : pct(evals.precision);
  return `| Eval baselines (recall / precision / status) | \`${recallText}\` / \`${precText}\` / \`${passText}\` (${evals.casesEvaluated} cases) |`;
}

function buildDevExMarkdownRows(rollup: KpiRollup): string[] {
  const rows: string[] = [];
  const devex = rollup.devexLatency;
  if (devex) {
    rows.push(
      `| 3-phase latency (push->appr / appr->merge / merge->rel p50) | \`${fmtMs(devex.pushToApprovalMs.p50Ms)}\` / \`${fmtMs(devex.approvalToMergeMs.p50Ms)}\` / \`${formatReleasePhase(rollup)}\` |`,
    );
  }
  const rounds = rollup.reviewRounds;
  if (rounds && rounds.prCount > 0) {
    rows.push(
      `| Review rounds (p50 / p95) | \`${rounds.reviewRoundsP50 ?? "n/a"}\` / \`${rounds.reviewRoundsP95 ?? "n/a"}\` (n=${rounds.prCount}) |`,
    );
  }
  const evalRow = formatEvalMarkdownRow(rollup);
  if (evalRow) rows.push(evalRow);
  return rows;
}

export function renderKpiRollupMarkdown(rollup: KpiRollup): string {
  const rev = rollup.postMergeRevert;
  const revDetail =
    typeof rev.fixForwardMerges === "number"
      ? ` (${rev.revertedMerges}/${rev.totalMerges}; ${(rev.revertRatePer1k ?? 0).toFixed(2)}/1k; fix-forward ${pct(rev.fixForwardRate ?? 0)})`
      : ` (${rev.revertedMerges}/${rev.totalMerges})`;
  const rows = [
    "### Automation KPI Scorecard",
    "",
    "| KPI | Value |",
    "| --- | --- |",
    `| E2E lead time (p50 / p90) | \`${fmtMs(rollup.e2eLeadTime.p50Ms)}\` / \`${fmtMs(rollup.e2eLeadTime.p90Ms)}\` (n=${rollup.e2eLeadTime.count}) |`,
    `| Workflow skip / repeat rate | \`${pct(rollup.workflowSkipRepeat.skipRate)}\` / \`${pct(rollup.workflowSkipRepeat.repeatRate)}\` (n=${rollup.workflowSkipRepeat.totalRuns}) |`,
    `| PR CI hold churn | \`${rollup.prCiHoldChurn.ciHoldEvents}\` holds, \`${rollup.prCiHoldChurn.rechecksAfterHold}\` rechecks |`,
    `| Merge queue eviction / residency p90 | \`${pct(rollup.mergeQueue.evictionRate)}\` / \`${fmtMs(rollup.mergeQueue.residencyP90Ms)}\` |`,
    `| Concurrency saturation | \`${pct(rollup.concurrencySaturation.saturationRate)}\` (avg util \`${pct(rollup.concurrencySaturation.avgUtilization)}\`) |`,
    `| Token peak usage (leg / run) | \`${rollup.tokenUsage.peakLegTokens}\` / \`${rollup.tokenUsage.peakRunTokens}\` |`,
    `| Autonomous merge share | \`${pct(rollup.autonomousMerge.laneEligibleAutonomousMergeShare)}\` lane-eligible (${rollup.autonomousMerge.laneEligibleAutonomousMerges}/${rollup.autonomousMerge.laneEligibleMerges}); all-PR \`${pct(rollup.autonomousMerge.autonomousMergeShare)}\` (${rollup.autonomousMerge.autonomousMerges}/${rollup.autonomousMerge.totalMerges}) |`,
    `| Post-merge revert rate | \`${pct(rev.revertRate)}\`${revDetail} |`,
    `| Perf budget breaches | \`${rollup.perfBudget.budgetBreaches}\`/${rollup.perfBudget.checksCount} (p95 \`${fmtMs(rollup.perfBudget.p95DurationMs)}\`) |`,
    ...buildDevExMarkdownRows(rollup),
    "",
  ];
  return rows.join("\n");
}

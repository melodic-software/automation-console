/**
 * Pure empirical DevEx & outer-loop KPI scorecard cards for `slices/dashboard`.
 * Zero Node builtins, zero I/O.
 */

import type { KpiEvalBaselines, KpiLatencyPhaseStats } from "../../shared/kpi-types.ts";
import { pluralize } from "./copy-vocabulary.ts";
import {
  formatDurationMs,
  formatPercent,
  type KpiCardViewModel,
  type MetricTone,
  type NormalizedDashboardSnapshot,
} from "./formatters.ts";

const EMPTY_PHASE: KpiLatencyPhaseStats = Object.freeze({ count: 0, p50Ms: null, p90Ms: null });

function makeDevExCard(
  id: string,
  label: string,
  primaryValue: string,
  detail: string,
  meta: { readonly tone: MetricTone; readonly ratio: number | null },
): KpiCardViewModel {
  return Object.freeze({
    id,
    label,
    primaryValue,
    detail,
    tone: meta.tone,
    ratio: meta.ratio,
    sparkline: Object.freeze([]),
  });
}

function resolveReleaseLabel(
  mtr: KpiLatencyPhaseStats,
  pendingReleaseCount: number,
  field: "p50Ms" | "p90Ms",
): string {
  if (mtr.count > 0) return formatDurationMs(mtr[field]);
  return pendingReleaseCount > 0 ? "Pending" : "n/a";
}

function phaseLatencyTone(
  hasAny: boolean,
  pta: KpiLatencyPhaseStats,
  atm: KpiLatencyPhaseStats,
): MetricTone {
  if (!hasAny) return "neutral";
  const slowPta = pta.p90Ms !== null && pta.p90Ms > 3_600_000;
  const slowAtm = atm.p90Ms !== null && atm.p90Ms > 3_600_000;
  return slowPta || slowAtm ? "warn" : "ok";
}

function buildPhaseLatencyCard(snapshot: NormalizedDashboardSnapshot): KpiCardViewModel {
  const lat = snapshot.bottlenecks.kpiRollup.devexLatency;
  const pta = lat?.pushToApprovalMs ?? EMPTY_PHASE;
  const atm = lat?.approvalToMergeMs ?? EMPTY_PHASE;
  const mtr = lat?.mergeToReleaseMs ?? EMPTY_PHASE;
  const pendingCount = lat?.pendingReleaseCount ?? 0;
  const hasAny = pta.count > 0 || atm.count > 0 || mtr.count > 0;
  const relP50 = resolveReleaseLabel(mtr, pendingCount, "p50Ms");
  const relP90 = resolveReleaseLabel(mtr, pendingCount, "p90Ms");
  const pendingNote = pendingCount > 0 ? ` · ${pluralize(pendingCount, "pending release")}` : "";
  const primaryValue = hasAny
    ? `${formatDurationMs(pta.p50Ms)} / ${formatDurationMs(atm.p50Ms)} / ${relP50}`
    : "No data yet";
  const detail = hasAny
    ? `p50 Push->Approval / Approval->Merge / Merge->Release · p90 ${formatDurationMs(pta.p90Ms)} / ${formatDurationMs(atm.p90Ms)} / ${relP90}${pendingNote}`
    : "No 3-phase PR latency samples recorded yet";
  return makeDevExCard("devex-phase-latency", "3-Phase DevEx Latency (p50)", primaryValue, detail, {
    tone: phaseLatencyTone(hasAny, pta, atm),
    ratio: null,
  });
}

function reviewRoundsTone(hasData: boolean, p95: number | null): MetricTone {
  if (!hasData) return "neutral";
  const safe = p95 ?? 0;
  if (safe >= 12) return "danger";
  return safe >= 7 ? "warn" : "ok";
}

function buildReviewRoundsCard(snapshot: NormalizedDashboardSnapshot): KpiCardViewModel {
  const rr = snapshot.bottlenecks.kpiRollup.reviewRounds;
  const count = rr?.prCount ?? 0;
  const hasData = count > 0;
  const p50 = rr?.reviewRoundsP50 ?? null;
  const p95 = rr?.reviewRoundsP95 ?? null;
  const worst = rr?.byRepo[0];
  const worstNote = worst ? ` · top ${worst.repository} p95 ${worst.reviewRoundsP95 ?? 0}` : "";
  return makeDevExCard(
    "review-rounds",
    "Review Rounds (p50 / p95)",
    hasData ? `${p50 ?? "n/a"} / ${p95 ?? "n/a"}` : "No data yet",
    hasData
      ? `${pluralize(count, "merged PR")} · max ${rr?.maxReviewRounds ?? 0}${worstNote}`
      : "No PR review-round samples recorded yet",
    {
      tone: reviewRoundsTone(hasData, p95),
      ratio: hasData && p95 !== null ? Math.min(1, p95 / 12) : null,
    },
  );
}

function revertReworkTone(
  hasData: boolean,
  per1k: number,
  revertedMerges: number,
  fixRate: number,
): MetricTone {
  if (!hasData) return "neutral";
  if (per1k >= 3 || fixRate >= 0.35) return "danger";
  return revertedMerges > 0 || fixRate >= 0.25 ? "warn" : "ok";
}

function buildRevertReworkCard(snapshot: NormalizedDashboardSnapshot): KpiCardViewModel {
  const rev = snapshot.bottlenecks.kpiRollup.postMergeRevert;
  const hasData = rev.totalMerges > 0 || rev.revertedMerges > 0;
  const per1k = rev.revertRatePer1k ?? 0;
  const fixRate = rev.fixForwardRate ?? 0;
  const fixCount = rev.fixForwardMerges ?? 0;
  const detail = hasData
    ? `${rev.explicitReverts ?? 0} explicit · ${rev.labeledReverts ?? 0} labeled · ${rev.silentReverts ?? 0} silent · ${fixCount}/${rev.totalMerges} fix-forward`
    : "No merged PR rework telemetry recorded yet";
  return makeDevExCard(
    "revert-rework",
    "Reverts (/1k) & Fix-Forwards",
    hasData ? `${per1k.toFixed(1)}/1k · ${formatPercent(fixRate)} fix:` : "No data yet",
    detail,
    {
      tone: revertReworkTone(hasData, per1k, rev.revertedMerges, fixRate),
      ratio: hasData ? Math.min(1, fixRate) : null,
    },
  );
}

function resolveEvalStatus(ev: KpiEvalBaselines | undefined): {
  readonly label: string;
  readonly tone: MetricTone;
} {
  if (!ev || ev.runCount === 0) return { label: "No data yet", tone: "neutral" };
  if (ev.failingSuites > 0 || (typeof ev.baselinePass === "boolean" && !ev.baselinePass)) {
    return { label: "Fail", tone: "danger" };
  }
  if (typeof ev.baselinePass === "boolean" && ev.baselinePass) {
    return { label: "Pass", tone: "ok" };
  }
  return { label: "Recorded", tone: "info" };
}

function buildEvalBaselinesCard(snapshot: NormalizedDashboardSnapshot): KpiCardViewModel {
  const ev = snapshot.bottlenecks.kpiRollup.evalBaselines;
  const hasData = (ev?.runCount ?? 0) > 0;
  const status = resolveEvalStatus(ev);
  const recallStr = ev?.recall == null ? "n/a" : formatPercent(ev.recall);
  const precStr = ev?.precision == null ? "n/a" : formatPercent(ev.precision);
  return makeDevExCard(
    "eval-baselines",
    "Outer Loop Eval Baselines",
    hasData ? `${status.label} (${recallStr} / ${precStr})` : "No data yet",
    hasData
      ? `Recall ${recallStr} · Precision ${precStr} · ${pluralize(ev?.casesEvaluated ?? 0, "case")} · ${pluralize(ev?.suites.length ?? 0, "suite")}`
      : "No eval-review-pipeline baseline artifacts recorded yet",
    { tone: status.tone, ratio: ev?.recall ?? null },
  );
}

/** Build the 4 empirical DevEx & outer-loop KPI scorecard cards. */
export function buildDevExKpiCards(
  snapshot: NormalizedDashboardSnapshot,
): readonly KpiCardViewModel[] {
  return Object.freeze([
    buildPhaseLatencyCard(snapshot),
    buildReviewRoundsCard(snapshot),
    buildRevertReworkCard(snapshot),
    buildEvalBaselinesCard(snapshot),
  ]);
}

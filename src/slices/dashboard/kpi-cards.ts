/**
 * Pure KPI scorecard card builder for the automation-console HTML dashboard.
 * Zero I/O. Derives scorecard metrics from canonical `KpiRollup`, `FleetStatusReport`, and `RateLimitBudgetState`.
 */

import {
  DOD_AUTONOMOUS_MERGE_MIN,
  LEAD_TIME_HIGH_MS,
  LEAD_TIME_WARN_MS,
} from "../../shared/thresholds.ts";
import { pluralize } from "./copy-vocabulary.ts";
import {
  formatCompactCount,
  formatCompactUsd,
  formatDurationMs,
  formatPercent,
  type KpiCardViewModel,
  type MetricTone,
  type NormalizedDashboardSnapshot,
  type SparklineUnit,
} from "./formatters.ts";

interface CardExtras {
  readonly tone: MetricTone;
  readonly ratio: number | null;
  readonly sparkline?: readonly number[];
  readonly sparklineUnit?: SparklineUnit;
  readonly stackedSegments?: KpiCardViewModel["stackedSegments"];
}

function card(
  id: string,
  label: string,
  primaryValue: string,
  detail: string,
  ex: CardExtras,
): KpiCardViewModel {
  return Object.freeze({
    id,
    label,
    primaryValue,
    detail,
    tone: ex.tone,
    ratio: ex.ratio,
    sparkline: Object.freeze(ex.sparkline ?? []),
    ...(ex.sparklineUnit ? { sparklineUnit: ex.sparklineUnit } : {}),
    ...(ex.stackedSegments ? { stackedSegments: ex.stackedSegments } : {}),
  });
}

function buildLeadTimeCard(snapshot: NormalizedDashboardSnapshot): KpiCardViewModel {
  const lead = snapshot.bottlenecks.kpiRollup.e2eLeadTime;
  const spark = snapshot.history
    .map((h) => h.e2eLeadTime.p90Ms ?? h.e2eLeadTime.p50Ms)
    .filter((v): v is number => typeof v === "number");
  const tone: MetricTone =
    lead.count === 0 || lead.p90Ms === null
      ? "neutral"
      : lead.p90Ms > LEAD_TIME_HIGH_MS
        ? "danger"
        : lead.p90Ms > LEAD_TIME_WARN_MS
          ? "warn"
          : "ok";
  return card(
    "e2e-lead-time",
    "End-to-end lead time (p50 / p90)",
    lead.count > 0
      ? `${formatDurationMs(lead.p50Ms)} / ${formatDurationMs(lead.p90Ms)}`
      : "No data yet",
    lead.count > 0
      ? `${pluralize(lead.count, "merged PR")} · min ${formatDurationMs(lead.minMs)} · max ${formatDurationMs(lead.maxMs)}`
      : "No merged PR samples recorded yet",
    {
      tone,
      ratio:
        lead.count > 0 && lead.p90Ms !== null ? Math.min(1, lead.p90Ms / LEAD_TIME_HIGH_MS) : null,
      sparkline: spark,
      sparklineUnit: "ms",
    },
  );
}

function autoMergeTone(
  eligible: number,
  share: number,
  revertRate: number,
  reverted: number,
): MetricTone {
  if (eligible === 0) return "neutral";
  if (revertRate >= 0.02) return "danger";
  if (share >= DOD_AUTONOMOUS_MERGE_MIN) return reverted > 0 ? "warn" : "ok";
  return share >= 0.8 ? "warn" : "danger";
}

function buildAutonomousMergeCard(snapshot: NormalizedDashboardSnapshot): KpiCardViewModel {
  const auto = snapshot.bottlenecks.kpiRollup.autonomousMerge;
  const rev = snapshot.bottlenecks.kpiRollup.postMergeRevert;
  const spark = snapshot.history
    .filter((h) => h.autonomousMerge.laneEligibleMerges > 0)
    .map((h) => h.autonomousMerge.laneEligibleAutonomousMergeShare);
  const value =
    auto.laneEligibleMerges > 0
      ? formatPercent(auto.laneEligibleAutonomousMergeShare)
      : auto.totalMerges > 0
        ? "0 lane-eligible"
        : "No data yet";
  const detail =
    auto.totalMerges > 0
      ? `${auto.laneEligibleAutonomousMerges}/${auto.laneEligibleMerges} lane-eligible auto · ${formatPercent(auto.autonomousMergeShare)} all PRs · ${pluralize(rev.revertedMerges, "revert")}`
      : "No merges recorded yet";
  const tone = autoMergeTone(
    auto.laneEligibleMerges,
    auto.laneEligibleAutonomousMergeShare,
    rev.revertRate,
    rev.revertedMerges,
  );
  return card("autonomous-merge", "Autonomous Merge Share", value, detail, {
    tone,
    ratio: auto.laneEligibleMerges > 0 ? auto.laneEligibleAutonomousMergeShare : null,
    sparkline: spark,
    sparklineUnit: "ratio",
  });
}

function wipTone(hasData: boolean, satRate: number, ratio: number): MetricTone {
  if (!hasData) return "neutral";
  if (satRate > 0.5 || ratio >= 0.9) return "danger";
  return ratio >= 0.75 ? "warn" : "ok";
}

function buildWipCard(snapshot: NormalizedDashboardSnapshot): KpiCardViewModel {
  const sat = snapshot.bottlenecks.kpiRollup.concurrencySaturation;
  const repos = snapshot.status.repositories;
  const active = repos.reduce((sum, r) => sum + r.activeWipSlots, 0);
  const max = repos.reduce((sum, r) => sum + r.maxConcurrent, 0);
  const ratio = sat.samples > 0 ? sat.avgUtilization : max > 0 ? Math.min(1, active / max) : 0;
  const hasData = sat.samples > 0 || max > 0;
  const spark = snapshot.history
    .filter((h) => h.concurrencySaturation.samples > 0)
    .map((h) => h.concurrencySaturation.avgUtilization);
  const detail = hasData
    ? sat.samples > 0
      ? `Avg ${formatPercent(sat.avgUtilization)} · ${active}/${max} slots · ${formatPercent(sat.saturationRate)} saturated`
      : `${active}/${max} open PRs against limit (includes drafts)`
    : "No repositories tracked yet";
  return card(
    "wip-conwip",
    "PRs relative to limits",
    hasData ? formatPercent(ratio) : "No data yet",
    detail,
    {
      tone: wipTone(hasData, sat.saturationRate, ratio),
      ratio: hasData ? ratio : null,
      sparkline: spark,
      sparklineUnit: "ratio",
    },
  );
}

function buildChurnCard(snapshot: NormalizedDashboardSnapshot): KpiCardViewModel {
  const churn = snapshot.bottlenecks.kpiRollup.prCiHoldChurn;
  const hasData = churn.totalPrs > 0 || churn.ciHoldEvents > 0;
  const spark = snapshot.history
    .filter((h) => h.prCiHoldChurn.totalPrs > 0 || h.prCiHoldChurn.ciHoldEvents > 0)
    .map((h) => h.prCiHoldChurn.churnRate);
  const tone: MetricTone = hasData
    ? churn.ciHoldEvents === 0
      ? "ok"
      : churn.churnRate >= 1
        ? "danger"
        : "warn"
    : "neutral";
  return card(
    "ci-hold-churn",
    "Repeated CI holds",
    hasData ? pluralize(churn.ciHoldEvents, "hold") : "No data yet",
    hasData
      ? `${pluralize(churn.rechecksAfterHold, "recheck")} · avg ${churn.churnRate.toFixed(2)} holds/PR across ${pluralize(churn.totalPrs, "PR")}`
      : "No CI holds recorded yet",
    {
      tone,
      ratio: hasData && churn.totalPrs > 0 ? Math.min(1, churn.churnRate) : null,
      sparkline: spark,
    },
  );
}

function buildMergeQueueCard(snapshot: NormalizedDashboardSnapshot): KpiCardViewModel {
  const mq = snapshot.bottlenecks.kpiRollup.mergeQueue;
  const spark = snapshot.history
    .filter((h) => h.mergeQueue.enqueuedCount > 0)
    .map((h) => h.mergeQueue.evictionRate);
  const tone: MetricTone =
    mq.enqueuedCount === 0
      ? "neutral"
      : mq.evictionRate > 0.25
        ? "danger"
        : mq.evictedCount > 0
          ? "warn"
          : "ok";
  return card(
    "merge-queue",
    "Merge-Queue Eviction Rate",
    mq.enqueuedCount > 0 ? formatPercent(mq.evictionRate) : "No data yet",
    mq.enqueuedCount > 0
      ? `${mq.evictedCount}/${mq.enqueuedCount} evicted · residency p50 ${formatDurationMs(mq.residencyP50Ms)} / p90 ${formatDurationMs(mq.residencyP90Ms)}`
      : "No merge-queue events recorded yet",
    {
      tone,
      ratio: mq.enqueuedCount > 0 ? mq.evictionRate : null,
      sparkline: spark,
      sparklineUnit: "ratio",
    },
  );
}

function buildTokenUsageCard(snapshot: NormalizedDashboardSnapshot): KpiCardViewModel {
  const tok = snapshot.bottlenecks.kpiRollup.tokenUsage;
  const waste = snapshot.bottlenecks.kpiRollup.wasteSummary;
  const total = tok.totalInputTokens + tok.totalOutputTokens;
  const cacheCreate = tok.totalCacheCreationTokens ?? 0;
  const reasoning = tok.totalReasoningTokens ?? 0;
  const metered = tok.meteredCostUsd ?? tok.totalCostUsd;
  const oauth = tok.subscriptionIncludedCostUsd ?? 0;
  const hasData =
    total > 0 ||
    tok.totalCacheReadTokens > 0 ||
    cacheCreate > 0 ||
    reasoning > 0 ||
    tok.totalCostUsd > 0;
  const hasWaste = (waste?.maxTurnsCount ?? 0) > 0 || (waste?.fallbackHandoffCount ?? 0) > 0;
  const spark = snapshot.history
    .map((h) => h.tokenUsage.totalInputTokens + h.tokenUsage.totalOutputTokens)
    .filter((v) => v > 0);
  const parts = [
    `In ${formatCompactCount(tok.totalInputTokens)}`,
    `Out ${formatCompactCount(tok.totalOutputTokens)}`,
    ...(reasoning > 0 ? [`Reasoning ${formatCompactCount(reasoning)}`] : []),
    `Cache read ${formatCompactCount(tok.totalCacheReadTokens)}`,
    `Cache write ${formatCompactCount(cacheCreate)}`,
    `${formatCompactUsd(tok.totalCostUsd)} (Metered ${formatCompactUsd(metered)} · OAuth ${formatCompactUsd(oauth)})`,
  ];
  return card(
    "token-usage",
    "Token Usage",
    hasData ? `${formatCompactCount(total)} tokens` : "No data yet",
    hasData ? parts.join(" · ") : "No token usage recorded yet",
    {
      tone: hasData ? (hasWaste ? "warn" : "ok") : "neutral",
      ratio: tok.peakRunTokens > 0 ? Math.min(1, tok.peakLegTokens / tok.peakRunTokens) : null,
      sparkline: spark,
      sparklineUnit: "count",
    },
  );
}

function buildPerfBudgetCard(snapshot: NormalizedDashboardSnapshot): KpiCardViewModel {
  const perf = snapshot.bottlenecks.kpiRollup.perfBudget;
  const ratio =
    perf.checksCount > 0 ? Math.max(0, Math.min(1, perf.budgetBreaches / perf.checksCount)) : null;
  return card(
    "perf-budget",
    "Check duration budget",
    perf.checksCount > 0 ? `${perf.budgetBreaches}/${perf.checksCount} breaches` : "No data yet",
    perf.checksCount > 0
      ? `p95 ${formatDurationMs(perf.p95DurationMs)} vs ${formatDurationMs(perf.budgetMs)} budget (${pluralize(perf.checksCount, "check")})`
      : `Budget ${formatDurationMs(perf.budgetMs)} · no checks recorded yet`,
    { tone: perf.checksCount === 0 ? "neutral" : perf.budgetBreaches > 0 ? "warn" : "ok", ratio },
  );
}

function buildOpenPrsCard(snapshot: NormalizedDashboardSnapshot): KpiCardViewModel {
  const { summary, repositories } = snapshot.status;
  const findings = snapshot.bottlenecks.bottlenecks.length;
  const hasData = summary.repoCount > 0 || summary.totalPrs > 0 || findings > 0;
  const oldest = repositories.reduce<number | null>((maxAge, r) => {
    if (typeof r.oldestPrAgeMs === "number" && Number.isFinite(r.oldestPrAgeMs)) {
      return maxAge === null ? r.oldestPrAgeMs : Math.max(maxAge, r.oldestPrAgeMs);
    }
    return maxAge;
  }, null);
  const tone: MetricTone = hasData
    ? summary.ciRegressions > 0 || summary.blockedPrs > 0
      ? "danger"
      : summary.waitingPrs > 0 || findings > 0
        ? "warn"
        : "ok"
    : "neutral";
  return card(
    "open-prs-blockers",
    "Open PRs & Blockers",
    hasData
      ? `${pluralize(summary.totalPrs, "PR")} · ${pluralize(findings, "alert")}`
      : "No data yet",
    hasData
      ? `${summary.readyPrs} ready · ${summary.waitingPrs} waiting · ${summary.blockedPrs} blocked${oldest === null ? "" : ` · oldest ${formatDurationMs(oldest)}`}`
      : "No repositories monitored yet",
    {
      tone,
      ratio: null,
      stackedSegments: Object.freeze([
        Object.freeze({ label: "Ready", value: summary.readyPrs, tone: "ok" as const }),
        Object.freeze({ label: "Waiting", value: summary.waitingPrs, tone: "warn" as const }),
        Object.freeze({ label: "Blocked", value: summary.blockedPrs, tone: "danger" as const }),
      ]),
    },
  );
}

function buildRateLimitCard(snapshot: NormalizedDashboardSnapshot): KpiCardViewModel {
  const budget = snapshot.budget;
  const ratio =
    budget && budget.limit !== null && budget.limit > 0 && budget.remaining !== null
      ? Math.max(0, Math.min(1, budget.remaining / budget.limit))
      : null;
  const tone: MetricTone =
    ratio === null ? "neutral" : ratio < 0.15 ? "danger" : ratio < 0.35 ? "warn" : "ok";
  return card(
    "rate-limit-headroom",
    "Remaining API requests",
    ratio !== null && budget
      ? `${formatPercent(ratio)} (${budget.remaining}/${budget.limit})`
      : budget
        ? `${pluralize(budget.requestsSent, "req")} / ${budget.notModifiedHits} 304s`
        : "Offline",
    budget
      ? `${pluralize(budget.requestsSent, "request")} · ${budget.notModifiedHits} ETag 304 hits · peak ${formatPercent(budget.peakUtilizationRatio)}`
      : "No live GitHub API budget attached",
    { tone, ratio },
  );
}

function buildSkipRepeatCard(snapshot: NormalizedDashboardSnapshot): KpiCardViewModel {
  const sr = snapshot.bottlenecks.kpiRollup.workflowSkipRepeat;
  const tone: MetricTone =
    sr.totalRuns === 0 ? "neutral" : sr.skipRate > 0.2 || sr.repeatRate > 0.2 ? "warn" : "ok";
  return card(
    "skip-repeat",
    "Workflow Skip / Repeat",
    sr.totalRuns > 0
      ? `${formatPercent(sr.skipRate)} / ${formatPercent(sr.repeatRate)}`
      : "No data yet",
    sr.totalRuns > 0
      ? `${sr.skippedRuns} skipped · ${sr.repeatRuns} repeated across ${pluralize(sr.totalRuns, "run")}`
      : "No workflow runs recorded yet",
    { tone, ratio: sr.totalRuns > 0 ? Math.min(1, sr.skipRate + sr.repeatRate) : null },
  );
}

function buildRunnerQueueCard(snapshot: NormalizedDashboardSnapshot): KpiCardViewModel | null {
  const q = snapshot.bottlenecks.runnerQueueWait;
  if (!q) return null;
  const hasData = q.sampleCount > 0;
  const tone: MetricTone = hasData
    ? q.sustained
      ? "danger"
      : q.breachCount > 0
        ? "warn"
        : "ok"
    : "neutral";
  const hop =
    (q.hopSampleCount ?? 0) > 0
      ? ` · hop p50 ${formatDurationMs(q.p50HopWaitMs ?? null)} / p95 ${formatDurationMs(q.p95HopWaitMs ?? null)}`
      : "";
  return card(
    "runner-queue-wait",
    "Runner Queue & Hop Wait",
    hasData ? `${formatDurationMs(q.p50Ms)} / ${formatDurationMs(q.p95Ms)}` : "No data yet",
    hasData
      ? `${q.breachCount}/${q.sampleCount} over ${formatDurationMs(q.thresholdMs)} · max ${formatDurationMs(q.maxMs)}${hop}`
      : "No runner queue samples recorded yet",
    { tone, ratio: hasData ? Math.min(1, q.breachCount / q.sampleCount) : null },
  );
}

/**
 * Build ordered KPI cards covering E2E lead time, autonomous merge share, WIP/CONWIP,
 * CI hold churn, merge-queue evictions, token usage, perf budget, open PRs/blockers,
 * rate-limit headroom, workflow skip/repeat rate, and optional runner queue wait.
 */
export function buildKpiCards(snapshot: NormalizedDashboardSnapshot): readonly KpiCardViewModel[] {
  const queueCard = buildRunnerQueueCard(snapshot);
  return Object.freeze([
    buildLeadTimeCard(snapshot),
    buildAutonomousMergeCard(snapshot),
    buildWipCard(snapshot),
    buildChurnCard(snapshot),
    buildMergeQueueCard(snapshot),
    buildTokenUsageCard(snapshot),
    buildPerfBudgetCard(snapshot),
    buildOpenPrsCard(snapshot),
    buildRateLimitCard(snapshot),
    buildSkipRepeatCard(snapshot),
    ...(queueCard ? [queueCard] : []),
  ]);
}

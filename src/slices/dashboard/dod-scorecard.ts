import {
  DOD_AUTONOMOUS_MERGE_MIN,
  DOD_E2E_P50_TARGET_MS,
  DOD_E2E_P90_TARGET_MS,
  DOD_MAIN_RED_MAX_MS,
  DOD_MQ_EVICTION_MAX,
  DOD_PR_CI_FAIL_MAX,
  DOD_TOKEN_PEAK_MAX,
} from "../../shared/thresholds.ts";
import type { DodKpiItem, DodScorecard, DodStatus } from "../../shared/types.ts";
import { pluralize } from "./copy-vocabulary.ts";
import { formatDurationMs, formatPercent, type NormalizedDashboardSnapshot } from "./formatters.ts";
import { renderBulletMeterSvg } from "./micro-viz.ts";
import type { StageMetricsSummary } from "./stage-taxonomy.ts";

const UNIT_MIN: Readonly<Record<string, number>> = {
  ms: 1 / 60_000,
  s: 1 / 60,
  m: 1,
  h: 60,
  d: 1_440,
  y: 525_600,
};

const MAIN_RED_MAX_MIN = DOD_MAIN_RED_MAX_MS / 60_000;
const E2E_P90_TARGET_MIN = DOD_E2E_P90_TARGET_MS / 60_000;

const DOD_PCT_METER: Readonly<Record<string, readonly [number, number, "below" | "above"]>> = {
  "pr-ci-reliability": [50, DOD_PR_CI_FAIL_MAX * 100, "below"],
  "merge-queue-health": [25, DOD_MQ_EVICTION_MAX * 100, "below"],
  "github-token-peak": [100, DOD_TOKEN_PEAK_MAX * 100, "below"],
  "autonomous-merge-share": [100, DOD_AUTONOMOUS_MERGE_MIN * 100, "above"],
};

function parseDurationMinutes(text: string): number | null {
  const m = /(\d+(?:\.\d+)?)\s*(ms|s|m|h|d|y)\b/iu.exec(text);
  return m?.[1] && m[2] ? Number(m[1]) * (UNIT_MIN[m[2].toLowerCase()] ?? 1) : null;
}

function resolveCompositePctValue(item: DodKpiItem, max: number, target: number): number | null {
  const pctVal = /(\d+(?:\.\d+)?)%/u.exec(item.currentValue)?.[1];
  let val = pctVal ? Number(pctVal) : null;
  if (item.id === "merge-queue-health") {
    const redMin = parseDurationMinutes(item.currentValue.split("/")[1] ?? "");
    if (redMin !== null)
      val = Math.max(val ?? 0, Math.min(max, (redMin / MAIN_RED_MAX_MIN) * target));
  } else if (item.id === "pr-ci-reliability") {
    const holds = /(\d+)\s+circular\s+holds?/iu.exec(item.currentValue)?.[1];
    if (holds && Number(holds) > 0)
      val = Math.max(val ?? 0, Math.min(max, target + Number(holds) * 10));
  }
  return val;
}

export function renderDodBulletMeter(item: DodKpiItem): string {
  const ariaLabel = `${item.label} vs target (${item.target})`;
  const pct = DOD_PCT_METER[item.id];
  let cfg: readonly [number | null, number, number, "below" | "above"];
  if (item.id === "e2e-lead-time") {
    cfg = [
      parseDurationMinutes(item.currentValue.split("/")[1] ?? item.currentValue),
      2 * E2E_P90_TARGET_MIN,
      E2E_P90_TARGET_MIN,
      "below",
    ];
  } else if (pct) {
    cfg = [resolveCompositePctValue(item, pct[0], pct[1]), pct[0], pct[1], pct[2]];
  } else {
    const ready = /(\d+)\s+ready/iu.exec(item.currentValue);
    const alert = /(\d+)\s+high\s+alerts?/iu.exec(item.currentValue);
    const val =
      item.status === "pending" && !ready && !alert
        ? null
        : Number(ready?.[1] ?? 0) + Number(alert?.[1] ?? 0);
    cfg = [val, 10, 0.5, "below"];
  }
  return renderBulletMeterSvg({
    value: cfg[0],
    max: cfg[1],
    target: cfg[2],
    targetDirection: cfg[3],
    tone: item.tone,
    ariaLabel,
  });
}

type Meta = readonly [id: string, label: string, target: string];

function makeItem(meta: Meta, currentValue: string, status: DodStatus, detail: string): DodKpiItem {
  const tone: DodKpiItem["tone"] =
    status === "pass" ? "ok" : status === "fail" ? "danger" : "neutral";
  return Object.freeze({
    id: meta[0],
    label: meta[1],
    target: meta[2],
    currentValue,
    status,
    tone,
    detail,
  });
}

function evaluateE2eLeadTime(snapshot: NormalizedDashboardSnapshot): DodKpiItem {
  const lead = snapshot.bottlenecks.kpiRollup.e2eLeadTime;
  const meta: Meta = ["e2e-lead-time", "End-to-end lead time", "p50 < 45m / p90 < 3h"];
  if (lead.count === 0 || lead.p50Ms === null || lead.p90Ms === null) {
    return makeItem(
      meta,
      "Pending (0 samples)",
      "pending",
      "Awaiting merged PR lead-time telemetry",
    );
  }
  const pass = lead.p50Ms < DOD_E2E_P50_TARGET_MS && lead.p90Ms < DOD_E2E_P90_TARGET_MS;
  return makeItem(
    meta,
    `${formatDurationMs(lead.p50Ms)} / ${formatDurationMs(lead.p90Ms)}`,
    pass ? "pass" : "fail",
    pluralize(lead.count, "merged PR"),
  );
}

function hasCleanZeroPrSnapshot(snapshot: NormalizedDashboardSnapshot): boolean {
  if (snapshot.status.summary.repoCount <= 0 || snapshot.status.summary.totalPrs !== 0)
    return false;
  return !snapshot.status.repositories.some(
    (r) => r.stale || r.gaps?.some((g) => g.source === "Pull requests"),
  );
}

function evaluatePrCiReliability(
  snapshot: NormalizedDashboardSnapshot,
  stages: readonly StageMetricsSummary[],
): DodKpiItem {
  const churn = snapshot.bottlenecks.kpiRollup.prCiHoldChurn;
  const prStage = stages.find((s) => s.id === "pr-pipeline");
  const meta: Meta = [
    "pr-ci-reliability",
    "Failed and repeated PR checks",
    "raw fail < 15% & circular holds 0",
  ];
  const hasRuns = prStage !== undefined && prStage.spanCount > 0;
  const rawFail = hasRuns ? prStage.failureCount / prStage.spanCount : null;
  const hasHolds =
    churn.totalPrs > 0 ||
    churn.ciHoldEvents > 0 ||
    churn.rechecksAfterHold > 0 ||
    hasCleanZeroPrSnapshot(snapshot);
  const circular = churn.rechecksAfterHold;

  if (!hasRuns && !hasHolds) {
    return makeItem(
      meta,
      "Pending (0 samples)",
      "pending",
      "Awaiting PR pipeline runs and CI-hold telemetry",
    );
  }
  const failed = (rawFail !== null && rawFail >= DOD_PR_CI_FAIL_MAX) || circular > 0;
  const status: DodStatus = failed ? "fail" : !hasRuns || !hasHolds ? "pending" : "pass";
  const failLabel = rawFail === null ? "Runs pending" : `${formatPercent(rawFail)} fail`;
  const holdLabel = hasHolds ? pluralize(circular, "circular hold") : "Holds pending";
  const runDetail = hasRuns
    ? `${prStage.failureCount}/${prStage.spanCount} pipeline runs failed`
    : "PR-pipeline run telemetry unavailable";
  const holdDetail = hasHolds
    ? `${pluralize(circular, "circular recheck")} across ${pluralize(churn.totalPrs, "PR")}`
    : "CI-hold telemetry unavailable";
  return makeItem(meta, `${failLabel} / ${holdLabel}`, status, `${runDetail}; ${holdDetail}`);
}

function formatIncompleteNote(repos: readonly string[], prefix: string): string {
  if (repos.length === 0) return "";
  const extra = repos.length > 3 ? `, +${repos.length - 3} more` : "";
  return ` (${prefix}: ${repos.slice(0, 3).join(", ")}${extra})`;
}

function formatMainRedNotes(snapshot: NormalizedDashboardSnapshot): string {
  const byRepo = snapshot.mainRedByRepo;
  let stateNote = "";
  if (byRepo.some((item) => typeof item.currentlyRed === "boolean")) {
    const active = byRepo.filter((item) => Boolean(item.currentlyRed)).length;
    stateNote = active > 0 ? ` (${active} currently red)` : " (all currently green; rolling off)";
  }
  if (byRepo.length === 0) return stateNote;
  const top = byRepo
    .slice(0, 3)
    .map(
      (item) =>
        `${item.repository} ${formatDurationMs(item.durationMs)} (${item.intervals.length}${item.currentlyRed ? ", red now" : ""})`,
    );
  const extra = byRepo.length > 3 ? `, +${byRepo.length - 3} more` : "";
  return `${stateNote} · Top: ${top.join(", ")}${extra}`;
}

function formatMainRedLabels(
  snapshot: NormalizedDashboardSnapshot,
  incompleteRepos: readonly string[],
  knownRedMs: number,
): { readonly redLabel: string; readonly redDetail: string } {
  const mainRedMs = snapshot.mainRedDurationMs;
  const notes = formatMainRedNotes(snapshot);
  const inc = formatIncompleteNote(incompleteRepos, "incomplete");
  if (mainRedMs !== null) {
    return {
      redLabel: `${formatDurationMs(mainRedMs)} red`,
      redDetail: `main red ${formatDurationMs(mainRedMs)}/7d${notes}`,
    };
  }
  if (knownRedMs >= DOD_MAIN_RED_MAX_MS) {
    return {
      redLabel: `>=${formatDurationMs(knownRedMs)} red`,
      redDetail: `known main red >=${formatDurationMs(knownRedMs)}/7d${notes}${inc}`,
    };
  }
  return {
    redLabel: "Main red pending",
    redDetail: `main-branch 7d red duration telemetry incomplete${inc}`,
  };
}

function evaluateMergeQueueHealth(snapshot: NormalizedDashboardSnapshot): DodKpiItem {
  const mq = snapshot.bottlenecks.kpiRollup.mergeQueue;
  const mainRedMs = snapshot.mainRedDurationMs;
  const incompleteRepos =
    snapshot.bottlenecks.mainRedIncompleteRepos ?? snapshot.bottlenecks.incompleteRepos ?? [];
  const knownRedMs = snapshot.mainRedByRepo.reduce((sum, item) => sum + item.durationMs, 0);
  const meta: Meta = [
    "merge-queue-health",
    "Queue removals and main branch failures",
    "MQ eviction < 5% & main red < 15m/7d",
  ];
  const hasMq = mq.enqueuedCount > 0;
  const hasRed = mainRedMs !== null;
  const knownRedBreached = !hasRed && knownRedMs >= DOD_MAIN_RED_MAX_MS;
  if (!hasMq && !hasRed && !knownRedBreached) {
    return makeItem(
      meta,
      "Pending (0 samples)",
      "pending",
      `Awaiting merge-queue and main-branch 7d telemetry${formatIncompleteNote(incompleteRepos, "incomplete coverage")}`,
    );
  }
  const mqFail = hasMq && mq.evictionRate >= DOD_MQ_EVICTION_MAX;
  const redFail = (hasRed && mainRedMs >= DOD_MAIN_RED_MAX_MS) || knownRedBreached;
  const status: DodStatus = mqFail || redFail ? "fail" : !hasMq || !hasRed ? "pending" : "pass";
  const mqLabel = hasMq ? `${formatPercent(mq.evictionRate)} evict` : "MQ pending";
  const mqDetail = hasMq
    ? `${mq.evictedCount}/${mq.enqueuedCount} MQ evicted`
    : "merge-queue telemetry unavailable";
  const { redLabel, redDetail } = formatMainRedLabels(snapshot, incompleteRepos, knownRedMs);
  return makeItem(meta, `${mqLabel} / ${redLabel}`, status, `${mqDetail}; ${redDetail}`);
}

function evaluateGithubTokenPeak(snapshot: NormalizedDashboardSnapshot): DodKpiItem {
  const budget = snapshot.budget;
  const meta: Meta = ["github-token-peak", "Peak GitHub API use", "peak < 50%"];
  const hasBudget =
    budget !== null &&
    (budget.requestsSent > 0 || budget.limit !== null || budget.peakUtilizationRatio > 0);
  if (!hasBudget) {
    return makeItem(
      meta,
      "Pending (offline)",
      "pending",
      "No live GitHub API rate-limit budget attached",
    );
  }
  const pass = budget.peakUtilizationRatio < DOD_TOKEN_PEAK_MAX;
  return makeItem(
    meta,
    formatPercent(budget.peakUtilizationRatio),
    pass ? "pass" : "fail",
    `${budget.remaining ?? "Unknown"}/${budget.limit ?? "Unknown"} remaining · ${pluralize(budget.notModifiedHits, "ETag 304 hit")}`,
  );
}

function evaluateAutonomousMerge(snapshot: NormalizedDashboardSnapshot): DodKpiItem {
  const auto = snapshot.bottlenecks.kpiRollup.autonomousMerge;
  const meta: Meta = ["autonomous-merge-share", "Autonomous Merge Share", ">= 98% (lane-eligible)"];
  if (auto.totalMerges === 0) {
    return makeItem(
      meta,
      "Pending (0 samples)",
      "pending",
      "Awaiting merged PR autonomy telemetry",
    );
  }
  const allPrNote = `all-PR ${formatPercent(auto.autonomousMergeShare)} (${auto.autonomousMerges}/${auto.totalMerges}, ${auto.humanAuthoredMerges} human-authored excluded)`;
  if (auto.laneEligibleMerges === 0) {
    return makeItem(
      meta,
      "Pending (0 lane-eligible)",
      "pending",
      `0 lane-eligible merges · ${allPrNote}`,
    );
  }
  const pass = auto.laneEligibleAutonomousMergeShare >= DOD_AUTONOMOUS_MERGE_MIN;
  return makeItem(
    meta,
    formatPercent(auto.laneEligibleAutonomousMergeShare),
    pass ? "pass" : "fail",
    `${auto.laneEligibleAutonomousMerges}/${auto.laneEligibleMerges} lane-eligible auto (${auto.laneEligibleManualMerges} manual) · ${allPrNote}`,
  );
}

function evaluateIssueBurndown(snapshot: NormalizedDashboardSnapshot): DodKpiItem {
  const { status, bottlenecks } = snapshot;
  const meta: Meta = [
    "issue-burndown",
    "Ready issues and high alerts",
    "0 open ready issues / 0 high alerts",
  ];
  if (status.summary.repoCount === 0) {
    return makeItem(meta, "Pending (0 repos)", "pending", "No monitored repositories attached yet");
  }
  const totalReady = status.repositories.reduce((sum, r) => sum + r.openReadyIssues, 0);
  const totalWip = status.repositories.reduce((sum, r) => sum + r.activeWipSlots, 0);
  const highAlerts = bottlenecks.bottlenecks.filter((b) => b.severity === "high").length;
  const incomplete =
    Boolean(snapshot.collector?.errors.length) ||
    status.repositories.some((r) => r.stale || Boolean(r.gaps?.length));
  if (!totalReady && !highAlerts && incomplete) {
    return makeItem(
      meta,
      "Incomplete",
      "pending",
      "Refresh after collection succeeds before confirming zero.",
    );
  }
  if (totalReady === 0 && highAlerts === 0) {
    return makeItem(
      meta,
      "0 ready / 0 high alerts",
      "pass",
      `${pluralize(status.summary.repoCount, "repo")} clear (${pluralize(status.summary.totalPrs, "open PR")})`,
    );
  }
  const stalled = status.repositories.filter(
    (r) => r.openReadyIssues > 0 && r.activeWipSlots === 0 && r.prCount === 0,
  );
  if (highAlerts > 0 || stalled.length > 0) {
    const stalledNote =
      stalled.length > 0
        ? ` · stalled: ${stalled
            .slice(0, 3)
            .map((r) => r.repository)
            .join(", ")}`
        : "";
    return makeItem(
      meta,
      `${totalReady} ready / ${pluralize(highAlerts, "high alert")}`,
      "fail",
      `${pluralize(status.summary.repoCount, "repo")} · ${pluralize(totalWip, "active slot")} · ${pluralize(status.summary.totalPrs, "open PR")}${stalledNote}`,
    );
  }
  return makeItem(
    meta,
    `${totalReady} ready / ${pluralize(totalWip, "active slot")}`,
    "pending",
    `Open work across ${pluralize(status.summary.repoCount, "repo")} (${pluralize(status.summary.totalPrs, "open PR")})`,
  );
}

export function buildDodScorecard(
  snapshot: NormalizedDashboardSnapshot,
  stages: readonly StageMetricsSummary[],
): DodScorecard {
  const items: readonly DodKpiItem[] = Object.freeze([
    evaluateE2eLeadTime(snapshot),
    evaluatePrCiReliability(snapshot, stages),
    evaluateMergeQueueHealth(snapshot),
    evaluateGithubTokenPeak(snapshot),
    evaluateAutonomousMerge(snapshot),
    evaluateIssueBurndown(snapshot),
  ]);
  let passedCount = 0;
  let failedCount = 0;
  let pendingCount = 0;
  for (const item of items) {
    if (item.status === "pass") passedCount += 1;
    else if (item.status === "fail") failedCount += 1;
    else pendingCount += 1;
  }
  const overallStatus: DodStatus = failedCount > 0 ? "fail" : pendingCount > 0 ? "pending" : "pass";
  return Object.freeze({
    programRef: "control-hub#39",
    passedCount,
    failedCount,
    pendingCount,
    totalCount: items.length,
    overallStatus,
    items,
  });
}

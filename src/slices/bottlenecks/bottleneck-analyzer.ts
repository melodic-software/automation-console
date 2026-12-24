import { computeKpiRollup, renderKpiRollupMarkdown } from "../../shared/kpi-rollup.ts";
import type { ComputedKpiRollup } from "../../shared/kpi-types.ts";
import { escapeTableCell, formatSchemaJson } from "../../shared/ndjson-format.ts";
import { selectPerfBudgetEvents } from "../../shared/perf-budget-dedupe.ts";
import { reconcileTelemetryEvents } from "../../shared/telemetry-reconciler.ts";
import { LEAD_TIME_HIGH_MS, LEAD_TIME_WARN_MS } from "../../shared/thresholds.ts";
import type {
  BottleneckFinding,
  BottlenecksReport,
  FleetStatusReport,
  RepoMainRedBreakdown,
  RepoSnapshotInput,
} from "../../shared/types.ts";
import { computeFleetStatus } from "../status/index.ts";
import { buildDevExBottlenecks, formatPostMergeRevertSummary } from "./devex-bottlenecks.ts";
import {
  buildHarnessProblemsBottleneck,
  renderHarnessProblemsMarkdown,
  summarizeHarnessProblems,
} from "./harness-problems.ts";
import {
  analyzeRunnerQueueWait,
  extractPerfBudgetOffenders,
  RUNNER_QUEUE_WAIT_THRESHOLD_MS,
} from "./perf-offenders.ts";
import { collectBlockedPrFindings, collectPrAgeFindingsForSnap } from "./pr-bottlenecks.ts";
import {
  buildMainRedAndDemotionFindings,
  buildSpendBreakdownSummary,
  buildWasteBottlenecks,
  findSaturatedRepos,
} from "./spend-bottlenecks.ts";

const SEVERITY_RANK: Readonly<Record<BottleneckFinding["severity"], number>> = Object.freeze({
  high: 3,
  medium: 2,
  low: 1,
});

const CATEGORY_IMPACT_BASE: Readonly<Record<BottleneckFinding["category"], number>> = Object.freeze(
  {
    "revert-rate": 900,
    "merge-queue": 800,
    "pr-blocker": 750,
    concurrency: 700,
    "ci-hold-churn": 650,
    "harness-problems": 600,
    "lead-time": 550,
    "perf-budget": 500,
    "runner-queue-wait": 500,
    tokens: 450,
    "eval-baseline": 400,
    "review-rounds": 400,
    "skip-repeat": 400,
    "pr-age": 350,
    "runner-waste": 200,
    "draft-pr": 100,
  },
);

const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 86_400_000;

const RATE_CATEGORIES = new Set<BottleneckFinding["category"]>([
  "revert-rate",
  "concurrency",
  "skip-repeat",
  "eval-baseline",
]);

function normalizeFindingMagnitude(finding: BottleneckFinding): number {
  const val =
    Number.isFinite(finding.metricValue) && finding.metricValue > 0 ? finding.metricValue : 0;
  if (val === 0) return 0;
  if (finding.id === "kpi-mq-evictions" || RATE_CATEGORIES.has(finding.category)) {
    return Math.min(100, val * 100);
  }
  if (finding.id === "kpi-main-red" || finding.category === "runner-queue-wait") {
    const scale = finding.threshold && finding.threshold > 0 ? finding.threshold : MS_PER_HOUR;
    return Math.min(100, (val / scale) * 10);
  }
  if (finding.category === "lead-time" || finding.category === "pr-age") {
    return Math.min(100, (val / MS_PER_DAY) * 20);
  }
  if (finding.category === "runner-waste") {
    return Math.min(100, (val / MS_PER_HOUR) * 10);
  }
  return Math.min(100, Math.log10(val + 1) * 35);
}

function computeImpactScore(finding: BottleneckFinding, hasCurrentlyRedMain: boolean): number {
  const base =
    finding.id === "kpi-main-red" && hasCurrentlyRedMain
      ? 1000
      : CATEGORY_IMPACT_BASE[finding.category];
  return base + normalizeFindingMagnitude(finding);
}

export interface AnalyzeBottlenecksInput {
  readonly events?: readonly Record<string, unknown>[];
  readonly preReconciled?: boolean;
  readonly repoSnapshots?: readonly RepoSnapshotInput[];
  readonly fleet?: FleetStatusReport;
  readonly observedAt?: string;
  readonly perfBudgetMs?: number;
  readonly queueWaitThresholdMs?: number;
  readonly mainRedDurationMs?: number | null;
  readonly knownMainRedDurationMs?: number | null;
  readonly mainRedByRepo?: readonly RepoMainRedBreakdown[];
  readonly mainRedIncompleteRepos?: readonly string[];
  readonly webBaseUrl?: string;
}

export interface RenderBottlenecksOptions {
  readonly pretty?: boolean;
  readonly ndjson?: boolean;
}

function readOptionalNonNegMs(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.round(value)
    : null;
}

function collectCoreKpiFindings(
  kpiRollup: ComputedKpiRollup,
  events: readonly Record<string, unknown>[],
  perfBudgetEvents: readonly Record<string, unknown>[],
  findings: BottleneckFinding[],
  webBaseUrl: string | undefined,
): void {
  const p90 = kpiRollup.e2eLeadTime.p90Ms;
  if (p90 !== null && p90 > LEAD_TIME_WARN_MS) {
    findings.push(
      Object.freeze({
        id: "kpi-e2e-lead-time",
        category: "lead-time" as const,
        severity: p90 > LEAD_TIME_HIGH_MS ? ("high" as const) : ("medium" as const),
        summary: `E2E lead time p90 is ${Math.round(p90 / MS_PER_MINUTE)}m`,
        metricValue: p90,
      }),
    );
  }
  if (kpiRollup.workflowSkipRepeat.skipRate > 0.2) {
    findings.push(
      Object.freeze({
        id: "kpi-skip-rate",
        category: "skip-repeat" as const,
        severity: "medium" as const,
        summary: `Workflow skip rate ${(kpiRollup.workflowSkipRepeat.skipRate * 100).toFixed(1)}%`,
        metricValue: kpiRollup.workflowSkipRepeat.skipRate,
      }),
    );
  }
  if (kpiRollup.prCiHoldChurn.ciHoldEvents > 0) {
    findings.push(
      Object.freeze({
        id: "kpi-ci-hold-churn",
        category: "ci-hold-churn" as const,
        severity: kpiRollup.prCiHoldChurn.churnRate >= 1 ? ("high" as const) : ("medium" as const),
        summary: `${kpiRollup.prCiHoldChurn.ciHoldEvents} CI hold(s), ${kpiRollup.prCiHoldChurn.rechecksAfterHold} recheck(s)`,
        metricValue: kpiRollup.prCiHoldChurn.churnRate,
      }),
    );
  }
  if (kpiRollup.mergeQueue.evictedCount > 0) {
    findings.push(
      Object.freeze({
        id: "kpi-mq-evictions",
        category: "merge-queue" as const,
        severity:
          kpiRollup.mergeQueue.evictionRate > 0.25 ? ("high" as const) : ("medium" as const),
        summary: `Merge queue evictions ${(kpiRollup.mergeQueue.evictionRate * 100).toFixed(1)}%`,
        metricValue: kpiRollup.mergeQueue.evictionRate,
      }),
    );
  }
  collectSaturationAndRevertFindings(kpiRollup, events, perfBudgetEvents, findings, webBaseUrl);
}

function collectSaturationAndRevertFindings(
  kpiRollup: ComputedKpiRollup,
  events: readonly Record<string, unknown>[],
  perfBudgetEvents: readonly Record<string, unknown>[],
  findings: BottleneckFinding[],
  webBaseUrl: string | undefined,
): void {
  const saturatedRepos = findSaturatedRepos(events);
  if (kpiRollup.concurrencySaturation.saturationRate > 0.5 || saturatedRepos.repos.length > 0) {
    const rate =
      kpiRollup.concurrencySaturation.saturationRate > 0.5
        ? kpiRollup.concurrencySaturation.saturationRate
        : saturatedRepos.peakRate;
    const repoScope = saturatedRepos.repos.length === 1 ? saturatedRepos.repos[0] : undefined;
    const repoSuffix =
      saturatedRepos.repos.length > 0 ? ` (${saturatedRepos.repos.slice(0, 3).join(", ")})` : "";
    findings.push(
      Object.freeze({
        id: "kpi-concurrency-saturation",
        category: "concurrency" as const,
        severity: "high" as const,
        ...(repoScope ? { repository: repoScope } : {}),
        summary: `Concurrency saturated ${(rate * 100).toFixed(1)}% of samples${repoSuffix}`,
        metricValue: rate,
      }),
    );
  }
  if (kpiRollup.postMergeRevert.revertedMerges > 0) {
    findings.push(
      Object.freeze({
        id: "kpi-post-merge-revert",
        category: "revert-rate" as const,
        severity: "high" as const,
        summary: formatPostMergeRevertSummary(kpiRollup.postMergeRevert),
        metricValue: kpiRollup.postMergeRevert.revertRate,
      }),
    );
  }
  if (kpiRollup.perfBudget.budgetBreaches > 0) {
    const threshold = kpiRollup.perfBudget.budgetMs;
    const offenders = extractPerfBudgetOffenders(perfBudgetEvents, threshold, webBaseUrl);
    const top = offenders.topOffenders[0];
    const slowestDetail = top
      ? ` (slowest: ${top.job} in ${top.repository} at ${Math.round(top.durationMs / 1000)}s)`
      : "";
    findings.push(
      Object.freeze({
        id: "kpi-perf-budget",
        category: "perf-budget" as const,
        severity: "medium" as const,
        repository: offenders.repository,
        metric: "perfBudget.durationMs",
        threshold,
        topOffenders: offenders.topOffenders,
        summary: `${kpiRollup.perfBudget.budgetBreaches} perf budget breach(es)${slowestDetail}`,
        metricValue: kpiRollup.perfBudget.budgetBreaches,
      }),
    );
  }
}

function collectQueueWaitFinding(
  events: readonly Record<string, unknown>[],
  rawThreshold: number | undefined,
  findings: BottleneckFinding[],
) {
  const queueWaitThresholdMs =
    typeof rawThreshold === "number" && Number.isFinite(rawThreshold) && rawThreshold > 0
      ? rawThreshold
      : RUNNER_QUEUE_WAIT_THRESHOLD_MS;
  const queueWait = analyzeRunnerQueueWait(events, queueWaitThresholdMs);
  if (!queueWait.summary.sustained) return queueWait.summary;
  const q = queueWait.summary;
  const p50Sec = Math.round((q.p50Ms ?? 0) / 1000);
  const p95Sec = Math.round((q.p95Ms ?? 0) / 1000);
  const maxSec = Math.round((q.maxMs ?? 0) / 1000);
  const limitMin = Math.round(q.thresholdMs / MS_PER_MINUTE);
  const metricVal = q.p95Ms !== null && q.p95Ms > 0 ? q.p95Ms : (q.maxMs ?? 0);
  findings.push(
    Object.freeze({
      id: "kpi-runner-queue-wait",
      category: "runner-queue-wait" as const,
      severity: "medium" as const,
      repository: queueWait.repository,
      metric: "runnerQueueWait.p95Ms",
      threshold: q.thresholdMs,
      topOffenders: queueWait.topOffenders,
      summary: `Sustained runner queue wait: ${q.breachCount}/${q.sampleCount} run(s) >${limitMin}m (p50 ${p50Sec}s, p95 ${p95Sec}s, max ${maxSec}s)`,
      metricValue: metricVal,
    }),
  );
  return queueWait.summary;
}

export function analyzeBottlenecks(input: AnalyzeBottlenecksInput = {}): BottlenecksReport {
  const observedAt = input.observedAt ?? new Date().toISOString();
  const rawEvents = input.events ?? [];
  const events = input.preReconciled ? rawEvents : reconcileTelemetryEvents(rawEvents);
  const perfBudgetEvents = selectPerfBudgetEvents(events);
  const kpiRollup = computeKpiRollup(events, {
    generatedAt: observedAt,
    preReconciled: true,
    perfBudgetEvents,
    ...(typeof input.perfBudgetMs === "number" ? { perfBudgetMs: input.perfBudgetMs } : {}),
  });
  const snapshots = input.repoSnapshots ?? [];
  const fleet = input.fleet ?? computeFleetStatus(snapshots, { observedAt });
  const findings: BottleneckFinding[] = [];

  collectCoreKpiFindings(kpiRollup, events, perfBudgetEvents, findings, input.webBaseUrl);
  const runnerQueueWait = collectQueueWaitFinding(events, input.queueWaitThresholdMs, findings);
  const mainRedByRepo = [...(input.mainRedByRepo ?? [])].sort(
    (a, b) => b.durationMs - a.durationMs || a.repository.localeCompare(b.repository),
  );
  const mainRedDurationMs = readOptionalNonNegMs(input.mainRedDurationMs);
  const knownMainRedDurationMs = readOptionalNonNegMs(input.knownMainRedDurationMs);
  findings.push(
    ...buildMainRedAndDemotionFindings(
      mainRedDurationMs,
      mainRedByRepo,
      snapshots,
      knownMainRedDurationMs,
    ),
  );

  const draftPrKeys = new Set<string>();
  for (const snap of snapshots) {
    collectPrAgeFindingsForSnap(snap, observedAt, draftPrKeys, findings);
  }
  collectBlockedPrFindings(fleet, draftPrKeys, findings);
  findings.push(
    ...buildWasteBottlenecks(kpiRollup, events, input.webBaseUrl),
    ...buildDevExBottlenecks(kpiRollup),
  );
  const harnessProblems = summarizeHarnessProblems(events);
  const harnessFinding = buildHarnessProblemsBottleneck(harnessProblems);
  if (harnessFinding) findings.push(harnessFinding);
  const hasCurrentlyRedMain = mainRedByRepo.some((r) => Boolean(r.currentlyRed));
  findings.sort(
    (a, b) =>
      SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] ||
      computeImpactScore(b, hasCurrentlyRedMain) - computeImpactScore(a, hasCurrentlyRedMain) ||
      b.metricValue - a.metricValue ||
      a.id.localeCompare(b.id),
  );

  const incompleteRepos =
    input.mainRedIncompleteRepos && input.mainRedIncompleteRepos.length > 0
      ? Object.freeze([...input.mainRedIncompleteRepos])
      : undefined;

  return Object.freeze({
    schemaVersion: 1 as const,
    observedAt,
    kpiRollup,
    bottlenecks: Object.freeze(findings),
    mainRedDurationMs,
    mainRedByRepo: Object.freeze(mainRedByRepo),
    ...(incompleteRepos ? { mainRedIncompleteRepos: incompleteRepos, incompleteRepos } : {}),
    runnerQueueWait,
    ...(harnessProblems.totalProblems > 0 ? { harnessProblems } : {}),
    spendBreakdown: buildSpendBreakdownSummary(kpiRollup),
    wasteSummary: kpiRollup.wasteSummary,
  });
}

export function renderBottlenecksOutput(
  report: BottlenecksReport,
  options: RenderBottlenecksOptions = {},
): string {
  if (!options.pretty) {
    return formatSchemaJson(
      { kind: "bottlenecks", ...report },
      { ndjson: Boolean(options.ndjson) },
    );
  }
  const lines = [
    renderKpiRollupMarkdown(report.kpiRollup).trimEnd(),
    "",
    "### Active Bottlenecks",
    "",
    "| Severity | Category | Scope | Detail |",
    "| --- | --- | --- | --- |",
  ];
  for (const item of report.bottlenecks) {
    lines.push(
      `| \`${item.severity}\` | \`${item.category}\` | ${escapeTableCell(item.repository ?? "fleet")} | ${escapeTableCell(item.summary)} |`,
    );
  }
  if (report.bottlenecks.length === 0) {
    lines.push("| `none` | `clear` | fleet | No active bottlenecks detected |");
  }
  const perfFinding = report.bottlenecks.find(
    (b) => b.id === "kpi-perf-budget" && (b.topOffenders?.length ?? 0) > 0,
  );
  if (perfFinding?.topOffenders) {
    const thresholdSec = Math.round(
      (perfFinding.threshold ?? report.kpiRollup.perfBudget.budgetMs) / 1000,
    );
    lines.push(
      "",
      `#### Perf Budget Top Offenders (>${thresholdSec}s)`,
      "",
      "| Rank | Job | Repository | Duration | URL |",
      "| --- | --- | --- | --- | --- |",
    );
    perfFinding.topOffenders.forEach((offender, idx) => {
      lines.push(
        `| #${idx + 1} | \`${escapeTableCell(offender.job)}\` | ${escapeTableCell(offender.repository)} | ${Math.round(offender.durationMs / 1000)}s | ${escapeTableCell(offender.url ?? "n/a")} |`,
      );
    });
  }
  lines.push(...renderHarnessProblemsMarkdown(report.harnessProblems));
  return `${lines.join("\n")}\n`;
}

/**
 * Hub 4 (Delivery & Trends) and Hub 5 (Spend & Waste) pure SSR renderers.
 */

import {
  categoryLabel,
  formatGroupedInt,
  formatUsd,
  renderTimeTag,
  statusBadgeLabel,
} from "./copy-vocabulary.ts";
import type { DashboardViewModel as Model } from "./dashboard-model.ts";
import { renderDevExOuterLoopSection } from "./devex-renderer.ts";
import { repositorySpans } from "./evidence.ts";
import { formatDurationMs as duration, type MetricTone } from "./formatters.ts";
import { renderKpiCard } from "./html-renderer.ts";
import { renderProportionalBarSvg } from "./micro-viz.ts";
import { type Query, target } from "./query.ts";
import { type Listing, rawCell, renderListing } from "./records.ts";
import { escapeHtml as esc, renderDodScorecardSection } from "./section-renderers.ts";
import { renderSpendBadges, renderSpendSummaryBento } from "./spend-renderer.ts";
import { resolveLifecycleStageId, type StageMetricsSummary } from "./stage-taxonomy.ts";
import { renderSparklineSvg, renderStagePipelineBars } from "./svg-charts.ts";
import { renderBadge, renderSubTabs } from "./ui-primitives.ts";
import { inScope, issueCount, shortName } from "./work.ts";

function renderCostCell(
  costUsd: number,
  maxCostUsd: number,
  label: string,
  tone: MetricTone = "info",
): ReturnType<typeof rawCell> {
  const formatted = formatUsd(costUsd);
  const html = renderProportionalBarSvg({
    value: costUsd,
    max: maxCostUsd,
    tone: costUsd > 0 ? tone : "neutral",
    ariaLabel: `${label} spend share`,
    width: 72,
    height: 8,
    label: formatted,
  });
  return rawCell(html, formatted);
}

function renderStageDurationCard(stage: StageMetricsSummary): string {
  const p90 =
    stage.p90DurationMs === null
      ? stage.spanCount > 0
        ? "Unmeasured"
        : "No spans"
      : `p90 ${duration(stage.p90DurationMs)}`;
  const avg = stage.avgDurationMs === null ? "Avg n/a" : `Avg ${duration(stage.avgDurationMs)}`;
  const failBadge =
    stage.failureCount > 0
      ? renderBadge(`${stage.failureCount} failed`, "danger")
      : renderBadge(
          stage.spanCount > 0 ? "Healthy" : "Idle",
          stage.spanCount > 0 ? "ok" : "neutral",
        );
  const spark = renderSparklineSvg(stage.durationsMs, {
    width: 140,
    height: 24,
    tone: stage.tone,
    ariaLabel: `${stage.label} duration trend`,
    showMinMax: true,
    formatValue: duration,
  });
  const cancelPart =
    stage.cancelledCount > 0 ? ` / ${formatGroupedInt(stage.cancelledCount)} cancel` : "";
  return `<article class="stage-card" data-stage="${esc(stage.id)}">
    <div class="card-head"><span class="card-title"><strong>${esc(stage.label)}</strong></span>${failBadge}</div>
    <code>${esc(stage.workflowLane)}</code>
    <div><strong>${formatGroupedInt(stage.spanCount)}</strong> spans · ${esc(p90)}</div>
    <div class="muted">${esc(avg)} · ${formatGroupedInt(stage.successCount)} ok / ${formatGroupedInt(stage.skipCount)} skip${cancelPart}</div>
    <div class="muted">${esc(stage.fleetSignal)}</div>
    ${spark}
  </article>`;
}

function activity(vm: Model, q: Query): Listing {
  if (q.repo) {
    const config = vm.repoConventions.find((c) => c.repository === q.repo);
    const spans = repositorySpans(vm, q.repo);
    const ids = [
      ...new Set([
        ...(config?.enabledStages ?? []),
        ...(config?.disabledStages ?? []),
        ...spans.map((s) => s.stage),
      ]),
    ];
    return {
      title: "Stage activity",
      columns: ["Stage", "Configuration", { label: "Spans", align: "end" }, "Latest span"],
      filter: "Configuration",
      note: "Only spans attributed to this repository are counted.",
      empty: "No stages reported for this repository.",
      rows: ids.map((id) => {
        const targetStage = resolveLifecycleStageId(id, "");
        const matches = spans.filter(
          (s) =>
            s.stage === id ||
            (targetStage !== null && resolveLifecycleStageId(s.stage, s.lane) === targetStage),
        );
        const latestIso = matches
          .map((s) => s.recordedAt)
          .sort((a, b) => a.localeCompare(b))
          .at(-1);
        const status = config?.enabledStages.includes(id)
          ? "Enabled"
          : config?.disabledStages.includes(id)
            ? "Disabled"
            : "Unknown";
        const stageLabel = vm.stages.find((s) => s.id === targetStage)?.label ?? id;
        return {
          id,
          filter: status,
          cells: [
            stageLabel,
            rawCell(
              renderBadge(status, status === "Enabled" ? "ok" : "neutral"),
              statusBadgeLabel(status),
            ),
            matches.length,
            rawCell(renderTimeTag(latestIso, "Not recorded"), latestIso ?? "Not recorded"),
          ],
          fields: {
            Stage: stageLabel,
            "Stage ID": id,
            Mode: config?.executionMode ?? "Not recorded",
            Runner: config?.runnerDefault ?? "Not recorded",
            Reviewers: config?.configuredReviewers.join(", ") || "None",
          },
          links: `<a class="action-link" href="${target(q, "diagnostics", { tab: "traces", q: id })}">Search traces</a>`,
        };
      }),
    };
  }
  return {
    title: "Stage activity",
    columns: [
      "Stage",
      { label: "Spans", align: "end" },
      { label: "Succeeded", align: "end" },
      { label: "Failed", align: "end" },
      { label: "Skipped", align: "end" },
      { label: "P90", align: "end" },
    ],
    note: "P90 is the 90th percentile of reported durations.",
    rows: vm.stages.map((s) => ({
      id: s.id,
      cells: [
        s.label,
        s.spanCount,
        s.successCount,
        s.failureCount > 0
          ? rawCell(renderBadge(s.failureCount, "danger"), String(s.failureCount))
          : 0,
        s.skipCount,
        duration(s.p90DurationMs),
      ],
      fields: {
        Stage: s.id,
        Workflow: s.workflowLane,
        Signal: s.fleetSignal,
        Cancelled: s.cancelledCount,
        Average: duration(s.avgDurationMs),
        P90: duration(s.p90DurationMs),
      },
      links: `<a class="action-link" href="${target(q, "diagnostics", { tab: "traces", q: s.id })}">Search traces</a>`,
    })),
  };
}

function repoMetrics(vm: Model, q: Query): Listing {
  const repo = vm.snapshot.status.repositories.find((r) => r.repository === q.repo);
  if (!repo) {
    return {
      title: "Repository metrics",
      columns: ["Metric", { label: "Value", align: "end" }],
      rows: [],
      empty: "No metrics reported for this repository.",
    };
  }
  const values: readonly (readonly [string, string | number | ReturnType<typeof rawCell>])[] = [
    ["Open PRs", repo.prCount],
    ["Ready PRs", repo.readyCount],
    ["Waiting PRs", repo.waitingCount],
    ["Blocked PRs", repo.blockedCount],
    ["CI regressions", repo.ciRegressions.length],
    ["Ready issues", issueCount(repo)],
    ["PR limit", `${repo.maxConcurrent}${repo.defaultLimit ? " (default)" : ""}`],
    [
      "Claimed / available",
      `${repo.activeWipSlots} active / ${Math.max(0, repo.maxConcurrent - repo.activeWipSlots)} available`,
    ],
    ["Oldest PR", duration(repo.oldestPrAgeMs ?? null)],
    ["Observed", rawCell(renderTimeTag(repo.observedAt, "Not recorded"), repo.observedAt)],
  ];
  return {
    title: "Repository metrics",
    columns: ["Metric", { label: "Value", align: "end" }],
    rows: values.map(([id, value]) => ({
      id,
      cells: [id, value],
      fields: {
        Metric: id,
        Value: typeof value === "object" ? (value.searchText ?? "") : value,
        Observed: repo.observedAt,
      },
    })),
  };
}

function limits(vm: Model, q: Query): Listing {
  const waste = vm.wasteSummary;
  const entries = Object.entries(waste.maxTurnsByRepo ?? {})
    .filter(([k]) => inScope(q, k))
    .sort((a, b) => b[1].costUsd - a[1].costUsd);
  const maxCost = Math.max(0.01, ...entries.map(([, item]) => item.costUsd));
  return {
    title: "Turn limits",
    columns: [
      "Repository",
      { label: "Runs at limit", align: "end" },
      { label: "Cost (USD)", align: "end" },
    ],
    note: q.repo
      ? "Only runs attributed to this repository."
      : `${formatGroupedInt(waste.maxTurnsCount)} runs reached the turn limit · ${formatUsd(waste.maxTurnsCostUsd)} of ${formatUsd(waste.failedRunCostUsd)} in failed runs`,
    empty: "No turn-limit breakdown available for this scope.",
    rows: entries.map(([id, item]) => ({
      id,
      cells: [
        rawCell(`<span class="repo-cell">${esc(shortName(vm, id))}</span>`, shortName(vm, id)),
        formatGroupedInt(item.count),
        renderCostCell(item.costUsd, maxCost, shortName(vm, id), "warn"),
      ],
      fields: {
        Repository: id,
        Runs: formatGroupedInt(item.count),
        "Cost (USD)": formatUsd(item.costUsd),
      },
      links: `<a class="action-link" href="${target(q, "diagnostics", { tab: "traces", repo: id })}">View traces</a>`,
    })),
  };
}

function formatUsageSummaryNote(spend: Model["spendBreakdown"]): string {
  const metered = spend.meteredCostUsd ?? spend.totalCostUsd;
  const oauth = spend.subscriptionIncludedCostUsd ?? 0;
  if (metered === 0 && oauth > 0) {
    return `${formatUsd(spend.totalCostUsd)} API-equivalent usage (${formatUsd(metered)} metered · ${formatUsd(oauth)} OAuth subscription)`;
  }
  return `${formatUsd(spend.totalCostUsd)} in reported usage`;
}

function workflows(vm: Model, q: Query): Listing {
  const spend = vm.spendBreakdown;
  const sorted = [...spend.spendByLane].sort((a, b) => b.costUsd - a.costUsd || b.runs - a.runs);
  const maxCost = Math.max(0.01, ...sorted.map((l) => l.costUsd));
  return {
    title: "Spend by workflow",
    columns: [
      "Workflow",
      "Category",
      { label: "Runs", align: "end" },
      { label: "Failed", align: "end" },
      { label: "At limit", align: "end" },
      { label: "Cost (USD)", align: "end" },
    ],
    filter: "Category",
    group: "Activity",
    note: `${formatUsageSummaryNote(spend)}. Lane runs count per-lane executions (one workflow run can execute multiple lanes).`,
    rows: sorted.map((l) => ({
      id: l.lane,
      filter: categoryLabel(l.category),
      group: l.costUsd > 0 ? "With cost" : "No cost reported",
      cells: [
        l.lane,
        categoryLabel(l.category),
        formatGroupedInt(l.runs),
        l.failedRuns > 0 ? rawCell(renderBadge(l.failedRuns, "danger"), String(l.failedRuns)) : 0,
        l.maxTurnsCount > 0
          ? rawCell(renderBadge(l.maxTurnsCount, "warn"), String(l.maxTurnsCount))
          : 0,
        renderCostCell(l.costUsd, maxCost, l.lane),
      ],
      fields: {
        Workflow: l.lane,
        "Input tokens": formatGroupedInt(l.inputTokens),
        "Output tokens": formatGroupedInt(l.outputTokens),
        "Cache reads": formatGroupedInt(l.cacheReadTokens),
        "Cache writes": formatGroupedInt(l.cacheCreationTokens),
        "Cost (USD)": formatUsd(l.costUsd),
      },
      links: `<a class="action-link" href="${target(q, "diagnostics", { tab: "traces", q: l.lane })}">Search traces</a>`,
    })),
  };
}

function costBy(vm: Model, q: Query): Listing {
  const spend = vm.spendBreakdown;
  const isModel = q.tab === "models";
  const label = isModel ? "Model" : "Credential";
  const data = isModel ? spend.spendByModel : spend.spendByCredential;
  const sorted = Object.entries(data).sort((a, b) => b[1].costUsd - a[1].costUsd);
  const maxCost = Math.max(0.01, ...sorted.map(([, v]) => v.costUsd));
  return {
    title: isModel ? "Spend by model" : "Spend by credential",
    columns: [label, { label: "Runs", align: "end" }, { label: "Cost (USD)", align: "end" }],
    note: `${formatUsageSummaryNote(spend)} across all repositories.`,
    rows: sorted.map(([id, v]) => ({
      id,
      cells: [id, formatGroupedInt(v.runs), renderCostCell(v.costUsd, maxCost, id)],
      fields: {
        [label]: id,
        Runs: formatGroupedInt(v.runs),
        "Cost (USD)": formatUsd(v.costUsd),
        ...(isModel ? {} : { Handoffs: spend.spendByCredential[id]?.handoffs ?? "Not recorded" }),
      },
    })),
  };
}

export function renderDeliveryHub(vm: Model, q: Query): string {
  const activeTab =
    q.tab === "activity" || q.tab === "metrics" || q.tab === "devex" ? q.tab : "targets";
  const spendStrip = `<div class="card between" data-section="spend-waste"><div class="badge-strip">${renderSpendBadges(vm.spendBreakdown, vm.wasteSummary)}</div><a class="btn btn-ghost btn-sm" href="${target(q, "spend", { tab: "workflows" })}">Spend &amp; waste <span class="glyph-arrow" aria-hidden="true">→</span></a></div>`;

  let body: string;
  if (activeTab === "activity") {
    const stageCards = vm.stages.map(renderStageDurationCard).join("");
    body = `<div class="card stack-sm"><h2>Pipeline volume</h2>${renderStagePipelineBars(vm.stages)}</div><div class="stage-grid">${stageCards}</div>${renderListing(q, activity(vm, q))}${spendStrip}`;
  } else if (activeTab === "metrics") {
    body = q.repo
      ? `${renderListing(q, repoMetrics(vm, q))}${spendStrip}`
      : `<div class="kpi-grid">${vm.kpiCards.map(renderKpiCard).join("")}</div>${spendStrip}`;
  } else if (activeTab === "devex") {
    body = `${renderDevExOuterLoopSection(vm, q.repo)}${spendStrip}`;
  } else {
    body = `${renderDodScorecardSection(vm.dodScorecard)}${spendStrip}`;
  }

  const observed = renderTimeTag(vm.observedAt, "Not recorded");
  return `<div class="section-head"><div><h1>Delivery &amp; Trends</h1><p class="muted">Delivery exit criteria, 7-stage lifecycle activity, empirical DevEx latency, and KPI trends · Observed ${observed}</p></div>${renderSubTabs("delivery", activeTab, q)}</div>${body}`;
}

export function renderSpendHub(vm: Model, q: Query): string {
  const activeTab =
    q.tab === "limits" || q.tab === "models" || q.tab === "credentials" ? q.tab : "workflows";
  const listing =
    activeTab === "limits"
      ? limits(vm, q)
      : activeTab === "models" || activeTab === "credentials"
        ? costBy(vm, q)
        : workflows(vm, q);
  const fleetNote = q.repo
    ? `<span class="badge badge-neutral">Fleet-wide spend · scope preserved (${esc(shortName(vm, q.repo))})</span>`
    : "";
  const observed = renderTimeTag(vm.observedAt, "Not recorded");
  return `<div class="section-head"><div><h1>Spend &amp; Waste</h1><p class="muted">Quota, metered vs OAuth spend, and workflow attribution · Observed ${observed}</p><div class="badge-strip">${renderSpendBadges(vm.spendBreakdown, vm.wasteSummary)} ${fleetNote}</div></div>${renderSubTabs("spend", activeTab, q)}</div><div data-section="spend-waste" class="stack-md">${renderSpendSummaryBento(vm.spendBreakdown, vm.wasteSummary)}${renderListing(q, listing)}</div>`;
}

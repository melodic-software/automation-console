/**
 * Hub 4 (Delivery & Trends) and Hub 5 (Spend & Waste) pure SSR renderers.
 */

import { categoryLabel, formatGroupedInt, formatUsd } from "./copy-vocabulary.ts";
import type { DashboardViewModel as Model } from "./dashboard-model.ts";
import { repositorySpans } from "./evidence.ts";
import { formatDurationMs as duration } from "./formatters.ts";
import { renderKpiCard } from "./html-renderer.ts";
import { type Query, target } from "./query.ts";
import { badge, type Listing, renderListing } from "./records.ts";
import { escapeHtml as esc, renderDodScorecardSection } from "./section-renderers.ts";
import { renderSpendBadges, renderSpendSummaryBento } from "./spend-renderer.ts";
import { resolveLifecycleStageId } from "./stage-taxonomy.ts";
import { renderStagePipelineBars } from "./svg-charts.ts";
import { inScope, issueCount, shortName } from "./work.ts";

function targets(vm: Model): Listing {
  const score = vm.dodScorecard;
  return {
    title: "Delivery targets",
    columns: ["Measure", "Result", "Current", "Target"],
    filter: "Result",
    note: `${score.passedCount} passed · ${score.failedCount} failed · ${score.pendingCount} pending · ${score.totalCount} targets`,
    rows: score.items.map((t) => ({
      id: t.id,
      cells: [t.label, badge(t.status, t.tone), t.currentValue, t.target],
      filter: t.status,
      fields: {
        Measure: t.label,
        Current: t.currentValue,
        Target: t.target,
        Evidence: t.detail,
      },
    })),
  };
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
        const latest =
          matches
            .map((s) => s.recordedAt)
            .sort((a, b) => a.localeCompare(b))
            .at(-1) ?? "Unknown";
        const status = config?.enabledStages.includes(id)
          ? "Enabled"
          : config?.disabledStages.includes(id)
            ? "Disabled"
            : "Unknown";
        return {
          id,
          filter: status,
          cells: [id, status, matches.length, latest],
          fields: {
            Stage: id,
            Mode: config?.executionMode ?? "Unknown",
            Runner: config?.runnerDefault ?? "Unknown",
            Reviewers: config?.configuredReviewers.join(", ") || "None",
          },
          links: `<a href="${target(q, "diagnostics", { tab: "traces", q: id })}">Search traces</a>`,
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
        s.failureCount > 0 ? badge(s.failureCount, "danger") : 0,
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
      links: `<a href="${target(q, "diagnostics", { tab: "traces", q: s.id })}">Search traces</a>`,
    })),
  };
}

function metrics(vm: Model, q: Query): Listing {
  const repo = vm.snapshot.status.repositories.find((r) => r.repository === q.repo);
  if (repo) {
    const values: Record<string, string | number> = {
      "Open PRs": repo.prCount,
      "Ready PRs": repo.readyCount,
      "Waiting PRs": repo.waitingCount,
      "Blocked PRs": repo.blockedCount,
      "CI regressions": repo.ciRegressions.length,
      "Ready issues": issueCount(repo),
      "PR limit": `${repo.maxConcurrent}${repo.defaultLimit ? " (default)" : ""}`,
      "Claimed / available": `${repo.activeWipSlots} active / ${Math.max(0, repo.maxConcurrent - repo.activeWipSlots)} available`,
      "Oldest PR": duration(repo.oldestPrAgeMs ?? null),
    };
    return {
      title: "Repository metrics",
      columns: ["Metric", { label: "Value", align: "end" }],
      rows: Object.entries(values).map(([id, value]) => ({
        id,
        cells: [id, value],
        fields: { Metric: id, Value: value, Observed: repo.observedAt },
      })),
    };
  }
  return {
    title: "KPI metrics",
    columns: ["Metric", { label: "Current", align: "end" }, "Details"],
    rows: vm.kpiCards.map((k) => ({
      id: k.id,
      cells: [k.label, k.primaryValue, k.detail],
      fields: {
        Measure: k.id,
        Current: k.primaryValue,
        Details: k.detail,
        Observed: vm.observedAt,
      },
    })),
  };
}

function limits(vm: Model, q: Query): Listing {
  const waste = vm.wasteSummary;
  const entries = Object.entries(waste.maxTurnsByRepo ?? {})
    .filter(([k]) => inScope(q, k))
    .sort((a, b) => b[1].costUsd - a[1].costUsd);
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
      cells: [shortName(vm, id), formatGroupedInt(item.count), formatUsd(item.costUsd)],
      fields: {
        Repository: id,
        Runs: formatGroupedInt(item.count),
        "Cost (USD)": formatUsd(item.costUsd),
      },
      links: `<a href="${target(q, "diagnostics", { tab: "traces", repo: id })}">View traces</a>`,
    })),
  };
}

function workflows(vm: Model, q: Query): Listing {
  const spend = vm.spendBreakdown;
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
    note: `${formatUsd(spend.totalCostUsd)} in reported usage. Select a workflow for grouped token counts.`,
    rows: [...spend.spendByLane]
      .sort((a, b) => b.costUsd - a.costUsd || b.runs - a.runs)
      .map((l) => ({
        id: l.lane,
        filter: categoryLabel(l.category),
        group: l.costUsd > 0 ? "With cost" : "No cost reported",
        cells: [
          l.lane,
          categoryLabel(l.category),
          formatGroupedInt(l.runs),
          l.failedRuns > 0 ? badge(l.failedRuns, "danger") : 0,
          l.maxTurnsCount > 0 ? badge(l.maxTurnsCount, "warn") : 0,
          formatUsd(l.costUsd),
        ],
        fields: {
          Workflow: l.lane,
          "Input tokens": formatGroupedInt(l.inputTokens),
          "Output tokens": formatGroupedInt(l.outputTokens),
          "Cache reads": formatGroupedInt(l.cacheReadTokens),
          "Cache writes": formatGroupedInt(l.cacheCreationTokens),
          "Cost (USD)": formatUsd(l.costUsd),
        },
        links: `<a href="${target(q, "diagnostics", { tab: "traces", q: l.lane })}">Search traces</a>`,
      })),
  };
}

function costBy(vm: Model, q: Query): Listing {
  const spend = vm.spendBreakdown;
  const isModel = q.tab === "models";
  const label = isModel ? "Model" : "Credential";
  const data = isModel ? spend.spendByModel : spend.spendByCredential;
  return {
    title: isModel ? "Spend by model" : "Spend by credential",
    columns: [label, { label: "Runs", align: "end" }, { label: "Cost (USD)", align: "end" }],
    note: `${formatUsd(spend.totalCostUsd)} in reported usage across all repositories.`,
    rows: Object.entries(data)
      .sort((a, b) => b[1].costUsd - a[1].costUsd)
      .map(([id, v]) => ({
        id,
        cells: [id, formatGroupedInt(v.runs), formatUsd(v.costUsd)],
        fields: {
          [label]: id,
          Runs: formatGroupedInt(v.runs),
          "Cost (USD)": formatUsd(v.costUsd),
          ...(isModel ? {} : { Handoffs: spend.spendByCredential[id]?.handoffs ?? "Unknown" }),
        },
      })),
  };
}

function renderSubTabs(
  q: Query,
  hub: "delivery" | "spend",
  tabs: readonly { readonly id: string; readonly label: string }[],
): string {
  return `<div class="tabs" role="tablist" aria-label="Section tabs">${tabs
    .map(
      (t) =>
        `<a class="tab-btn" role="tab" href="${target(q, hub, { tab: t.id })}" aria-selected="${q.tab === t.id}">${esc(t.label)}</a>`,
    )
    .join("")}</div>`;
}

export function renderDeliveryHub(vm: Model, q: Query): string {
  const tabs = [
    { id: "targets", label: "Exit targets" },
    { id: "activity", label: "Stage activity" },
    { id: "metrics", label: "KPI scorecard" },
  ];
  const spendStrip = `<div class="card between" data-section="spend-waste"><div class="badge-strip">${renderSpendBadges(vm.spendBreakdown, vm.wasteSummary)}</div><a href="${target(q, "spend", { tab: "workflows" })}">Spend &amp; waste <span aria-hidden="true">→</span></a></div>`;
  const dodSection = renderDodScorecardSection(vm.dodScorecard);

  let body: string;
  if (q.tab === "activity") {
    body = `${dodSection}<div class="card stack-sm"><h2>Pipeline volume</h2>${renderStagePipelineBars(vm.stages)}</div>${renderListing(q, activity(vm, q))}${spendStrip}`;
  } else if (q.tab === "metrics") {
    body = `${dodSection}<div class="cards-grid">${vm.kpiCards.map(renderKpiCard).join("")}</div>${renderListing(q, metrics(vm, q))}${spendStrip}`;
  } else {
    body = `${dodSection}${renderListing(q, targets(vm))}${spendStrip}`;
  }

  return `<div class="between"><div><h1>Delivery &amp; Trends</h1><p class="muted">Delivery exit criteria, 7-stage lifecycle activity, and KPI trends</p></div>${renderSubTabs(q, "delivery", tabs)}</div>${body}`;
}

export function renderSpendHub(vm: Model, q: Query): string {
  const tabs = [
    { id: "workflows", label: "By workflow" },
    { id: "limits", label: "Turn limits" },
    { id: "models", label: "By model" },
    { id: "credentials", label: "By credential" },
  ];
  const listing =
    q.tab === "limits"
      ? limits(vm, q)
      : q.tab === "models" || q.tab === "credentials"
        ? costBy(vm, q)
        : workflows(vm, q);
  const fleetNote = q.repo
    ? `<span class="badge badge-neutral">Fleet-wide spend · scope preserved (${esc(shortName(vm, q.repo))})</span>`
    : "";
  return `<div class="between"><div><h1>Spend &amp; Waste</h1><div class="badge-strip">${renderSpendBadges(vm.spendBreakdown, vm.wasteSummary)} ${fleetNote}</div></div>${renderSubTabs(q, "spend", tabs)}</div><div data-section="spend-waste" class="stack-md">${renderSpendSummaryBento(vm.spendBreakdown, vm.wasteSummary)}${renderListing(q, listing)}</div>`;
}

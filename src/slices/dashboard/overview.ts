/**
 * Hub 1 (Overview): customizable widget bento with inline SVG micro-viz,
 * compact alerts list, flat-surface Delivery Targets strip, Spend summary,
 * 7-stage pipeline, and Active Repositories.
 */

import {
  categoryLabel,
  formatCompactUsd,
  formatUsd,
  pluralize,
  statusBadgeLabel,
} from "./copy-vocabulary.ts";
import type { DashboardViewModel as Model } from "./dashboard-model.ts";
import { formatDurationMs } from "./formatters.ts";
import { renderCapacityMeterSvg, renderDistributionBarSvg } from "./micro-viz.ts";
import { type Query, target } from "./query.ts";
import { table } from "./records.ts";
import type { WidgetDefinition } from "./registry-types.ts";
import { escapeHtml as esc, renderDodCard } from "./section-renderers.ts";
import { renderSparklineSvg, renderStagePipelineBars } from "./svg-charts.ts";
import { renderBadge } from "./ui-primitives.ts";
import { alertsFor, alertTitle, inScope, pulls, repositories, shortName } from "./work.ts";

interface MetricCard {
  readonly label: string;
  readonly value: number | string;
  readonly vizHtml: string;
  readonly detail: string;
  readonly hub: "pulls" | "repositories";
  readonly tab?: string;
  readonly filter?: string;
  readonly tone?: string;
}

type RepoMetricKey =
  | "prCount"
  | "readyCount"
  | "waitingCount"
  | "blockedCount"
  | "openReadyIssues"
  | "activeWipSlots"
  | "maxConcurrent";

function sumRepoMetric(
  rows: readonly Model["snapshot"]["status"]["repositories"][number][],
  key: RepoMetricKey,
): number {
  return rows.reduce((n, r) => n + r[key], 0);
}

function hasIncompleteCoverage(
  vm: Model,
  q: Query,
  rows: readonly Model["snapshot"]["status"]["repositories"][number][],
): boolean {
  if (rows.some((r) => r.stale || r.gaps?.some((g) => g.source === "Issues"))) return true;
  return Boolean(
    vm.snapshot.collector?.errors.some(
      (e) => !q.repo || e.repository === q.repo || e.repository === "*",
    ),
  );
}

function buildBlockedDetail(
  q: Query,
  rows: readonly Model["snapshot"]["status"]["repositories"][number][],
  blocked: number,
): string {
  if (q.repo) return blocked > 0 ? "Requires action" : "None blocked";
  const count = rows.filter((r) => r.blockedCount > 0).length;
  return `Across ${pluralize(count, "repository", "repositories")}`;
}

function buildReadyDetail(
  q: Query,
  rows: readonly Model["snapshot"]["status"]["repositories"][number][],
  incomplete: boolean,
): string {
  if (incomplete) return "Incomplete issue coverage";
  if (q.repo) return "Open and ready";
  const count = rows.filter((r) => r.openReadyIssues > 0).length;
  return pluralize(count, "repository", "repositories");
}

function buildMetricCards(
  vm: Model,
  q: Query,
  rows: readonly Model["snapshot"]["status"]["repositories"][number][],
): readonly MetricCard[] {
  const over = rows.filter((r) => r.activeWipSlots > r.maxConcurrent).length;
  const readyPrs = sumRepoMetric(rows, "readyCount");
  const waitingPrs = sumRepoMetric(rows, "waitingCount");
  const blocked = sumRepoMetric(rows, "blockedCount");
  const activeWip = sumRepoMetric(rows, "activeWipSlots");
  const maxWip = sumRepoMetric(rows, "maxConcurrent");
  const incomplete = hasIncompleteCoverage(vm, q, rows);
  const ready = sumRepoMetric(rows, "openReadyIssues");
  const defaults = rows.filter((r) => r.defaultLimit).length;
  const readyValue = incomplete ? (ready > 0 ? `≥${ready}` : "Unknown") : ready;
  const limitDetail =
    defaults > 0
      ? `Includes drafts · ${pluralize(defaults, "default limit")}`
      : "Open PRs include drafts";

  const scopedAlerts = alertsFor(vm, q);
  const highAlerts = scopedAlerts.filter((a) => a.severity === "high").length;
  const medAlerts = scopedAlerts.filter((a) => a.severity === "medium").length;
  const lowAlerts = scopedAlerts.length - highAlerts - medAlerts;
  const leadSeries = vm.snapshot.history
    .map((h) => h.e2eLeadTime.p90Ms ?? h.e2eLeadTime.p50Ms)
    .filter((v): v is number => typeof v === "number");

  const prBar = renderDistributionBarSvg({
    segments: [
      { label: "Ready", value: readyPrs, tone: "ok" },
      { label: "Waiting", value: waitingPrs, tone: "warn" },
      { label: "Blocked", value: blocked, tone: "danger" },
    ],
    ariaLabel: "Open PR status",
    width: 160,
    height: 8,
  });
  const alertBar = renderDistributionBarSvg({
    segments: [
      { label: "High", value: highAlerts, tone: "danger" },
      { label: "Medium", value: medAlerts, tone: "warn" },
      { label: "Low", value: lowAlerts, tone: "info" },
    ],
    ariaLabel: "Alert severity",
    width: 160,
    height: 8,
  });
  const leadSpark = renderSparklineSvg(leadSeries, {
    width: 160,
    height: 22,
    tone: "info",
    ariaLabel: "Lead-time trend",
    formatValue: formatDurationMs,
  });
  const wipGauge = renderCapacityMeterSvg({
    used: activeWip,
    limit: maxWip,
    warnRatio: 0.75,
    ariaLabel: "PR WIP capacity",
    width: 160,
    height: 10,
  });

  return [
    {
      label: "Open PRs",
      value: sumRepoMetric(rows, "prCount"),
      vizHtml: prBar,
      detail: `${readyPrs} ready · ${waitingPrs} waiting`,
      hub: "pulls",
      tab: "pulls",
    },
    {
      label: "Blocked PRs",
      value: blocked,
      vizHtml: alertBar,
      detail: buildBlockedDetail(q, rows, blocked),
      hub: "pulls",
      tab: "pulls",
      filter: blocked > 0 ? "Blocked" : "",
      tone: blocked > 0 ? "danger" : "ok",
    },
    {
      label: "Ready issues",
      value: readyValue,
      vizHtml: leadSpark,
      detail: buildReadyDetail(q, rows, incomplete),
      hub: "repositories",
      tab: "repositories",
      filter: !q.repo && ready > 0 ? "Ready issues" : "",
    },
    {
      label: "PRs / limit",
      value: `${activeWip} / ${maxWip}`,
      vizHtml: wipGauge,
      detail: limitDetail,
      hub: "repositories",
      tab: "repositories",
      filter: over > 0 && !q.repo ? "Over limit" : "",
      tone: over > 0 ? "warn" : "",
    },
  ];
}

export function renderKpiBentoWidget(vm: Model, q: Query): string {
  const rows = vm.snapshot.status.repositories.filter((r) => inScope(q, r.repository));
  const cards = buildMetricCards(vm, q, rows)
    .map((card) => {
      const href = target(q, card.hub, { tab: card.tab ?? "", filter: card.filter ?? "" });
      return `<a class="kpi-tile" href="${href}"><span class="kpi-tile-top"><span>${esc(card.label)}</span><span class="glyph-arrow" aria-hidden="true">↗</span></span><strong class="kpi-tile-val ${card.tone ?? ""}">${esc(card.value)}</strong>${card.vizHtml}<small>${esc(card.detail)}</small></a>`;
    })
    .join("");
  return `<div class="bento-grid">${cards}</div>`;
}

export function renderAlertsWidget(vm: Model, q: Query): string {
  const all = alertsFor(vm, q);
  const list = all.filter((a) => q.repo || a.severity === "high").slice(0, 4);
  const items = list
    .map((a) => {
      const tone = a.severity === "high" ? "danger" : a.severity === "medium" ? "warn" : "info";
      const scope =
        a.repository && a.repository !== "fleet" ? shortName(vm, a.repository) : "Fleet";
      const href = target(q, "pulls", { tab: "alerts", open: a.id });
      return `<a class="alert-row" href="${href}"><span class="alert-row-main">${renderBadge(statusBadgeLabel(a.severity), tone)}<span class="alert-row-copy"><strong class="alert-row-title">${esc(alertTitle(a))}</strong><small>${esc(scope)} · ${esc(categoryLabel(a.category))}</small></span></span><span class="alert-row-chevron glyph-chevron" aria-hidden="true">›</span></a>`;
    })
    .join("");
  const heading = q.repo ? "Repository alerts" : "High priority alerts";
  const body = items
    ? `<div class="alert-list">${items}</div>`
    : `<p class="note">${q.repo ? "No directly attributed alerts." : "No high priority alerts reported."}</p>`;
  return `<div class="stack-sm"><div class="between"><h2>${heading}</h2><a href="${target(q, "pulls", { tab: "alerts" })}">All alerts (${all.length}) <span class="glyph-arrow" aria-hidden="true">→</span></a></div>${body}</div>`;
}

export function renderDodStripWidget(vm: Model, q: Query): string {
  const score = vm.dodScorecard;
  const pills = [
    renderBadge(
      `Pass: ${score.passedCount}/${score.totalCount}`,
      score.passedCount > 0 ? "ok" : "neutral",
    ),
    renderBadge(`Fail: ${score.failedCount}`, score.failedCount > 0 ? "danger" : "neutral"),
    renderBadge(`Pending: ${score.pendingCount}`, "neutral"),
  ].join(" ");
  const items = score.items
    .map((item) => renderDodCard(item, target(q, "delivery", { tab: "targets", open: item.id })))
    .join("");
  return `<div class="stack-sm" data-section="dod-scorecard"><div class="between"><div class="flex-row"><h2>Delivery targets</h2><div class="badge-strip">${pills}</div></div><a href="${target(q, "delivery", { tab: "targets" })}">Full scorecard <span class="glyph-arrow" aria-hidden="true">→</span></a></div><div class="cards-grid-6">${items}</div></div>`;
}

export function renderSpendSummaryWidget(vm: Model, q: Query): string {
  const spend = vm.spendBreakdown;
  const waste = vm.wasteSummary;
  const metered = spend.meteredCostUsd ?? spend.totalCostUsd;
  const oauth = spend.subscriptionIncludedCostUsd ?? 0;
  const cat = spend.spendByCategory;
  const spendBar = renderDistributionBarSvg({
    segments: [
      {
        label: "Automation",
        value: cat.automation.costUsd,
        tone: "ok",
        displayValue: formatCompactUsd(cat.automation.costUsd),
      },
      {
        label: "Evals",
        value: cat.evals.costUsd,
        tone: "info",
        displayValue: formatCompactUsd(cat.evals.costUsd),
      },
      {
        label: "Maintenance",
        value: cat.maintenance.costUsd,
        tone: "warn",
        displayValue: formatCompactUsd(cat.maintenance.costUsd),
      },
    ],
    ariaLabel: "Spend by category",
    showLegend: true,
    width: 240,
    height: 10,
  });
  return `<div class="card stack-sm" data-section="spend-waste"><div class="between"><div class="stack-sm"><h2>Spend &amp; waste</h2><div class="badge-strip"><span class="badge badge-neutral" title="${esc(formatUsd(spend.totalCostUsd))}">Total: ${esc(formatCompactUsd(spend.totalCostUsd))}</span><span class="badge badge-neutral" title="${esc(formatUsd(metered))}">Metered: ${esc(formatCompactUsd(metered))}</span><span class="badge badge-ok" title="${esc(formatUsd(oauth))}">OAuth Subscription: ${esc(formatCompactUsd(oauth))}</span><span class="badge badge-${waste.maxTurnsCount > 0 ? "warn" : "ok"}" title="${esc(formatUsd(waste.maxTurnsCostUsd))}">Turn limits: ${waste.maxTurnsCount} (${esc(formatCompactUsd(waste.maxTurnsCostUsd))})</span></div></div><a href="${target(q, "spend", { tab: "workflows" })}">Inspect spend <span class="glyph-arrow" aria-hidden="true">→</span></a></div>${spendBar}</div>`;
}

export function renderPipelineWidget(vm: Model, q: Query): string {
  return `<div class="card stack-sm"><div class="between"><h2>Automation pipeline</h2><a href="${target(q, "delivery", { tab: "activity" })}">Stage activity <span class="glyph-arrow" aria-hidden="true">→</span></a></div>${renderStagePipelineBars(vm.stages)}</div>`;
}

export function renderActiveReposWidget(vm: Model, q: Query): string {
  const listing = q.repo ? pulls(vm, q) : repositories(vm, q);
  const active = listing.rows.filter(
    (r) =>
      Boolean(q.repo) ||
      (Array.isArray(r.filter) &&
        (r.filter.includes("Open PRs") ||
          r.filter.includes("Ready issues") ||
          r.filter.includes("Blocked"))),
  );
  const emptyText = q.repo
    ? "No open pull requests."
    : "No open pull requests, ready issues, or blocked items.";
  const body = active.length > 0 ? table(q, listing, active) : `<p class="note">${emptyText}</p>`;
  const heading = q.repo ? "Pull requests" : "Active repositories";
  const allHref = target(q, q.repo ? "pulls" : "repositories");
  const allLabel = q.repo ? "All pull requests" : "All repositories";
  return `<div class="stack-sm"><div class="between"><h2>${heading}</h2><a href="${allHref}">${allLabel} (${listing.rows.length}) <span class="glyph-arrow" aria-hidden="true">→</span></a></div>${body}</div>`;
}

function renderColdStartOrEmpty(vm: Model, q: Query): string {
  const initializing =
    vm.snapshot.collector !== null &&
    vm.snapshot.collector.discoveryMode !== "offline" &&
    (vm.snapshot.collector.cycleCount ?? 0) === 0;
  if (initializing) {
    return `<h1>Repository health</h1><div class="card stack-sm"><h2>Starting first collection cycle</h2><p class="prose">Discovering monitored repositories and pull request status. This page advances automatically once cycle #1 completes.</p><div class="flex-row"><a class="btn btn-secondary btn-sm" href="${target(q, "diagnostics", { tab: "collection" })}">Inspect collection</a></div></div>`;
  }
  return `<h1>Repository health</h1><div class="card stack-sm"><h2>No repository data yet</h2><p class="prose">Start the console with <code>--demo</code> for local fixture data, or configure <code>--org</code> / <code>--repos</code> and <code>GH_TOKEN</code> for live polling.</p><div class="flex-row"><a class="btn btn-secondary btn-sm" href="${target(q, "diagnostics", { tab: "collection" })}">Check collection status</a></div></div>`;
}

export function renderOverviewHub(
  vm: Model,
  q: Query,
  widgets: readonly WidgetDefinition<Model>[],
): string {
  if (vm.snapshot.status.repositories.length === 0) {
    return `${renderColdStartOrEmpty(vm, q)}${renderDodStripWidget(vm, q)}${renderSpendSummaryWidget(vm, q)}`;
  }
  const rows = vm.snapshot.status.repositories.filter((r) => inScope(q, r.repository));
  const title = q.repo ? shortName(vm, q.repo) : "Repository health";
  const subtitle = q.repo
    ? q.repo
    : `${rows.filter((r) => r.prCount > 0).length} of ${rows.length} repositories have open pull requests`;

  const ordered = [...widgets].sort((a, b) => a.defaultOrder - b.defaultOrder);
  const body = ordered
    .map(
      (w) =>
        `<section data-widget-id="${esc(w.id)}"${w.defaultVisible ? "" : " hidden"}>${w.render(vm, q)}</section>`,
    )
    .join("");

  return `<div class="between intro"><div><h1>${esc(title)}</h1><p>${esc(subtitle)}</p></div><div class="flex-row"><a class="btn btn-secondary btn-sm" href="${target(q, "repositories", { tab: "configuration" })}">Configuration <span class="glyph-arrow" aria-hidden="true">→</span></a><a class="btn btn-primary btn-sm" href="${target(q, "live")}">Live &amp; HIL <span class="glyph-arrow" aria-hidden="true">→</span></a></div></div><div class="stack-md" data-overview-widgets>${body}</div>`;
}

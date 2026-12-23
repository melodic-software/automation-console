import type { KpiCategorySpend, KpiWasteSummary } from "../../shared/kpi-types.ts";
import type { SpendBreakdownSummary } from "../../shared/types.ts";
import {
  categoryLabel,
  formatCompactUsd,
  formatUsd,
  pluralize,
  spendCategoryTone,
  toneLabel,
} from "./copy-vocabulary.ts";
import {
  renderEnterpriseActionsBadge,
  renderEnterpriseActionsSpendCard,
} from "./enterprise-spend-card.ts";
import {
  formatCompactCount,
  formatDurationMs,
  formatPercent,
  type MetricTone,
} from "./formatters.ts";
import {
  type DistributionBarOptions,
  renderDistributionBarSvg,
  renderProportionalBarSvg,
} from "./micro-viz.ts";
import { escapeHtml } from "./section-renderers.ts";
import { renderBadge } from "./ui-primitives.ts";

const SPEND_CATEGORIES = ["automation", "evals", "maintenance"] as const;
const MIN_BAR_MAX_USD = 0.01;

function rankByCost<T extends { readonly costUsd: number }>(
  record: Readonly<Record<string, T>>,
): { readonly entries: readonly [string, T][]; readonly maxCost: number } {
  const entries = Object.entries(record).sort(
    (a, b) => b[1].costUsd - a[1].costUsd || a[0].localeCompare(b[0]),
  );
  return { entries, maxCost: Math.max(MIN_BAR_MAX_USD, ...entries.map(([, s]) => s.costUsd)) };
}

function formatUsdSpan(usd: number): string {
  return `<span title="${escapeHtml(formatUsd(usd))}">${escapeHtml(formatCompactUsd(usd))}</span>`;
}

function renderCategoryCard(
  id: string,
  label: string,
  spend: KpiCategorySpend,
  totalCostUsd: number,
): string {
  const share = totalCostUsd > 0 ? formatPercent(spend.costUsd / totalCostUsd) : "0.0%";
  const tone: MetricTone = spend.runs > 0 || spend.costUsd > 0 ? "ok" : "neutral";
  const cacheTotal = spend.cacheReadTokens + spend.cacheCreationTokens;
  const cacheHitSuffix =
    cacheTotal > 0 ? ` (${formatPercent(spend.cacheReadTokens / cacheTotal)} hit)` : "";
  return `<article class="check-card" data-spend-category="${escapeHtml(id)}">
    <div class="card-head">
      <span class="card-title">${escapeHtml(label)}</span>
      ${renderBadge(share, tone)}
    </div>
    <div class="check-value">${formatUsdSpan(spend.costUsd)} (${escapeHtml(pluralize(spend.runs, "run"))})</div>
    <div class="muted">In ${escapeHtml(formatCompactCount(spend.inputTokens))} / Out ${escapeHtml(formatCompactCount(spend.outputTokens))}</div>
    <div class="muted">Cache read ${escapeHtml(formatCompactCount(spend.cacheReadTokens))} / Cache write ${escapeHtml(formatCompactCount(spend.cacheCreationTokens))}${escapeHtml(cacheHitSuffix)}</div>
  </article>`;
}

function buildMaxTurnsRepoDetail(waste: KpiWasteSummary): string {
  const repos = Object.entries(waste.maxTurnsByRepo ?? {}).sort(
    (a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]),
  );
  if (repos.length === 0) return "Runs stopped by the turn-limit ceiling";
  const top = repos
    .slice(0, 3)
    .map(([repo, stats]) => `${repo} (${stats.count}, ${formatUsd(stats.costUsd)})`)
    .join(", ");
  return `Repos: ${top}${repos.length > 3 ? `, +${repos.length - 3} more` : ""}`;
}

function buildFailedSpendDetail(waste: KpiWasteSummary): string {
  if (waste.failedRunCostUsd <= 0 || waste.maxTurnsCostUsd <= 0) {
    return "Direct spend across failed or timed-out runs";
  }
  const nonMaxTurnsFailedUsd = Math.max(0, waste.failedRunCostUsd - waste.maxTurnsCostUsd);
  if (nonMaxTurnsFailedUsd < 0.005) {
    return `All ${formatUsd(waste.failedRunCostUsd)} from turn-limit failures (other failures had $0.00 AI spend)`;
  }
  return `${formatUsd(waste.maxTurnsCostUsd)} turn-limit + ${formatUsd(nonMaxTurnsFailedUsd)} other failed runs`;
}

function wasteTones(waste: KpiWasteSummary): {
  readonly maxTurnsTone: MetricTone;
  readonly handoffTone: MetricTone;
  readonly failedSpendTone: MetricTone;
} {
  return {
    maxTurnsTone: waste.maxTurnsCount >= 3 ? "danger" : waste.maxTurnsCount > 0 ? "warn" : "ok",
    handoffTone:
      waste.fallbackHandoffCount >= 3 ? "danger" : waste.fallbackHandoffCount > 0 ? "warn" : "ok",
    failedSpendTone: waste.failedRunCostUsd > 0 ? "warn" : "ok",
  };
}

export function spendCategorySegments(
  spend: SpendBreakdownSummary["spendByCategory"],
): DistributionBarOptions["segments"] {
  return SPEND_CATEGORIES.map((id) => {
    const { costUsd } = spend[id];
    return {
      label: categoryLabel(id),
      value: costUsd,
      tone: spendCategoryTone(id),
      displayValue: formatCompactUsd(costUsd),
    };
  });
}

function renderSpendSplitVisuals(spend: SpendBreakdownSummary): string {
  const meteredUsd = spend.meteredCostUsd ?? spend.totalCostUsd;
  const subUsd = spend.subscriptionIncludedCostUsd ?? 0;
  const categoryBar = renderDistributionBarSvg({
    ariaLabel: "Spend split by category",
    showLegend: true,
    width: 240,
    height: 10,
    segments: spendCategorySegments(spend.spendByCategory),
  });
  const billingBar = renderDistributionBarSvg({
    ariaLabel: "Spend split by billing mode",
    showLegend: true,
    showZeroLegend: true,
    width: 240,
    height: 10,
    segments: [
      {
        label: "Metered",
        value: meteredUsd,
        tone: "warn",
        displayValue: formatCompactUsd(meteredUsd),
      },
      {
        label: "OAuth Subscription",
        value: subUsd,
        tone: "ok",
        displayValue: formatCompactUsd(subUsd),
      },
    ],
  });
  return `<div class="spend-split-grid">
    <div class="card stack-sm">
      <div class="card-head">
        <span class="card-title"><strong>Spend split by category</strong></span>
        <span class="muted">${formatUsdSpan(spend.totalCostUsd)}</span>
      </div>
      ${categoryBar}
    </div>
    <div class="card stack-sm">
      <div class="card-head">
        <span class="card-title"><strong>Metered vs OAuth Subscription</strong></span>
        <span class="muted">${formatUsdSpan(meteredUsd)} metered · ${formatUsdSpan(subUsd)} OAuth${meteredUsd === 0 && subUsd > 0 ? " (API-equiv)" : ""}</span>
      </div>
      ${billingBar}
    </div>
  </div>`;
}

function renderWasteCards(waste: KpiWasteSummary): string {
  const { maxTurnsTone, handoffTone, failedSpendTone } = wasteTones(waste);
  const reasonEntries = Object.entries(waste.handoffReasons).sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
  );
  const totalReasonHits = reasonEntries.reduce((sum, [, count]) => sum + count, 0);
  const reasonPrimary = reasonEntries.length > 0 ? pluralize(totalReasonHits, "handoff") : "None";
  const reasonsHtml =
    reasonEntries.length > 0
      ? reasonEntries
          .slice(0, 5)
          .map(([reason, count]) => renderBadge(`${reason}: ${count}`, "warn"))
          .join(" ")
      : '<span class="muted">No handoff causes recorded</span>';

  return [
    `<article class="check-card" data-waste-metric="max-turns">
      <div class="card-head"><span class="card-title">Turn-Limit Hits</span>${renderBadge(waste.maxTurnsCount, maxTurnsTone)}</div>
      <div class="check-value">${formatUsdSpan(waste.maxTurnsCostUsd)} capped</div>
      <div class="muted">${escapeHtml(buildMaxTurnsRepoDetail(waste))}</div>
    </article>`,
    `<article class="check-card" data-waste-metric="fallback-handoffs">
      <div class="card-head"><span class="card-title">Fallback Handoffs</span>${renderBadge(waste.fallbackHandoffCount, handoffTone)}</div>
      <div class="check-value">${formatUsdSpan(waste.fallbackCostUsd)} pre-handoff spend</div>
      <div class="muted">Stopped primary attempts before credential fallback (fallback token runs listed in By credential)</div>
    </article>`,
    `<article class="check-card" data-waste-metric="failed-spend">
      <div class="card-head"><span class="card-title">Failed-Run Spend</span>${renderBadge(toneLabel(failedSpendTone), failedSpendTone)}</div>
      <div class="check-value">${formatUsdSpan(waste.failedRunCostUsd)}</div>
      <div class="muted">${escapeHtml(buildFailedSpendDetail(waste))}</div>
    </article>`,
    `<article class="check-card" data-waste-metric="handoff-reasons">
      <div class="card-head"><span class="card-title">Top Handoff Reasons</span>${renderBadge(reasonEntries.length, reasonEntries.length > 0 ? "warn" : "neutral")}</div>
      <div class="check-value">${escapeHtml(reasonPrimary)}</div>
      <div class="badge-strip">${reasonsHtml}</div>
    </article>`,
  ].join("\n");
}

function hasLaneActivity(lane: SpendBreakdownSummary["spendByLane"][number]): boolean {
  return (
    lane.costUsd > 0 ||
    lane.inputTokens > 0 ||
    lane.outputTokens > 0 ||
    lane.cacheReadTokens > 0 ||
    lane.cacheCreationTokens > 0
  );
}

function renderSpendBar(costUsd: number, maxCostUsd: number, label: string): string {
  return renderProportionalBarSvg({
    value: costUsd,
    max: maxCostUsd,
    tone: costUsd > 0 ? "info" : "neutral",
    ariaLabel: `${label} spend`,
    width: 64,
    height: 8,
    label: formatUsd(costUsd),
  });
}

function renderLaneSpendTable(spend: SpendBreakdownSummary): string {
  const hasCostedLane = spend.spendByLane.some(hasLaneActivity);
  const visibleLanes = hasCostedLane
    ? spend.spendByLane.filter(
        (lane) => hasLaneActivity(lane) || lane.failedRuns > 0 || lane.maxTurnsCount > 0,
      )
    : spend.spendByLane;
  const omitted = spend.spendByLane.length - visibleLanes.length;
  const maxCost = Math.max(0.01, ...visibleLanes.map((l) => l.costUsd));

  const laneRows = visibleLanes
    .map((lane) => {
      const failPill = lane.failedRuns > 0 ? renderBadge(lane.failedRuns, "danger") : "0";
      const mtPill = lane.maxTurnsCount > 0 ? renderBadge(lane.maxTurnsCount, "warn") : "0";
      return `<tr><th scope="row"><code>${escapeHtml(lane.lane)}</code></th><td data-label="Category">${renderBadge(categoryLabel(lane.category), "neutral")}</td><td class="num" data-label="Runs">${escapeHtml(lane.runs)}</td><td class="num" data-label="Failed">${failPill}</td><td class="num" data-label="Turn limits">${mtPill}</td><td class="num" data-label="In / Out">${escapeHtml(formatCompactCount(lane.inputTokens))} / ${escapeHtml(formatCompactCount(lane.outputTokens))}</td><td class="num" data-label="Cache read / Cache write">${escapeHtml(formatCompactCount(lane.cacheReadTokens))} / ${escapeHtml(formatCompactCount(lane.cacheCreationTokens))}</td><td class="num" data-label="Spend (USD)">${renderSpendBar(lane.costUsd, maxCost, lane.lane)}</td></tr>`;
    })
    .join("");

  const note =
    omitted > 0
      ? `<p class="section-note">${escapeHtml(pluralize(omitted, "zero-spend workflow lane"))} with 0 failures omitted from spend table.</p>`
      : "";
  return `<div class="table-wrap table-shell" tabindex="0"><table class="matrix"><caption class="sr-only">Spend by Lane</caption><thead><tr><th scope="col">Lane</th><th scope="col">Category</th><th scope="col" class="num">Runs</th><th scope="col" class="num">Failed</th><th scope="col" class="num">Turn limits</th><th scope="col" class="num">In / Out</th><th scope="col" class="num">Cache read / Cache write</th><th scope="col" class="num">Spend (USD)</th></tr></thead><tbody>${laneRows || '<tr><td colspan="8" class="muted">No lane spend recorded yet</td></tr>'}</tbody></table></div>${note}`;
}

function renderRunnerBillingCard(spend: SpendBreakdownSummary): string {
  const billing = spend.runnerBilling;
  if (!billing || (billing.runCount <= 0 && billing.totalBillableMs <= 0)) return "";
  const totalMin = (billing.totalBillableMs / 60_000).toFixed(1);
  const osParts = Object.entries(billing.byOs)
    .sort((a, b) => b[1].totalMs - a[1].totalMs || a[0].localeCompare(b[0]))
    .map(([osKey, stats]) => `${osKey}: ${formatDurationMs(stats.totalMs)} (${stats.runs})`);
  const detail = osParts.length > 0 ? osParts.join(" · ") : "Self-hosted or unbilled runners";
  const avgMs = billing.runCount > 0 ? Math.round(billing.totalBillableMs / billing.runCount) : 0;
  const subDetail =
    billing.totalBillableMs <= 0
      ? "0 billable min sampled · GitHub Actions timing"
      : billing.runCount > 0
        ? `Avg ${formatDurationMs(avgMs)}/run · GitHub-hosted timing`
        : "GitHub-hosted runner timing";
  const badgeTone: MetricTone = billing.totalBillableMs <= 0 ? "ok" : "info";
  return `<article class="check-card" data-spend-category="runner-minutes">
    <div class="card-head">
      <span class="card-title">GitHub Actions Runner Minutes</span>
      ${renderBadge(pluralize(billing.runCount, "run"), badgeTone)}
    </div>
    <div class="check-value">${escapeHtml(totalMin)} min (${escapeHtml(formatDurationMs(billing.totalBillableMs))})</div>
    <div class="muted">${escapeHtml(detail)}</div>
    <div class="muted">${escapeHtml(subDetail)}</div>
  </article>`;
}

export function renderSpendSummaryBento(
  spend: SpendBreakdownSummary,
  waste: KpiWasteSummary,
): string {
  const categoryCards = [
    ...SPEND_CATEGORIES.map((id) =>
      renderCategoryCard(id, categoryLabel(id), spend.spendByCategory[id], spend.totalCostUsd),
    ),
    renderRunnerBillingCard(spend),
    renderEnterpriseActionsSpendCard(spend.enterpriseActionsSpend),
  ]
    .filter(Boolean)
    .join("\n");
  return `${renderSpendSplitVisuals(spend)}<div class="spend-category-grid">${categoryCards}</div><div class="spend-waste-grid checks-grid">${renderWasteCards(waste)}</div>`;
}

export function renderSpendBadges(spend: SpendBreakdownSummary, waste: KpiWasteSummary): string {
  const { maxTurnsTone, handoffTone } = wasteTones(waste);
  const actionsBadge = renderEnterpriseActionsBadge(spend.enterpriseActionsSpend);
  return [
    `<span class="badge badge-neutral" title="${escapeHtml(formatUsd(spend.totalCostUsd))}">Total: ${escapeHtml(formatCompactUsd(spend.totalCostUsd))}</span>`,
    ...(actionsBadge ? [actionsBadge] : []),
    renderBadge(`Cache write: ${formatCompactCount(spend.totalCacheCreationTokens)}`, "neutral"),
    renderBadge(`Turn-limit: ${waste.maxTurnsCount}`, maxTurnsTone),
    renderBadge(`Handoffs: ${waste.fallbackHandoffCount}`, handoffTone),
  ].join(" ");
}

export function renderSpendWasteSection(
  spend: SpendBreakdownSummary,
  waste: KpiWasteSummary,
): string {
  const creds = rankByCost(spend.spendByCredential);
  const credRows = creds.entries
    .map(
      ([cred, stats]) =>
        `<tr><th scope="row"><code>${escapeHtml(cred)}</code></th><td class="num" data-label="Runs">${escapeHtml(stats.runs)}</td><td class="num" data-label="Handoffs">${escapeHtml(stats.handoffs)}</td><td class="num" data-label="Spend (USD)">${renderSpendBar(stats.costUsd, creds.maxCost, cred)}</td></tr>`,
    )
    .join("");

  const models = rankByCost(spend.spendByModel);
  const modelRows = models.entries
    .map(
      ([model, stats]) =>
        `<tr><th scope="row"><code>${escapeHtml(model)}</code></th><td class="num" data-label="Runs">${escapeHtml(stats.runs)}</td><td class="num" data-label="Spend (USD)">${renderSpendBar(stats.costUsd, models.maxCost, model)}</td></tr>`,
    )
    .join("");

  return `<section aria-labelledby="spend-waste-heading" data-section="spend-waste" class="stack-md">
      <div class="section-head">
        <h2 id="spend-waste-heading">Quota, Spend &amp; Waste Breakdown</h2>
        <div class="badge-strip">${renderSpendBadges(spend, waste)}</div>
      </div>
      ${renderSpendSummaryBento(spend, waste)}
      ${renderLaneSpendTable(spend)}
      <div class="spend-split-grid">
        <div class="table-wrap table-shell" tabindex="0">
          <table class="matrix">
            <caption class="sr-only">Spend by Credential</caption>
            <thead><tr><th scope="col">Credential</th><th scope="col" class="num">Runs</th><th scope="col" class="num">Handoffs</th><th scope="col" class="num">Spend (USD)</th></tr></thead>
            <tbody>${credRows || '<tr><td colspan="4" class="muted">No credential spend recorded yet</td></tr>'}</tbody>
          </table>
        </div>
        <div class="table-wrap table-shell" tabindex="0">
          <table class="matrix">
            <caption class="sr-only">Spend by Model</caption>
            <thead><tr><th scope="col">Model</th><th scope="col" class="num">Runs</th><th scope="col" class="num">Spend (USD)</th></tr></thead>
            <tbody>${modelRows || '<tr><td colspan="3" class="muted">No model spend recorded yet</td></tr>'}</tbody>
          </table>
        </div>
      </div>
    </section>`;
}

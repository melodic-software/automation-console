/**
 * Pure HTML section renderer for Quota, Spend & Waste Breakdown shared by
 * Hub 5 (`spend`) and the standalone `/report` static export.
 */

import type { KpiCategorySpend, KpiWasteSummary } from "../../shared/kpi-types.ts";
import type { SpendBreakdownSummary } from "../../shared/types.ts";
import { categoryLabel, formatUsd, pluralize, toneLabel } from "./copy-vocabulary.ts";
import { formatCompactCount, formatPercent, type MetricTone } from "./formatters.ts";
import { escapeHtml, tonePillClass } from "./section-renderers.ts";

export { formatUsd };

function renderCategoryCard(
  id: string,
  label: string,
  spend: KpiCategorySpend,
  totalCostUsd: number,
): string {
  const share = totalCostUsd > 0 ? formatPercent(spend.costUsd / totalCostUsd) : "0.0%";
  const tone: MetricTone = spend.runs > 0 || spend.costUsd > 0 ? "ok" : "neutral";
  return `<article class="check-card tone-${tone}" data-spend-category="${escapeHtml(id)}">
    <div class="between">
      <span>${escapeHtml(label)}</span>
      <span class="${tonePillClass(tone)}">${escapeHtml(share)}</span>
    </div>
    <div class="check-value">${escapeHtml(formatUsd(spend.costUsd))} (${escapeHtml(pluralize(spend.runs, "run"))})</div>
    <div class="muted">In ${escapeHtml(formatCompactCount(spend.inputTokens))} / Out ${escapeHtml(formatCompactCount(spend.outputTokens))}</div>
    <div class="muted">CacheRead ${escapeHtml(formatCompactCount(spend.cacheReadTokens))} / CacheCreate ${escapeHtml(formatCompactCount(spend.cacheCreationTokens))}</div>
  </article>`;
}

function buildMaxTurnsRepoDetail(waste: KpiWasteSummary): string {
  const repos = Object.entries(waste.maxTurnsByRepo ?? {}).sort(
    (a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]),
  );
  if (repos.length === 0) return "Runs stopped by the turn limit ceiling";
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
    return `All ${formatUsd(waste.failedRunCostUsd)} from max-turns failures (non-max-turns failures had $0.00 AI spend)`;
  }
  return `${formatUsd(waste.maxTurnsCostUsd)} turn-limit + ${formatUsd(nonMaxTurnsFailedUsd)} other failed runs`;
}

function renderWasteCards(waste: KpiWasteSummary): string {
  const maxTurnsTone: MetricTone =
    waste.maxTurnsCount >= 3 ? "danger" : waste.maxTurnsCount > 0 ? "warn" : "ok";
  const handoffTone: MetricTone =
    waste.fallbackHandoffCount >= 3 ? "danger" : waste.fallbackHandoffCount > 0 ? "warn" : "ok";
  const failedSpendTone: MetricTone = waste.failedRunCostUsd > 0 ? "warn" : "ok";

  const reasonEntries = Object.entries(waste.handoffReasons).sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
  );
  const reasonsHtml =
    reasonEntries.length > 0
      ? reasonEntries
          .slice(0, 5)
          .map(
            ([reason, count]) =>
              `<span class="badge badge-warn">${escapeHtml(reason)}: ${escapeHtml(count)}</span>`,
          )
          .join(" ")
      : '<span class="muted">None</span>';

  return [
    `<article class="check-card tone-${maxTurnsTone}" data-waste-metric="max-turns">
      <div class="between"><span>Turn-Limit Hits</span><span class="${tonePillClass(maxTurnsTone)}">${escapeHtml(waste.maxTurnsCount)}</span></div>
      <div class="check-value">${escapeHtml(formatUsd(waste.maxTurnsCostUsd))} wasted</div>
      <div class="muted">${escapeHtml(buildMaxTurnsRepoDetail(waste))}</div>
    </article>`,
    `<article class="check-card tone-${handoffTone}" data-waste-metric="fallback-handoffs">
      <div class="between"><span>Fallback Handoffs</span><span class="${tonePillClass(handoffTone)}">${escapeHtml(waste.fallbackHandoffCount)}</span></div>
      <div class="check-value">${escapeHtml(formatUsd(waste.fallbackCostUsd))} fallback spend</div>
      <div class="muted">Runs routed across fallback credentials or lanes</div>
    </article>`,
    `<article class="check-card tone-${failedSpendTone}" data-waste-metric="failed-spend">
      <div class="between"><span>Failed-Run Spend</span><span class="${tonePillClass(failedSpendTone)}">${escapeHtml(toneLabel(failedSpendTone))}</span></div>
      <div class="check-value">${escapeHtml(formatUsd(waste.failedRunCostUsd))}</div>
      <div class="muted">${escapeHtml(buildFailedSpendDetail(waste))}</div>
    </article>`,
    `<article class="check-card tone-${reasonEntries.length > 0 ? "warn" : "neutral"}" data-waste-metric="handoff-reasons">
      <div class="between"><span>Top Handoff Reasons</span><span class="badge badge-neutral">${escapeHtml(reasonEntries.length)}</span></div>
      <div class="badge-strip">${reasonsHtml}</div>
      <div class="muted">Low-cardinality handoff causes</div>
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

function renderLaneSpendTable(spend: SpendBreakdownSummary): string {
  const hasCostedLane = spend.spendByLane.some(hasLaneActivity);
  const visibleLanes = hasCostedLane
    ? spend.spendByLane.filter(
        (lane) => hasLaneActivity(lane) || lane.failedRuns > 0 || lane.maxTurnsCount > 0,
      )
    : spend.spendByLane;
  const omitted = spend.spendByLane.length - visibleLanes.length;

  const laneRows = visibleLanes
    .map((lane) => {
      const failPill =
        lane.failedRuns > 0
          ? `<span class="badge badge-danger">${escapeHtml(lane.failedRuns)}</span>`
          : "0";
      const mtPill =
        lane.maxTurnsCount > 0
          ? `<span class="badge badge-warn">${escapeHtml(lane.maxTurnsCount)}</span>`
          : "0";
      return `<tr><th scope="row"><code>${escapeHtml(lane.lane)}</code></th><td><span class="badge badge-neutral">${escapeHtml(categoryLabel(lane.category))}</span></td><td class="num">${escapeHtml(lane.runs)}</td><td class="num">${failPill}</td><td class="num">${mtPill}</td><td class="num">${escapeHtml(formatCompactCount(lane.inputTokens))} / ${escapeHtml(formatCompactCount(lane.outputTokens))}</td><td class="num">${escapeHtml(formatCompactCount(lane.cacheReadTokens))} / ${escapeHtml(formatCompactCount(lane.cacheCreationTokens))}</td><td class="num">${escapeHtml(formatUsd(lane.costUsd))}</td></tr>`;
    })
    .join("");

  const note =
    omitted > 0
      ? `<p class="section-note">${escapeHtml(pluralize(omitted, "zero-spend workflow lane"))} with 0 failures omitted from spend table.</p>`
      : "";
  return `<div class="table-wrap table-shell" tabindex="0" role="region" aria-label="Spend by workflow lane"><table class="matrix"><thead><tr><th scope="col">Lane</th><th scope="col">Category</th><th scope="col" class="num">Runs</th><th scope="col" class="num">Failed</th><th scope="col" class="num">Turn Limits</th><th scope="col" class="num">In / Out</th><th scope="col" class="num">CacheRead / CacheCreate</th><th scope="col" class="num">Spend (USD)</th></tr></thead><tbody>${laneRows || '<tr><td colspan="8" class="muted">No lane spend recorded yet</td></tr>'}</tbody></table></div>${note}`;
}

export function renderSpendSummaryBento(
  spend: SpendBreakdownSummary,
  waste: KpiWasteSummary,
): string {
  const categoryCards = [
    renderCategoryCard(
      "automation",
      "Automation",
      spend.spendByCategory.automation,
      spend.totalCostUsd,
    ),
    renderCategoryCard("evals", "Evals", spend.spendByCategory.evals, spend.totalCostUsd),
    renderCategoryCard(
      "maintenance",
      "Maintenance",
      spend.spendByCategory.maintenance,
      spend.totalCostUsd,
    ),
  ].join("\n");
  return `<div class="spend-category-grid">${categoryCards}</div><div class="spend-waste-grid checks-grid">${renderWasteCards(waste)}</div>`;
}

export function renderSpendBadges(spend: SpendBreakdownSummary, waste: KpiWasteSummary): string {
  const maxTurnsTone: MetricTone =
    waste.maxTurnsCount >= 3 ? "danger" : waste.maxTurnsCount > 0 ? "warn" : "ok";
  const handoffTone: MetricTone =
    waste.fallbackHandoffCount >= 3 ? "danger" : waste.fallbackHandoffCount > 0 ? "warn" : "ok";
  const meteredUsd = spend.meteredCostUsd ?? spend.totalCostUsd;
  const subUsd = spend.subscriptionIncludedCostUsd ?? 0;
  return [
    `<span class="badge badge-neutral">Total: ${escapeHtml(formatUsd(spend.totalCostUsd))} USD</span>`,
    `<span class="badge badge-neutral">Metered: ${escapeHtml(formatUsd(meteredUsd))}</span>`,
    `<span class="badge badge-ok">OAuth Subscription: ${escapeHtml(formatUsd(subUsd))}</span>`,
    `<span class="badge badge-neutral">CacheCreate: ${escapeHtml(formatCompactCount(spend.totalCacheCreationTokens))}</span>`,
    `<span class="${tonePillClass(maxTurnsTone)}">max-turns: ${escapeHtml(waste.maxTurnsCount)}</span>`,
    `<span class="${tonePillClass(handoffTone)}">handoffs: ${escapeHtml(waste.fallbackHandoffCount)}</span>`,
  ].join(" ");
}

export function renderSpendWasteSection(
  spend: SpendBreakdownSummary,
  waste: KpiWasteSummary,
): string {
  const credRows = Object.entries(spend.spendByCredential)
    .sort((a, b) => b[1].costUsd - a[1].costUsd || a[0].localeCompare(b[0]))
    .map(
      ([cred, stats]) =>
        `<tr><th scope="row"><code>${escapeHtml(cred)}</code></th><td class="num">${escapeHtml(stats.runs)}</td><td class="num">${escapeHtml(stats.handoffs)}</td><td class="num">${escapeHtml(formatUsd(stats.costUsd))}</td></tr>`,
    )
    .join("");

  const modelRows = Object.entries(spend.spendByModel)
    .sort((a, b) => b[1].costUsd - a[1].costUsd || a[0].localeCompare(b[0]))
    .map(
      ([model, stats]) =>
        `<tr><th scope="row"><code>${escapeHtml(model)}</code></th><td class="num">${escapeHtml(stats.runs)}</td><td class="num">${escapeHtml(formatUsd(stats.costUsd))}</td></tr>`,
    )
    .join("");

  return `<section aria-labelledby="spend-waste-heading" data-section="spend-waste" class="stack-md">
      <div class="between">
        <h2 id="spend-waste-heading">Quota, Spend &amp; Waste Breakdown</h2>
        <div class="badge-strip">${renderSpendBadges(spend, waste)}</div>
      </div>
      ${renderSpendSummaryBento(spend, waste)}
      ${renderLaneSpendTable(spend)}
      <div class="spend-split-grid">
        <div class="table-wrap table-shell" tabindex="0" role="region" aria-label="Spend by credential">
          <table class="matrix">
            <thead><tr><th scope="col">Credential</th><th scope="col" class="num">Runs</th><th scope="col" class="num">Handoffs</th><th scope="col" class="num">Spend (USD)</th></tr></thead>
            <tbody>${credRows || '<tr><td colspan="4" class="muted">No credential spend recorded yet</td></tr>'}</tbody>
          </table>
        </div>
        <div class="table-wrap table-shell" tabindex="0" role="region" aria-label="Spend by model">
          <table class="matrix">
            <thead><tr><th scope="col">Model</th><th scope="col" class="num">Runs</th><th scope="col" class="num">Spend (USD)</th></tr></thead>
            <tbody>${modelRows || '<tr><td colspan="3" class="muted">No model spend recorded yet</td></tr>'}</tbody>
          </table>
        </div>
      </div>
    </section>`;
}

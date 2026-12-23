/**
 * Pure, XSS-safe, zero-CDN standalone HTML report renderer for `/report`
 * and static CLI exports. Uses unified @layer styles, clean landmarks,
 * strict CSP compatibility (served `/report.css` vs offline inline `<style>`),
 * and triage-first section order.
 */

import type { RepoConventionSummary } from "../../shared/types.ts";
import {
  configStatusLabel,
  pluralize,
  renderTimeTag,
  statusBadgeLabel,
  toneLabel,
} from "./copy-vocabulary.ts";
import {
  type AutomationDashboardInput,
  type AutomationDashboardOptions,
  buildDashboardViewModel,
  type DashboardViewModel,
  formatCompactCount,
  formatDurationMs,
  type KpiCardViewModel,
  type ValidationCheckItem,
} from "./dashboard-model.ts";
import { renderDevExOuterLoopSection } from "./devex-renderer.ts";
import { formatCompactUsd, type SparklineUnit } from "./formatters.ts";
import {
  escapeHtml,
  renderBottlenecksSection,
  renderDodScorecardSection,
  renderPerfOffendersSection,
  renderTracesSection,
  renderWorktreesSection,
  tonePillClass,
} from "./section-renderers.ts";
import { renderSpendWasteSection } from "./spend-renderer.ts";
import type { StageMetricsSummary } from "./stage-taxonomy.ts";
import { buildStandaloneReportStylesheet } from "./styles/index.ts";
import {
  renderMeterBarSvg,
  renderSparklineSvg,
  renderStackedBarSvg,
  renderStagePipelineBars,
} from "./svg-charts.ts";
import { renderBadge } from "./ui-primitives.ts";
import { issueCount } from "./work.ts";

export { escapeHtml };

function sanitizeRelativeHref(url: string | null): string | null {
  if (!url?.startsWith("/") || url.startsWith("//")) return null;
  return url;
}

function renderStageCard(stage: StageMetricsSummary): string {
  const durationSummary =
    stage.p90DurationMs === null
      ? stage.spanCount > 0
        ? "Unmeasured"
        : "No spans yet"
      : `p90 ${formatDurationMs(stage.p90DurationMs)}`;
  const statusDetail =
    stage.spanCount > 0
      ? [
          `${stage.successCount} ok`,
          `${stage.failureCount} fail`,
          ...(stage.cancelledCount > 0 ? [`${stage.cancelledCount} cancel`] : []),
          `${stage.skipCount} skip`,
        ].join(" / ")
      : "Idle";
  const spark = renderSparklineSvg(stage.durationsMs, {
    width: 140,
    height: 24,
    tone: stage.tone,
    ariaLabel: `${stage.label} duration trend`,
    formatValue: formatDurationMs,
  });

  return `<article class="stage-card" data-stage="${escapeHtml(stage.id)}">
    <div class="between">
      <strong>${escapeHtml(stage.label)}</strong>
      <span class="muted">#${escapeHtml(stage.order)}</span>
    </div>
    <code>${escapeHtml(stage.workflowLane)}</code>
    <div>${escapeHtml(pluralize(stage.spanCount, "span"))} (${escapeHtml(durationSummary)})</div>
    <div class="muted">${escapeHtml(statusDetail)}</div>
    <div class="muted">${escapeHtml(stage.fleetSignal)}</div>
    ${spark}
  </article>`;
}

function sparklineFormatter(
  unit: SparklineUnit | undefined,
): ((value: number) => string) | undefined {
  if (unit === "ms") return formatDurationMs;
  if (unit === "count") return formatCompactCount;
  if (unit === "usd") return formatCompactUsd;
  if (unit === "ratio") return (value: number) => `${Math.round(value * 100)}%`;
  return undefined;
}

export function renderKpiCard(card: KpiCardViewModel): string {
  const vizParts: string[] = [];
  if (card.stackedSegments) {
    vizParts.push(
      renderStackedBarSvg(card.stackedSegments, {
        ariaLabel: `${card.label} distribution`,
      }),
    );
  } else if (card.ratio !== null) {
    vizParts.push(
      renderMeterBarSvg(card.ratio, {
        tone: card.tone,
        ariaLabel: `${card.label} meter`,
      }),
    );
  }
  if (card.sparkline.length >= 2) {
    vizParts.push(
      renderSparklineSvg(card.sparkline, {
        tone: card.tone,
        ariaLabel: `${card.label} trend`,
        showMinMax: true,
        formatValue: sparklineFormatter(card.sparklineUnit),
      }),
    );
  }

  return `<article class="kpi-card" data-kpi="${escapeHtml(card.id)}">
    <div class="between card-head">
      <span class="muted card-title">${escapeHtml(card.label)}</span>
      ${renderBadge(toneLabel(card.tone), card.tone)}
    </div>
    <div class="kpi-tile-val">${escapeHtml(card.primaryValue)}</div>
    <div class="muted">${escapeHtml(card.detail)}</div>
    <div class="stack-sm">${vizParts.join("")}</div>
  </article>`;
}

function renderValidationCheck(check: ValidationCheckItem): string {
  const detailMarkup = check.detailHtml ?? escapeHtml(check.detail);
  return `<article class="check-card" data-validation-check="${escapeHtml(check.id)}">
    <div class="between card-head">
      <span class="card-title">${escapeHtml(check.label)}</span>
      ${renderBadge(statusBadgeLabel(check.status), check.tone)}
    </div>
    <div class="check-value">${escapeHtml(check.value)}</div>
    <div class="muted">${detailMarkup}</div>
  </article>`;
}

function renderConventionRow(conv: RepoConventionSummary): string {
  const cfg = configStatusLabel(conv.hasAutomationConfig, conv.configValid);
  const configDetail = conv.configError ? ` (${escapeHtml(conv.configError)})` : "";
  const explicitSet = new Set(conv.explicitEnabledStages ?? conv.enabledStages);
  const stagesText =
    conv.enabledStages.length > 0
      ? conv.enabledStages
          .map((stage) => {
            const cls = explicitSet.has(stage) ? "stage-pill" : "stage-pill defaulted";
            return `<span class="${cls}">${escapeHtml(stage)}</span>`;
          })
          .join(" ")
      : '<span class="muted">None</span>';
  const conwipText =
    conv.conwipLowWater !== null || conv.conwipHighWater !== null
      ? `${conv.conwipEnabled ? "on" : "off"}: ${conv.conwipLowWater ?? "Not set"} / ${conv.conwipHighWater ?? "Not set"}`
      : "No config";
  const reviewersText =
    conv.configuredReviewers.length > 0
      ? conv.configuredReviewers.map((rev) => `<code>${escapeHtml(rev)}</code>`).join(" ")
      : '<span class="muted">None</span>';

  return `<tr>
    <th scope="row"><span class="repo-cell">${escapeHtml(conv.repository)}</span></th>
    <td data-label="Config"><span class="cell-group">${renderBadge(cfg.label, cfg.tone)}${configDetail}</span></td>
    <td data-label="Enabled Stages"><span class="cell-group">${stagesText}</span></td>
    <td data-label="Work Admission (Low / High)">${escapeHtml(conwipText)}</td>
    <td data-label="Default Harness"><code>${escapeHtml(conv.defaultAdapter)}</code></td>
    <td data-label="Configured Reviewers"><span class="cell-group">${reviewersText}</span></td>
    <td data-label="Mode"><code>${escapeHtml(conv.executionMode)}</code></td>
  </tr>`;
}

function formatOldestAge(
  repo: DashboardViewModel["snapshot"]["status"]["repositories"][number],
): string {
  if (typeof repo.oldestPrAgeMs === "number" && Number.isFinite(repo.oldestPrAgeMs)) {
    return formatDurationMs(repo.oldestPrAgeMs);
  }
  return repo.prCount === 0 ? "Clear" : "Not recorded";
}

function renderDemotionBadge(
  repo: DashboardViewModel["snapshot"]["status"]["repositories"][number],
): string {
  const demotions = repo.unattendedMergeDemotions ?? [];
  if (demotions.length === 0) return "";
  const list = demotions
    .slice(0, 3)
    .map((d) => `#${d.number}`)
    .join(", ");
  return ` ${renderBadge(`Post-merge failure (${list})`, "warn")}`;
}

function renderFleetRepoRow(
  repo: DashboardViewModel["snapshot"]["status"]["repositories"][number],
): string {
  const frontier = repo.frontierPr === null ? "Unknown" : `#${escapeHtml(repo.frontierPr)}`;
  const coverageSuffix = repo.stale ? " (stale)" : repo.gaps?.length ? " (partial)" : "";
  const limitSuffix = repo.defaultLimit ? " (default)" : "";
  return `<tr><th scope="row"><span class="repo-cell">${escapeHtml(repo.repository)}</span>${coverageSuffix}${renderDemotionBadge(repo)}</th><td class="num" data-label="PRs">${escapeHtml(repo.prCount)}</td><td class="num" data-label="Next PR">${frontier}</td><td class="num" data-label="Ready / Wait / Blocked">${escapeHtml(repo.readyCount)} / ${escapeHtml(repo.waitingCount)} / ${escapeHtml(repo.blockedCount)}</td><td class="num" data-label="CI Regressions">${escapeHtml(repo.ciRegressions.length)}</td><td class="num" data-label="PRs / Limit">${escapeHtml(repo.activeWipSlots)}/${escapeHtml(repo.maxConcurrent)}${limitSuffix}</td><td class="num" data-label="Ready Issues">${escapeHtml(issueCount(repo))}</td><td class="num" data-label="Oldest PR age">${escapeHtml(formatOldestAge(repo))}</td></tr>`;
}

function renderFleetTable(vm: DashboardViewModel): string {
  const repoRows = vm.snapshot.status.repositories.map(renderFleetRepoRow).join("");

  return `<section aria-labelledby="fleet-heading" class="stack-sm">
      <h2 id="fleet-heading">Fleet Repository Status</h2>
      <div class="table-wrap table-shell" tabindex="0">
        <table class="matrix">
          <caption class="sr-only">Fleet Repository Status</caption>
          <thead><tr><th scope="col">Repository</th><th scope="col" class="num">PRs</th><th scope="col" class="num">Next PR</th><th scope="col" class="num">Ready / Wait / Blocked</th><th scope="col" class="num">CI Regressions</th><th scope="col" class="num">PRs / Limit</th><th scope="col" class="num">Ready Issues</th><th scope="col" class="num">Oldest PR age</th></tr></thead>
          <tbody>${repoRows || '<tr><td colspan="8" class="muted">No repositories</td></tr>'}</tbody>
        </table>
      </div>
    </section>`;
}

function renderReportSections(vm: DashboardViewModel): string {
  const { bottlenecks, traces, worktrees } = vm.snapshot;
  const safeApiUrl = sanitizeRelativeHref(vm.apiStateUrl);

  return [
    renderBottlenecksSection(bottlenecks),
    renderFleetTable(vm),
    renderDodScorecardSection(vm.dodScorecard),
    `<section aria-labelledby="stages-heading" class="stack-sm">
      <h2 id="stages-heading">Automation Stages</h2>
      <div class="stage-grid">${vm.stages.map(renderStageCard).join("\n")}</div>
      <div class="chart-panel">
        <div class="muted">Span volume by lifecycle stage</div>
        ${renderStagePipelineBars(vm.stages)}
      </div>
    </section>`,
    `<section aria-labelledby="kpi-heading" class="stack-sm">
      <h2 id="kpi-heading">KPI Scorecard</h2>
      <div class="kpi-grid">${vm.kpiCards.map(renderKpiCard).join("\n")}</div>
    </section>`,
    renderDevExOuterLoopSection(vm),
    renderSpendWasteSection(vm.spendBreakdown, vm.wasteSummary),
    `<section aria-labelledby="validation-heading" class="stack-sm">
      <h2 id="validation-heading">Live Validation &amp; Health Checks</h2>
      <div class="cards-grid-6">${vm.validationChecks.map(renderValidationCheck).join("\n")}</div>
    </section>`,
    `<section aria-labelledby="conventions-heading" data-section="repo-conventions" class="stack-sm">
      <h2 id="conventions-heading">Repo Conventions &amp; Stage Coverage (automation.json)</h2>
      <div class="table-wrap table-shell" tabindex="0">
        <table class="matrix">
          <caption class="sr-only">Repo Conventions and Stage Coverage</caption>
          <thead><tr><th scope="col">Repository</th><th scope="col">Config</th><th scope="col">Enabled Stages</th><th scope="col">Work Admission (Low / High)</th><th scope="col">Default Harness</th><th scope="col">Configured Reviewers</th><th scope="col">Mode</th></tr></thead>
          <tbody>${vm.repoConventions.map(renderConventionRow).join("") || '<tr><td colspan="7" class="muted">No automation.json repo conventions loaded yet</td></tr>'}</tbody>
        </table>
      </div>
    </section>`,
    renderPerfOffendersSection(bottlenecks),
    renderTracesSection(traces, safeApiUrl),
    renderWorktreesSection(worktrees, safeApiUrl),
  ].join("\n\n");
}

function renderReportToc(): string {
  const links: readonly [string, string][] = [
    ["#bottlenecks-heading", "Bottlenecks"],
    ["#fleet-heading", "Repositories"],
    ["#dod-heading", "Delivery Scorecard"],
    ["#stages-heading", "Stages"],
    ["#kpi-heading", "KPIs"],
    ["#devex-outer-loop-heading", "DevEx & Outer Loop"],
    ["#spend-waste-heading", "Spend & Waste"],
    ["#validation-heading", "Health Checks"],
    ["#conventions-heading", "Conventions"],
    ["#perf-offenders-heading", "Slow Checks"],
    ["#traces-heading", "Traces"],
    ["#worktrees-heading", "Worktrees"],
  ];
  return `<nav class="report-toc" aria-label="Report sections">${links.map(([href, label]) => `<a href="${href}">${label}</a>`).join("")}</nav>`;
}

function renderReportLiveControls(
  vm: DashboardViewModel,
  safeApiUrl: string | null,
  served: boolean,
  explicitlyPaused: boolean,
): string {
  if (!served) {
    return safeApiUrl
      ? `<div class="flex-row"><a class="action-link" href="${escapeHtml(safeApiUrl)}">JSON API</a></div>`
      : "";
  }
  const refreshPart =
    vm.refreshIntervalSec === null
      ? explicitlyPaused
        ? `${renderBadge("Refresh paused", "neutral")}<a class="action-link" href="/report">Resume refresh</a>`
        : ""
      : `${renderBadge(`Auto-refresh: ${vm.refreshIntervalSec}s`, "ok")}<a class="action-link" href="/report?pause=1">Pause refresh</a>`;
  const apiLink = safeApiUrl
    ? `<a class="action-link" href="${escapeHtml(safeApiUrl)}">JSON API</a>`
    : "";
  return `<div class="flex-row" data-live-refresh="${escapeHtml(vm.refreshIntervalSec ?? 0)}">${refreshPart}<a class="action-link" href="/">Live console</a>${apiLink}<a class="action-link" href="/healthz">Health</a></div>`;
}

/**
 * Render a zero-CDN, XSS-safe standalone HTML report for `/report` or static CLI export.
 */
export function renderAutomationDashboardHtml(
  snapshot: AutomationDashboardInput,
  options: AutomationDashboardOptions = {},
): string {
  const vm = buildDashboardViewModel(snapshot, options);
  const { status } = vm.snapshot;
  const served = Boolean(options.served);
  const explicitlyPaused = options.refreshIntervalSec === null;
  const safeApiUrl = sanitizeRelativeHref(vm.apiStateUrl);
  const refreshMeta =
    vm.refreshIntervalSec === null
      ? ""
      : `\n  <meta http-equiv="refresh" content="${escapeHtml(vm.refreshIntervalSec)}">`;
  const styleBlock = served
    ? '<link rel="icon" type="image/svg+xml" href="/favicon.svg">\n  <link rel="stylesheet" href="/report.css">'
    : `<style>${buildStandaloneReportStylesheet()}</style>`;
  const liveControls = renderReportLiveControls(vm, safeApiUrl, served, explicitlyPaused);

  return `<!doctype html>
<html lang="en" data-theme="${escapeHtml(vm.theme)}" data-accent="emerald" data-signals="semantic" data-density="comfortable">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="color-scheme" content="dark light">
  <meta name="theme-color" media="(prefers-color-scheme: dark)" content="#0d1117">
  <meta name="theme-color" media="(prefers-color-scheme: light)" content="#f8fafc">${refreshMeta}
  <title>${escapeHtml(vm.title)}</title>
  ${styleBlock}
</head>
<body>
  <a class="skip" href="#main">Skip to content</a>
  <div class="report-doc">
    <header class="hero">
      <div class="stack-sm">
        <h1>${escapeHtml(vm.title)}</h1>
        <p class="muted">${escapeHtml(vm.subtitle)}</p>
        <p class="muted">Observed: ${renderTimeTag(vm.observedAt)} · Repos: ${escapeHtml(status.summary.repoCount)} · PRs: ${escapeHtml(status.summary.totalPrs)} · Regressions: ${escapeHtml(status.summary.ciRegressions)}</p>
        ${liveControls}
      </div>
      <span class="${tonePillClass(vm.overallTone)}">${escapeHtml(vm.overallLabel)}</span>
    </header>
    ${renderReportToc()}
    <main id="main" tabindex="-1">
      ${renderReportSections(vm)}
    </main>
    <footer>
      Static repository automation report.
    </footer>
  </div>
</body>
</html>
`;
}

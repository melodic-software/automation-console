import {
  categoryLabel,
  formatCompactUsd,
  formatGroupedInt,
  formatPaginationRange,
  renderTimeTag,
  stripGraphqlNodeIds,
} from "./copy-vocabulary.ts";
import type { DashboardViewModel as Model } from "./dashboard-model.ts";
import { renderDiagnosticsContent } from "./diagnostics.ts";
import { inScope, shortName } from "./evidence.ts";
import { formatCompactCount, formatDurationMs, formatPercent } from "./formatters.ts";
import {
  classifyHealthMatrixRow,
  compareHealthMatrixRows,
  type HealthMatrixRow,
  matchesHealthMatrixFilter,
} from "./health-matrix-model.ts";
import { countActiveIncidents } from "./incidents-model.ts";
import { renderDeliveryContent, renderSpendContent } from "./measures.ts";
import { hidden, PAGE_SIZES, type Query, rawUrl, target, url } from "./query.ts";
import { issueCount, renderConfigContent } from "./repos-view.ts";
import { renderRunnerLeversCard } from "./runner-levers-panel.ts";
import { escapeHtml as esc, sanitizeExternalHref } from "./section-renderers.ts";
import {
  renderBadge,
  renderRowActionsCell,
  renderSortableTh,
  renderSubTabs,
} from "./ui-primitives.ts";

const SPEND_TABS = new Set(["workflows", "limits", "models", "credentials"]);
const DELIVERY_TABS = new Set(["targets", "activity", "metrics", "devex"]);
const DIAGNOSTICS_TABS = new Set(["collection", "traces", "worktrees", "sources"]);

function renderMatrixRowHtml(vm: Model, q: Query, row: HealthMatrixRow): string {
  const r = row.repo;
  const selected = q.open === r.repository;
  const openHref = url(q, { open: selected ? "" : r.repository });
  const inspectRawHref = rawUrl(q, { open: r.repository });
  const webBase = (vm.snapshot.collector?.webBaseUrl || "https://github.com").replace(/\/+$/u, "");
  const ghUrl = sanitizeExternalHref(`${webBase}/${r.repository}`);
  const mainBadge = row.mainRed
    ? renderBadge("Broken", "danger")
    : row.mainBlindSpot
      ? '<span class="cell-blind-spot" title="Main branch coverage incomplete">Unchecked</span>'
      : renderBadge("Passing", "ok");
  const readyCls = r.readyCount > 0 ? "ok" : "num-muted";
  const waitCls = r.waitingCount > 0 ? "" : "num-muted";
  const blockCls = r.blockedCount > 0 ? "danger" : "num-muted";
  const wipCls = row.overCap ? "num wip-over" : "num";
  const readyIssuesVal = issueCount(r);
  const issuesHtml = row.issuesBlindSpot
    ? `<span class="cell-blind-spot" title="Issue coverage incomplete">${esc(readyIssuesVal)}</span>`
    : `<span class="${r.openReadyIssues > 0 ? "" : "num-muted"}">${esc(readyIssuesVal)}</span>`;
  const actionsHtml = renderRowActionsCell({
    itemId: r.repository,
    kind: "repo",
    title: row.shortRepo,
    repository: r.repository,
    shortRepo: row.shortRepo,
    refLabel: r.repository,
    inspectHref: inspectRawHref,
    externalUrl: ghUrl,
  });

  return `<tr${selected ? ' class="chosen" aria-selected="true"' : ' aria-selected="false"'} data-row-id="${esc(r.repository)}" data-row-expand-href="${openHref}">
    <th scope="row" class="repo-cell"><a class="item-title-link" href="${openHref}" title="${esc(r.repository)}">${esc(row.shortRepo)}</a></th>
    <td data-label="Main branch">${mainBadge}</td>
    <td class="num" data-label="Open PRs">${r.prCount}</td>
    <td class="num" data-label="Ready / Wait / Blocked"><span class="${readyCls}">${r.readyCount}</span> / <span class="${waitCls}">${r.waitingCount}</span> / <span class="${blockCls}">${r.blockedCount}</span></td>
    <td class="${wipCls}" data-label="Active / Limit">${r.activeWipSlots}/${r.maxConcurrent}</td>
    <td class="num" data-label="Oldest PR">${esc(formatDurationMs(r.oldestPrAgeMs ?? null))}</td>
    <td class="num" data-label="Ready issues">${issuesHtml}</td>
    <td data-label="Notes"><span class="muted">${esc(row.note)}</span></td>
    <td class="col-actions" data-label="Actions">${actionsHtml}</td>
  </tr>`;
}

function renderEfficiencyDrilldowns(vm: Model, q: Query, hilEnabled: boolean): string {
  const rollup = vm.snapshot.bottlenecks.kpiRollup;
  const spend = vm.spendBreakdown;
  const tokens = rollup.tokenUsage;
  const cacheTotal = (tokens?.totalCacheReadTokens ?? 0) + (tokens?.totalCacheCreationTokens ?? 0);
  const cacheWriteShare =
    cacheTotal > 0 ? formatPercent((tokens?.totalCacheCreationTokens ?? 0) / cacheTotal) : "0.0%";
  const churn = rollup.workflowSkipRepeat;
  const runnerBilling = spend.runnerBilling;
  const runnerMin = runnerBilling
    ? `${(runnerBilling.totalBillableMs / 60_000).toFixed(1)} min`
    : "0.0 min";

  const severityRank: Readonly<Record<string, number>> = { high: 0, medium: 1, low: 2 };
  const findings = vm.snapshot.bottlenecks.bottlenecks
    .filter((b) => inScope(q, b.repository))
    .sort((a, b) => (severityRank[a.severity] ?? 3) - (severityRank[b.severity] ?? 3));
  const findingRows = findings
    .slice(0, 12)
    .map((b) => {
      const scope =
        b.repository && b.repository !== "fleet" ? shortName(vm, b.repository) : "Fleet";
      const tone = b.severity === "high" ? "danger" : b.severity === "medium" ? "warn" : "info";
      return `<tr><th scope="row">${esc(scope)}</th><td data-label="Category">${renderBadge(categoryLabel(b.category), tone)}</td><td data-label="Finding">${esc(stripGraphqlNodeIds(b.summary))}</td></tr>`;
    })
    .join("");
  const truncatedNote =
    findings.length > 12
      ? `<div class="between"><span class="muted">Showing top 12 of ${findings.length} findings by severity</span><a class="btn btn-ghost btn-sm" href="${target(q, "incidents", { tab: "alerts" })}">View full queue <span class="glyph-arrow" aria-hidden="true">→</span></a></div>`
      : "";
  const fleetTag = q.repo ? ' <span class="meta-chip">Fleet-wide</span>' : "";

  const levers = renderRunnerLeversCard(vm.snapshot.orgVariables, hilEnabled);
  return `<div class="spend-split-grid">
      <section class="card stack-sm" aria-label="Token and cache efficiency">
        <div class="card-head"><h2>Tokens &amp; cache-write share${fleetTag}</h2><a href="${target(q, "health-waste", { tab: "workflows" })}">Spend details <span class="glyph-arrow" aria-hidden="true">→</span></a></div>
        <div class="check-value">${esc(cacheWriteShare)} cache write share</div>
        <div class="muted">Cache write ${esc(formatCompactCount(spend.totalCacheCreationTokens))} · Cache read ${esc(formatCompactCount(tokens?.totalCacheReadTokens ?? 0))} · Total spend ${esc(formatCompactUsd(spend.totalCostUsd))}</div>
      </section>
      <section class="card stack-sm" aria-label="Runner and workflow churn">
        <div class="card-head"><h2>Runner compute &amp; skip/repeat churn${fleetTag}</h2><a href="${target(q, "health-waste", { tab: "traces" })}">Trace spans <span class="glyph-arrow" aria-hidden="true">→</span></a></div>
        <div class="check-value">${esc(runnerMin)} hosted · ${esc(formatPercent(churn.skipRate))} skip / ${esc(formatPercent(churn.repeatRate))} repeat</div>
        <div class="muted">${formatGroupedInt(churn.skippedRuns)} skipped / ${formatGroupedInt(churn.repeatRuns)} repeated across ${formatGroupedInt(churn.totalRuns)} runs</div>
      </section>
    </div>
    ${levers}
    <details class="calm-details" open>
      <summary><span>Efficiency findings &amp; bottlenecks (${findings.length})</span><span class="muted">Runner waste, aging PRs, and CI bottlenecks</span></summary>
      <div class="details-body stack-sm">
        <div class="table-shell" tabindex="0">
          <table class="matrix">
            <caption class="sr-only">Efficiency findings and bottlenecks</caption>
            <thead><tr><th scope="col">Scope</th><th scope="col">Category</th><th scope="col">Summary</th></tr></thead>
            <tbody>${findingRows || '<tr><td colspan="3" class="muted">No efficiency or waste findings reported.</td></tr>'}</tbody>
          </table>
        </div>
        ${truncatedNote}
      </div>
    </details>`;
}

function summarizeMainBranchHealth(allRows: readonly HealthMatrixRow[]): {
  readonly passingCount: number;
  readonly mainTone: string;
  readonly mainSub: string;
} {
  const redCount = allRows.filter((r) => r.mainRed).length;
  const uncheckedCount = allRows.filter((r) => !r.mainRed && r.mainBlindSpot).length;
  const passingCount = allRows.filter((r) => !r.mainRed && !r.mainBlindSpot).length;
  const mainTone = redCount > 0 ? "danger" : uncheckedCount > 0 ? "warn" : "ok";
  const mainSub =
    redCount > 0 && uncheckedCount > 0
      ? `${redCount} failing · ${uncheckedCount} unchecked`
      : redCount > 0
        ? `${redCount} currently failing`
        : uncheckedCount > 0
          ? `${uncheckedCount} unchecked (incomplete coverage)`
          : "All default branches green";
  return { passingCount, mainTone, mainSub };
}

function renderMatrixKpis(
  vm: Model,
  q: Query,
  allRows: readonly HealthMatrixRow[],
  facet: string,
): string {
  const { passingCount, mainTone, mainSub } = summarizeMainBranchHealth(allRows);
  const activeIncidents = countActiveIncidents(vm, q.repo);
  const spend = vm.spendBreakdown;
  const churn = vm.snapshot.bottlenecks.kpiRollup.workflowSkipRepeat;
  return `<section class="summary-row" aria-label="Fleet health summary">
    <a class="metric-card" href="${url(q, { filter: facet === "attention" ? "" : "attention", page: "1" })}" aria-current="${facet === "attention" ? "true" : "false"}">
      <span class="metric-label">Passing main</span>
      <strong class="metric-value ${mainTone}">${passingCount} / ${allRows.length}</strong>
      <span class="metric-sub">${esc(mainSub)}</span>
    </a>
    <a class="metric-card" href="${target(q, "incidents")}">
      <span class="metric-label">Active incidents</span>
      <strong class="metric-value ${activeIncidents > 0 ? "warn" : "ok"}">${activeIncidents}</strong>
      <span class="metric-sub">Open blast-radius queue</span>
    </a>
    <a class="metric-card" href="${target(q, "health-waste", { tab: "workflows" })}">
      <span class="metric-label">${q.repo ? "AI spend (fleet-wide)" : "AI spend (window)"}</span>
      <strong class="metric-value">${esc(formatCompactUsd(spend.totalCostUsd))}</strong>
      <span class="metric-sub">${esc(formatCompactUsd(spend.meteredCostUsd ?? spend.totalCostUsd))} metered · ${esc(formatCompactCount(spend.totalCacheCreationTokens))} cache write</span>
    </a>
    <a class="metric-card" href="${target(q, "health-waste", { tab: "collection" })}">
      <span class="metric-label">${q.repo ? "Skip / repeat (fleet-wide)" : "Skip / repeat churn"}</span>
      <strong class="metric-value">${esc(formatPercent(churn.skipRate))} / ${esc(formatPercent(churn.repeatRate))}</strong>
      <span class="metric-sub">${formatGroupedInt(churn.totalRuns)} observed workflow runs</span>
    </a>
  </section>`;
}

function renderMatrixToolbar(q: Query, allRows: readonly HealthMatrixRow[], facet: string): string {
  const pill = (key: string, label: string, n: number) =>
    `<a class="facet-btn" href="${url(q, { filter: key === "all" ? "" : key, page: "1", open: "" })}" aria-current="${facet === key ? "true" : "false"}">${esc(label)} <span class="tab-count">${n}</span></a>`;
  const sizeOpts = PAGE_SIZES.map(
    (sz) => `<option value="${sz}"${q.size === sz ? " selected" : ""}>${sz} / page</option>`,
  ).join("");
  return `<section class="toolbar-shell" aria-label="Filter repositories">
    <form class="filter-bar filters" method="get">
      ${hidden(q, ["q", "size", "page", "open"])}
      <label class="search">Search repositories<input class="field-input" name="q" type="search" maxlength="240" value="${esc(q.q)}" placeholder="Filter repositories by name or status…"></label>
      <label>Rows<select class="field-select" name="size">${sizeOpts}</select></label>
      <div class="filter-actions"><button class="btn btn-secondary">Apply</button>${q.q || facet !== "all" ? `<a href="${target(q, "health-waste")}">Reset</a>` : ""}</div>
    </form>
    <div class="facet-strip" role="group" aria-label="Filter by repository health">
      ${pill("all", "All", allRows.length)}
      ${pill("attention", "Attention", allRows.filter((r) => r.healthBucket === "attention").length)}
      ${pill("degraded", "Degraded", allRows.filter((r) => r.healthBucket === "degraded").length)}
      ${pill("healthy", "Healthy", allRows.filter((r) => r.healthBucket === "healthy").length)}
      ${pill("has-prs", "Open PRs", allRows.filter((r) => r.repo.prCount > 0).length)}
    </div>
  </section>`;
}

function renderMatrixTab(vm: Model, q: Query, hilEnabled: boolean): string {
  const redRepos = new Set(
    vm.snapshot.mainRedByRepo.filter((r) => r.currentlyRed).map((r) => r.repository),
  );
  const incompleteMain = new Set(
    vm.snapshot.bottlenecks.mainRedIncompleteRepos ?? vm.snapshot.bottlenecks.incompleteRepos ?? [],
  );
  const allRows = vm.snapshot.status.repositories
    .filter((r) => inScope(q, r.repository))
    .map((r) => classifyHealthMatrixRow(vm, r, redRepos, incompleteMain));
  const facet = ["all", "attention", "degraded", "healthy", "has-prs", "Open PRs"].includes(
    q.filter,
  )
    ? q.filter
    : "all";
  const activeSort = q.sort || "health";
  const filtered = allRows
    .filter((row) => matchesHealthMatrixFilter(row, facet, q.q))
    .sort((a, b) => compareHealthMatrixRows(a, b, activeSort));
  const size = Number(q.size);
  const pages = Math.max(1, Math.ceil(filtered.length / size));
  const page = Math.min(Math.max(1, Number(q.page)), pages);
  const slice = filtered.slice((page - 1) * size, page * size);
  const range = formatPaginationRange(
    (page - 1) * size + 1,
    Math.min(filtered.length, page * size),
    filtered.length,
  );
  const prev =
    page > 1
      ? `<a class="btn btn-secondary btn-sm" href="${url(q, { page: String(page - 1), open: "" })}">Previous</a>`
      : "";
  const next =
    page < pages
      ? `<a class="btn btn-secondary btn-sm" href="${url(q, { page: String(page + 1), open: "" })}">Next</a>`
      : "";
  const thead = `<tr>
    ${renderSortableTh({ q, label: "Repository", ascKey: "repo-asc", descKey: "repo-desc", defaultDir: "asc", activeSort })}
    ${renderSortableTh({ q, label: "Main branch", ascKey: "health-asc", descKey: "health", defaultDir: "desc", activeSort })}
    ${renderSortableTh({ q, label: "Open PRs", ascKey: "prs-asc", descKey: "prs-desc", defaultDir: "desc", activeSort, className: "num" })}
    ${renderSortableTh({ q, label: "Ready / Wait / Blocked", ascKey: "blocked-asc", descKey: "blocked-desc", defaultDir: "desc", activeSort, className: "num" })}
    ${renderSortableTh({ q, label: "Active / Limit", ascKey: "wip-asc", descKey: "wip-desc", defaultDir: "desc", activeSort, className: "num" })}
    ${renderSortableTh({ q, label: "Oldest PR", ascKey: "oldest-asc", descKey: "oldest-desc", defaultDir: "desc", activeSort, className: "num" })}
    <th scope="col" class="num">Ready issues</th>
    <th scope="col">Notes</th>
    <th scope="col" class="num col-actions">Actions</th>
  </tr>`;

  const tableHtml =
    filtered.length === 0
      ? `<p class="empty-state">No matching records. <a href="${target(q, "health-waste")}">Clear filters</a></p>`
      : `<div class="table-shell" tabindex="0" role="region" aria-label="Repository fleet matrix">
          <table class="matrix data-grid counts">
            <caption class="sr-only">Repository fleet health matrix</caption>
            <thead>${thead}</thead>
            <tbody>${slice.map((row) => renderMatrixRowHtml(vm, q, row)).join("")}</tbody>
          </table>
        </div>
        <div class="between paging"><span>Showing ${esc(range)}</span><div class="flex-row">${prev}<span class="muted">Page ${page} of ${pages}</span>${next}</div></div>`;

  return `${renderMatrixKpis(vm, q, allRows, facet)}${renderMatrixToolbar(q, allRows, facet)}${tableHtml}${renderEfficiencyDrilldowns(vm, q, hilEnabled)}`;
}

function renderSubSectionPills(
  q: Query,
  activeTab: string,
  entries: readonly (readonly [string, string])[],
  ariaLabel: string,
): string {
  const links = entries
    .map(
      ([id, label]) =>
        `<a class="facet-btn" href="${target(q, "health-waste", { tab: id })}" aria-current="${activeTab === id ? "true" : "false"}">${esc(label)}</a>`,
    )
    .join("");
  return `<nav class="facet-strip" aria-label="${esc(ariaLabel)}">${links}</nav>`;
}

function resolveHealthWasteSection(
  vm: Model,
  q: Query,
  tab: string,
  hilEnabled: boolean,
): { readonly topTab: string; readonly subPills: string; readonly body: string } {
  if (SPEND_TABS.has(tab)) {
    return {
      topTab: "workflows",
      subPills: renderSubSectionPills(
        q,
        tab,
        [
          ["workflows", "By workflow"],
          ["limits", "Turn limits"],
          ["models", "By model"],
          ["credentials", "By credential"],
        ],
        "Spend views",
      ),
      body: renderSpendContent(vm, { ...q, tab }),
    };
  }
  if (DELIVERY_TABS.has(tab)) {
    return {
      topTab: "targets",
      subPills: renderSubSectionPills(
        q,
        tab,
        [
          ["targets", "Exit targets"],
          ["activity", "Stage activity"],
          ["metrics", "KPI scorecard"],
          ["devex", "DevEx & outer loop"],
        ],
        "Delivery views",
      ),
      body: renderDeliveryContent(vm, { ...q, tab }),
    };
  }
  if (tab === "configuration") {
    return { topTab: "configuration", subPills: "", body: renderConfigContent(vm, q) };
  }
  if (DIAGNOSTICS_TABS.has(tab)) {
    return {
      topTab: "collection",
      subPills: renderSubSectionPills(
        q,
        tab,
        [
          ["collection", "Collection health"],
          ["traces", "Correlated traces"],
          ["worktrees", "Local worktrees"],
          ["sources", "Data sources"],
        ],
        "Diagnostics views",
      ),
      body: renderDiagnosticsContent(vm, { ...q, tab }),
    };
  }
  return { topTab: "matrix", subPills: "", body: renderMatrixTab(vm, q, hilEnabled) };
}

export function renderHealthWasteView(vm: Model, q: Query, hilEnabled = false): string {
  const tab = q.tab || "matrix";
  const { topTab, subPills, body } = resolveHealthWasteSection(vm, q, tab, hilEnabled);
  const tabBar = renderSubTabs("health-waste", topTab, q, {
    matrix: vm.snapshot.status.repositories.filter((r) => inScope(q, r.repository)).length,
  });
  const observed = renderTimeTag(vm.observedAt, "Not recorded");
  return `<div class="between section-head"><div><h1>Health &amp; Waste</h1><p class="muted">Fleet matrix, spend &amp; runner efficiency, delivery &amp; DevEx trends, configuration, and diagnostics · Observed ${observed}</p></div>${tabBar}</div>${subPills}${body}`;
}

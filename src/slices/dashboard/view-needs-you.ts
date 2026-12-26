import { formatCompactUsd, formatUsd, pluralize, renderTimeTag } from "./copy-vocabulary.ts";
import type { DashboardViewModel as Model } from "./dashboard-model.ts";
import { isCollectorInitializing } from "./formatters.ts";
import {
  createFacetControls,
  matchesSearch,
  paginate,
  renderSizeOptions,
  renderSortOptions,
} from "./hub-list.ts";
import { renderIcon } from "./icons.ts";
import { countActiveIncidents } from "./incidents-model.ts";
import {
  buildNeedsYouProjection,
  type NeedsYouItem,
  type NeedsYouProjectionView,
} from "./needs-you-model.ts";
import { hidden, type Query, rawUrl, target, url } from "./query.ts";
import { escapeHtml as esc, renderDodCard } from "./section-renderers.ts";
import { renderBadge, renderRowActionsCell, renderSortableTh } from "./ui-primitives.ts";

function filterNeedsYouItems(items: readonly NeedsYouItem[], search: string): NeedsYouItem[] {
  return items.filter((item) =>
    matchesSearch(search, [
      item.repository,
      item.shortRepo,
      `#${item.number}`,
      item.title,
      item.signalLabel,
      item.reason,
      ...item.labels,
    ]),
  );
}

function compareNeedsYou(a: NeedsYouItem, b: NeedsYouItem, sort: string): number {
  const ta = Date.parse(a.updatedAt) || 0;
  const tb = Date.parse(b.updatedAt) || 0;
  if (sort === "updated-desc") return tb - ta || a.id.localeCompare(b.id);
  if (sort === "updated-asc") return ta - tb || a.id.localeCompare(b.id);
  if (sort === "repo-asc") return a.shortRepo.localeCompare(b.shortRepo) || a.number - b.number;
  if (sort === "repo-desc") return b.shortRepo.localeCompare(a.shortRepo) || b.number - a.number;
  if (sort === "title-asc") return a.title.localeCompare(b.title);
  if (sort === "title-desc") return b.title.localeCompare(a.title);
  if (sort === "priority-asc") return b.priorityRank - a.priorityRank || ta - tb;
  return a.priorityRank - b.priorityRank || tb - ta || a.id.localeCompare(b.id);
}

function renderCoveragePopover(proj: NeedsYouProjectionView): string {
  const activeHtml = proj.activeSignals
    .map(
      (s) =>
        `<div class="cov-card"><div class="cov-card-head"><span class="cov-card-title">${esc(s.label)}</span>${renderBadge(`${s.count} active`, s.tone)}</div><span class="cov-card-desc">${esc(s.detail)}</span></div>`,
    )
    .join("");
  const gateChips =
    proj.discoveredGateLabels.length > 0
      ? proj.discoveredGateLabels
          .map((label) => `<span class="meta-chip">${esc(label)}</span>`)
          .join("")
      : '<span class="muted">No human-gate labels active on open items.</span>';
  const uncollectedHtml =
    proj.uncollectedSignals.length > 0
      ? proj.uncollectedSignals
          .map(
            (u) =>
              `<div class="cov-card"><div class="cov-card-head"><span class="cov-card-title">${esc(u.label)}</span>${renderBadge(`${u.count} repos`, u.tone)}</div><span class="cov-card-desc">${esc(u.detail)}</span></div>`,
          )
          .join("")
      : '<p class="muted">All monitored signals are active in this snapshot.</p>';

  return `<div id="coverage-popover" class="popover coverage-pop" data-popover role="dialog" aria-labelledby="cov-pop-title" hidden>
    <div class="between"><p class="pop-title" id="cov-pop-title">Signal coverage</p><small>${proj.activeSignals.length} active feeds</small></div>
    <div class="pop-section"><span class="pop-label">Active in snapshot</span><div class="cov-list">${activeHtml}</div></div>
    <div class="pop-section"><span class="pop-label">Active human-gate labels (${proj.discoveredGateLabels.length})</span><div class="chip-group">${gateChips}</div></div>
    <div class="pop-section"><span class="pop-label">Collector coverage notes</span><div class="cov-list">${uncollectedHtml}</div></div>
  </div>`;
}

function renderSummaryCards(q: Query, proj: NeedsYouProjectionView, facet: string): string {
  const c = proj.counts;
  const { card } = createFacetControls(q, facet, "actionable");
  return `<section class="summary-row" aria-label="Needs You summary">
    ${card("actionable", "Waiting on you", c.actionable, c.actionable > 0 ? "warn" : "ok", `Excludes ${pluralize(proj.excludedDraftCount, "draft")}`)}
    ${card("decision", "Decisions & human gates", c.decision, c.decision > 0 ? "warn" : "", "Owner gates, labels & checkpoints")}
    ${card("review-response", "Review requests & threads", c["review-response"], c["review-response"] > 0 ? "warn" : "", "Direct reviews & open comments")}
    ${card("ready-approval", "Ready to approve", c["ready-approval"], c["ready-approval"] > 0 ? "ok" : "", "All required checks passing")}
  </section>`;
}

function renderItemRow(q: Query, item: NeedsYouItem): string {
  const selected = q.open === item.id;
  const openHref = url(q, { open: selected ? "" : item.id });
  const inspectHrefEsc = url(q, { open: item.id });
  const inspectRawHref = rawUrl(q, { open: item.id });
  const repoHref = url(q, { repo: item.repository, page: "1", open: "" });
  const chips = item.labels
    .slice(0, 4)
    .map((l) => `<span class="meta-chip">${esc(l)}</span>`)
    .join("");
  const numTag = item.entityKind === "issue" ? `Issue #${item.number}` : `#${item.number}`;
  const prAttrs =
    item.entityKind === "pr"
      ? ` data-pr-item data-pr-label="${esc(`${item.shortRepo} #${item.number} ${item.title}`)}" data-pr-href="${inspectHrefEsc}"`
      : "";
  const actionsHtml = renderRowActionsCell({
    itemId: item.id,
    kind: "item",
    title: item.title,
    repository: item.repository,
    shortRepo: item.shortRepo,
    refLabel: `${item.repository}#${item.number}`,
    inspectHref: inspectRawHref,
    externalUrl: item.url,
    runId: item.runId,
  });

  return `<tr${selected ? ' class="chosen" aria-selected="true"' : ' aria-selected="false"'} data-row-id="${esc(item.id)}" data-row-expand-href="${openHref}"${prAttrs}>
    <th scope="row" class="repo-cell">
      <div class="repo-cell-inner">
        <a class="repo-badge" href="${repoHref}" title="Filter to ${esc(item.repository)}">${esc(item.shortRepo)}</a>
        <span class="pr-num">${esc(numTag)}</span>
      </div>
    </th>
    <td class="item-cell" data-label="Pull request / Issue">
      <a class="item-title-link" href="${openHref}">${esc(item.title)}</a>
      ${chips ? `<div class="item-meta-line">${chips}</div>` : ""}
    </td>
    <td class="signal-cell" data-label="Signal">
      <div class="signal-cell-inner">
        ${renderBadge(item.signalLabel, item.signalTone)}
        <span class="signal-reason">${esc(item.reason)}</span>
      </div>
    </td>
    <td class="age-cell" data-label="Updated">${renderTimeTag(item.updatedAt, "Not reported")}</td>
    <td class="col-actions" data-label="Actions">${actionsHtml}</td>
  </tr>`;
}

function renderGridTable(
  q: Query,
  items: readonly NeedsYouItem[],
  caption: string,
  activeSort: string,
): string {
  const thead = `<tr>
    ${renderSortableTh({ q, label: "Repository", ascKey: "repo-asc", descKey: "repo-desc", defaultDir: "asc", activeSort })}
    ${renderSortableTh({ q, label: "Pull request / Issue", ascKey: "title-asc", descKey: "title-desc", defaultDir: "asc", activeSort })}
    ${renderSortableTh({ q, label: "Signal & reason", ascKey: "priority-asc", descKey: "priority", defaultDir: "desc", activeSort })}
    ${renderSortableTh({ q, label: "Updated", ascKey: "updated-asc", descKey: "updated-desc", defaultDir: "desc", activeSort })}
    <th scope="col" class="num col-actions">Actions</th>
  </tr>`;
  return `<div class="table-shell" tabindex="0" role="region" aria-label="${esc(caption)}">
    <table class="matrix data-grid">
      <caption class="sr-only">${esc(caption)}</caption>
      <thead>${thead}</thead>
      <tbody>${items.map((item) => renderItemRow(q, item)).join("")}</tbody>
    </table>
  </div>`;
}

function renderGroupedTables(
  q: Query,
  items: readonly NeedsYouItem[],
  allFiltered: readonly NeedsYouItem[],
  activeSort: string,
): string {
  const groups: readonly (readonly [NeedsYouItem["category"], string])[] = [
    ["decision", "Decisions & human gates"],
    ["review-response", "Review requests & threads"],
    ["ready-approval", "Ready to approve & merge"],
    ["drafts", "Draft pull requests"],
  ];
  return groups
    .map(([category, heading]) => {
      const list = items.filter((i) => i.category === category);
      if (list.length === 0) return "";
      const total = allFiltered.filter((i) => i.category === category).length;
      const countLabel = list.length < total ? `${list.length} of ${total}` : `${total}`;
      return `<section class="stack-sm"><h2 class="group-title">${esc(heading)} (${countLabel})</h2>${renderGridTable(q, list, heading, activeSort)}</section>`;
    })
    .filter(Boolean)
    .join("");
}

function renderToolbar(q: Query, proj: NeedsYouProjectionView, facet: string): string {
  const c = proj.counts;
  const { pill } = createFacetControls(q, facet, "actionable");
  const sortChoices: readonly (readonly [string, string])[] = [
    ["", "Sort: Priority (highest)"],
    ["priority-asc", "Sort: Priority (lowest)"],
    ["updated-desc", "Sort: Newest updated"],
    ["updated-asc", "Sort: Oldest updated"],
    ["repo-asc", "Sort: Repository (A-Z)"],
    ["repo-desc", "Sort: Repository (Z-A)"],
    ["title-asc", "Sort: Title (A-Z)"],
    ["title-desc", "Sort: Title (Z-A)"],
  ];
  const selectedSort = q.sort === "priority" ? "" : q.sort;
  const hasFilters = Boolean(q.q || facet !== "actionable" || q.sort);

  return `<section class="toolbar-shell" aria-label="Filter and sort Needs You">
    <form class="filter-bar filters" method="get">
      ${hidden(q, ["q", "sort", "size", "page", "open"])}
      <label class="search">Search items<input class="field-input" name="q" type="search" maxlength="240" value="${esc(q.q)}" placeholder="Filter by repo, #PR, title, label, or reason…"></label>
      <label>Order<select class="field-select" name="sort">${renderSortOptions(sortChoices, selectedSort)}</select></label>
      <label>Rows<select class="field-select" name="size">${renderSizeOptions(q)}</select></label>
      <div class="filter-actions">
        <button class="btn btn-secondary">Apply</button>
        ${hasFilters ? `<a href="${target(q, "needs-you")}">Reset</a>` : ""}
      </div>
    </form>
    <div class="between">
      <div class="facet-strip" role="group" aria-label="Filter by attention category">
        ${pill("actionable", "All actionable", c.actionable)}
        ${pill("decision", "Decisions", c.decision)}
        ${pill("review-response", "Reviews", c["review-response"])}
        ${pill("ready-approval", "Ready", c["ready-approval"])}
        ${pill("drafts", "Drafts", c.drafts)}
      </div>
      <div class="seg-inline" role="group" aria-label="List layout">
        <a class="seg-inline-btn" href="${url(q, { layout: "grid" })}" aria-current="${q.layout === "grid" ? "true" : "false"}">Grid</a>
        <a class="seg-inline-btn" href="${url(q, { layout: "grouped" })}" aria-current="${q.layout === "grouped" ? "true" : "false"}">Grouped</a>
      </div>
    </div>
  </section>`;
}

function renderVerificationSummaryDisclosure(vm: Model, q: Query): string {
  const score = vm.dodScorecard;
  const spend = vm.spendBreakdown;
  const waste = vm.wasteSummary;
  const metered = spend.meteredCostUsd ?? spend.totalCostUsd;
  const oauth = spend.subscriptionIncludedCostUsd ?? 0;
  const dodCards = score.items
    .map((item) =>
      renderDodCard(item, `${target(q, "system", { tab: "targets" })}#dod-${esc(item.id)}`),
    )
    .join("");
  return `<details class="calm-details">
    <summary>
      <span>Delivery targets &amp; spend snapshot</span>
      <span class="muted">Pass: ${score.passedCount}/${score.totalCount} · Fail: ${score.failedCount} · Pending: ${score.pendingCount} · ${esc(formatCompactUsd(spend.totalCostUsd))}</span>
    </summary>
    <div class="details-body stack-md">
      <div class="stack-sm" data-section="dod-scorecard">
        <div class="between">
          <div class="badge-strip">
            ${renderBadge(`Pass: ${score.passedCount}/${score.totalCount}`, score.passedCount > 0 ? "ok" : "neutral")}
            ${renderBadge(`Fail: ${score.failedCount}`, score.failedCount > 0 ? "danger" : "neutral")}
            ${renderBadge(`Pending: ${score.pendingCount}`, "neutral")}
          </div>
          <a href="${target(q, "system", { tab: "targets" })}">Open Delivery &amp; DevEx <span class="glyph-arrow" aria-hidden="true">→</span></a>
        </div>
        <div class="cards-grid-6">${dodCards}</div>
      </div>
      <div class="between" data-section="spend-waste">
        <div class="badge-strip">
          <span class="badge badge-neutral" title="${esc(formatUsd(spend.totalCostUsd))}">Total: ${esc(formatCompactUsd(spend.totalCostUsd))}</span>
          <span class="badge badge-neutral" title="${esc(formatUsd(metered))}">Metered: ${esc(formatCompactUsd(metered))}</span>
          <span class="badge badge-ok" title="${esc(formatUsd(oauth))}">OAuth Subscription: ${esc(formatCompactUsd(oauth))}</span>
          <span class="badge badge-${waste.maxTurnsCount > 0 ? "warn" : "ok"}">Turn limits: ${waste.maxTurnsCount}</span>
        </div>
        <a href="${target(q, "system", { tab: "workflows" })}">Inspect Spend &amp; Waste <span class="glyph-arrow" aria-hidden="true">→</span></a>
      </div>
    </div>
  </details>`;
}

function renderColdStartState(vm: Model, q: Query): string {
  const initializing = isCollectorInitializing(vm.snapshot.collector);
  const heading = initializing ? "Starting first collection cycle" : "No repository data yet";
  const body = initializing
    ? "Discovering monitored repositories and pull request status. This page advances automatically once cycle #1 completes."
    : "Start the console with --demo for fixture data, or configure --org / --repo and GH_TOKEN for live polling.";
  return `<div class="section-head"><div><h1>Needs You</h1><p class="muted">Waiting for initial repository snapshot</p></div></div>
    <div class="card stack-sm"><h2>${heading}</h2><p class="prose">${body}</p><div class="flex-row"><a class="btn btn-secondary btn-sm" href="${target(q, "system", { tab: "collection" })}">Check collection status</a></div></div>
    ${renderVerificationSummaryDisclosure(vm, q)}`;
}

function summarizeOverviewMain(vm: Model) {
  const repos = vm.snapshot.status.repositories;
  const red = new Set(
    vm.snapshot.mainRedByRepo.filter((r) => r.currentlyRed).map((r) => r.repository),
  );
  const inc = new Set(
    vm.snapshot.bottlenecks.mainRedIncompleteRepos ?? vm.snapshot.bottlenecks.incompleteRepos ?? [],
  );
  const redCount = repos.filter((r) => red.has(r.repository)).length;
  const uncheckedCount = repos.filter(
    (r) => !red.has(r.repository) && (r.stale || inc.has(r.repository)),
  ).length;
  const passingCount = repos.length - redCount - uncheckedCount;
  const tone = redCount > 0 ? "danger" : uncheckedCount > 0 ? "warn" : "ok";
  const sub =
    redCount > 0 && uncheckedCount > 0
      ? `${redCount} failing · ${uncheckedCount} unchecked`
      : redCount > 0
        ? `${redCount} currently failing`
        : uncheckedCount > 0
          ? `${uncheckedCount} unchecked (incomplete coverage)`
          : "All default branches green";
  return { total: repos.length, passingCount, uncheckedCount, tone, sub };
}

function renderFleetOverviewStrip(vm: Model, q: Query): string {
  const main = summarizeOverviewMain(vm);
  const incidents = countActiveIncidents(vm, q.repo);
  const score = vm.dodScorecard;
  const spend = vm.spendBreakdown;
  const unchTag = main.uncheckedCount > 0 ? ` (${main.uncheckedCount} unchecked)` : "";
  return `<details id="fleet-overview-strip" class="calm-details overview-strip">
    <summary>
      <span>Fleet overview strip</span>
      <span class="muted tnum">${main.passingCount}/${main.total} main passing${unchTag} · ${incidents} incidents · ${score.passedCount}/${score.totalCount} targets · ${esc(formatCompactUsd(spend.totalCostUsd))}</span>
    </summary>
    <div class="details-body overview-strip-grid">
      <a class="metric-card" href="${target(q, "system", { tab: "main" })}">
        <span class="metric-label">Main branches</span>
        <strong class="metric-value ${main.tone}">${main.passingCount} / ${main.total}</strong>
        <span class="metric-sub">${esc(main.sub)}</span>
      </a>
      <a class="metric-card" href="${target(q, "system", { tab: "incidents" })}">
        <span class="metric-label">Active incidents</span>
        <strong class="metric-value ${incidents > 0 ? "danger" : "ok"}">${incidents}</strong>
        <span class="metric-sub">Open blast-radius queue</span>
      </a>
      <a class="metric-card" href="${target(q, "system", { tab: "targets" })}">
        <span class="metric-label">Delivery &amp; traces</span>
        <strong class="metric-value">${score.passedCount} / ${score.totalCount}</strong>
        <span class="metric-sub">Exit targets · View traces</span>
      </a>
      <a class="metric-card" href="${target(q, "system", { tab: "workflows" })}">
        <span class="metric-label">AI spend (window)</span>
        <strong class="metric-value">${esc(formatCompactUsd(spend.totalCostUsd))}</strong>
        <span class="metric-sub">${esc(formatCompactUsd(spend.meteredCostUsd ?? spend.totalCostUsd))} metered</span>
      </a>
    </div>
  </details>`;
}

export function renderNeedsYouView(vm: Model, q: Query): string {
  if (vm.snapshot.status.repositories.length === 0) {
    return renderColdStartState(vm, q);
  }
  const proj = buildNeedsYouProjection(vm, q);
  const facet = Object.hasOwn(proj.counts, q.filter) ? q.filter : "actionable";
  const activeSort = q.sort || "priority";
  const pool =
    facet === "drafts"
      ? proj.drafts
      : facet === "actionable"
        ? proj.actionable
        : proj.actionable.filter((i) => i.category === facet);
  const filtered = filterNeedsYouItems(pool, q.q).sort((a, b) => compareNeedsYou(a, b, activeSort));
  const { slice, pager } = paginate(q, filtered);
  const scopeLabel = q.repo || pluralize(proj.repoCount, "repository", "repositories");

  const listHtml =
    filtered.length === 0
      ? q.q || facet !== "actionable"
        ? `<div class="empty-state stack-sm"><h2>No items match the current filters.</h2><p class="muted">Reset search or category filters to view all items waiting on you.</p><div class="flex-row"><a class="btn btn-primary btn-sm" href="${target(q, "needs-you")}">Reset filters</a></div></div>`
        : `<div class="empty-state stack-sm"><h2>Nothing waiting on you right now.</h2><p class="muted">All monitored pull requests and issues are moving cleanly. Check Runs, System, or start a terminal session.</p><div class="flex-row"><a class="btn btn-primary btn-sm" href="${target(q, "sessions")}">Open Sessions</a><a class="btn btn-secondary btn-sm" href="${target(q, "system")}">View System</a></div></div>`
      : `${q.layout === "grouped" ? renderGroupedTables(q, slice, filtered, activeSort) : renderGridTable(q, slice, "Needs You queue", activeSort)}${pager}`;

  const sortedDrafts = [...proj.drafts].sort((a, b) => compareNeedsYou(a, b, activeSort));
  const draftsDisclosure =
    facet !== "drafts" && sortedDrafts.length > 0
      ? `<details class="calm-details"><summary><span>Draft pull requests (${sortedDrafts.length})</span><span class="muted">Not counted as blockers</span></summary><div class="details-body">${renderGridTable(q, sortedDrafts, "Draft pull requests", activeSort)}</div></details>`
      : "";

  const observed = renderTimeTag(vm.observedAt, "Not recorded");
  return `<div class="section-head">
      <div>
        <h1>Needs You</h1>
        <p class="muted">${pluralize(proj.counts.actionable, "actionable item")} across ${esc(scopeLabel)} · Observed ${observed}</p>
      </div>
      <div class="flex-row">
        <button type="button" id="new-issue-btn" class="btn btn-primary btn-sm" data-new-issue-trigger data-issue-repo="${esc(q.repo)}">+ New issue</button>
        <button type="button" id="browse-issues-btn" class="btn btn-secondary btn-sm" data-browse-issues-trigger data-issue-repo="${esc(q.repo)}">Browse issues</button>
        <div class="popover-anchor">
          <button type="button" id="open-coverage-btn" class="btn btn-secondary btn-sm" data-popover-trigger="coverage-popover" aria-expanded="false" aria-controls="coverage-popover">
            ${renderIcon("radar", { size: 14 })}
            <span>Signal coverage (${proj.activeSignals.length} active)</span>
          </button>
          ${renderCoveragePopover(proj)}
        </div>
      </div>
    </div>
    ${renderFleetOverviewStrip(vm, q)}
    ${renderSummaryCards(q, proj, facet)}
    ${renderToolbar(q, proj, facet)}
    ${listHtml}
    ${draftsDisclosure}
    ${renderVerificationSummaryDisclosure(vm, q)}`;
}

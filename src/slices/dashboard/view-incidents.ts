import {
  mainBranch,
  renderPullsQuickFilters,
  renderPullsTabViz,
  slowChecks,
} from "./checks-view.ts";
import { pluralize, renderTimeTag } from "./copy-vocabulary.ts";
import type { DashboardViewModel as Model } from "./dashboard-model.ts";
import { inScope } from "./evidence.ts";
import {
  createFacetControls,
  matchesSearch,
  paginate,
  renderSizeOptions,
  renderSortOptions,
} from "./hub-list.ts";
import {
  buildIncidentsProjection,
  type IncidentItem,
  type IncidentsProjectionView,
  selectIncidentPool,
} from "./incidents-model.ts";
import { hidden, type Query, rawUrl, target, url } from "./query.ts";
import { renderListing } from "./records.ts";
import type { RenderExtras } from "./registry-types.ts";
import { escapeHtml as esc } from "./section-renderers.ts";
import { renderBadge, renderRowActionsCell, renderSortableTh } from "./ui-primitives.ts";
import { alerts, alertsFor, pulls } from "./work.ts";

function filterIncidents(items: readonly IncidentItem[], search: string): IncidentItem[] {
  return items.filter((item) =>
    matchesSearch(search, [
      item.repository,
      item.shortRepo,
      item.number ? `#${item.number}` : "",
      item.title,
      item.badgeLabel,
      item.summary,
      ...item.reasons,
    ]),
  );
}

function compareIncidents(a: IncidentItem, b: IncidentItem, sort: string): number {
  const ta = Date.parse(a.updatedAt) || 0;
  const tb = Date.parse(b.updatedAt) || 0;
  if (sort === "updated-desc") return tb - ta || a.id.localeCompare(b.id);
  if (sort === "updated-asc") return ta - tb || a.id.localeCompare(b.id);
  if (sort === "repo-asc")
    return a.shortRepo.localeCompare(b.shortRepo) || a.id.localeCompare(b.id);
  if (sort === "repo-desc")
    return b.shortRepo.localeCompare(a.shortRepo) || b.id.localeCompare(a.id);
  if (sort === "title-asc") return a.title.localeCompare(b.title);
  if (sort === "title-desc") return b.title.localeCompare(a.title);
  if (sort === "severity-asc") return b.severityRank - a.severityRank || ta - tb;
  return a.severityRank - b.severityRank || tb - ta || a.id.localeCompare(b.id);
}

function renderSummaryCards(q: Query, proj: IncidentsProjectionView, facet: string): string {
  const c = proj.counts;
  const { card } = createFacetControls(q, facet, "active");
  return `<section class="summary-row" aria-label="Incidents summary">
    ${card("active", "Active incidents", c.active, c.active > 0 ? "danger" : "ok", `${c.recovered} recently recovered main`)}
    ${card("critical", "Broken main & post-merge", c.critical, c.critical > 0 ? "danger" : "ok", `${c["main-broken"]} red main · ${c["post-merge"]} post-merge`)}
    ${card("pr-blockers", "WIP & PR blockers", c["pr-blockers"], c["pr-blockers"] > 0 ? "warn" : "", `${c.conflicts} conflicts · ${c.ci} CI · ${c["wip-cap"]} WIP cap`)}
    ${card("local-harness", "Harness & worktrees", c["local-harness"], c["local-harness"] > 0 ? "warn" : "", `${c.harness} clusters · ${c.worktree} worktrees`)}
  </section>`;
}

function renderIncidentRow(q: Query, item: IncidentItem): string {
  const selected = q.open === item.id;
  const openHref = url(q, { open: selected ? "" : item.id });
  const inspectRawHref = rawUrl(q, { open: item.id });
  const repoHtml = item.repository
    ? `<a class="repo-badge" href="${url(q, { repo: item.repository, page: "1", open: "" })}" title="Filter to ${esc(item.repository)}">${esc(item.shortRepo)}</a>`
    : `<span class="repo-badge">${esc(item.shortRepo)}</span>`;
  const numTag = item.number ? `<span class="pr-num">#${item.number}</span>` : "";
  const actionsHtml = renderRowActionsCell({
    itemId: item.id,
    kind: "item",
    title: item.title,
    repository: item.repository,
    shortRepo: item.shortRepo,
    refLabel: item.number ? `${item.repository}#${item.number}` : item.repository || item.title,
    inspectHref: inspectRawHref,
    externalUrl: item.url,
    runId: item.runId,
  });

  return `<tr${selected ? ' class="chosen" aria-selected="true"' : ' aria-selected="false"'} data-row-id="${esc(item.id)}" data-row-expand-href="${openHref}">
    <th scope="row" class="repo-cell"><div class="repo-cell-inner">${repoHtml}${numTag}</div></th>
    <td class="item-cell" data-label="Incident"><a class="item-title-link" href="${openHref}">${esc(item.title)}</a></td>
    <td class="signal-cell" data-label="Failure & root cause">
      <div class="signal-cell-inner">
        ${renderBadge(item.badgeLabel, item.badgeTone)}
        <span class="signal-reason">${esc(item.summary)}</span>
      </div>
    </td>
    <td class="age-cell" data-label="Updated">${renderTimeTag(item.updatedAt, "Not reported")}</td>
    <td class="col-actions" data-label="Actions">${actionsHtml}</td>
  </tr>`;
}

function renderIncidentToolbar(q: Query, proj: IncidentsProjectionView, facet: string): string {
  const c = proj.counts;
  const { pill } = createFacetControls(q, facet, "active");
  const sortChoices: readonly (readonly [string, string])[] = [
    ["", "Sort: Blast radius (highest)"],
    ["severity-asc", "Sort: Blast radius (lowest)"],
    ["updated-desc", "Sort: Newest updated"],
    ["updated-asc", "Sort: Oldest updated"],
    ["repo-asc", "Sort: Repository (A-Z)"],
    ["repo-desc", "Sort: Repository (Z-A)"],
    ["title-asc", "Sort: Title (A-Z)"],
    ["title-desc", "Sort: Title (Z-A)"],
  ];
  const selectedSort = q.sort === "severity" ? "" : q.sort;
  const hasFilters = Boolean(q.q || facet !== "active" || q.sort);

  return `<section class="toolbar-shell" aria-label="Filter and sort incidents">
    <form class="filter-bar filters" method="get">
      ${hidden(q, ["q", "sort", "size", "page", "open"])}
      <label class="search">Search incidents<input class="field-input" name="q" type="search" maxlength="240" value="${esc(q.q)}" placeholder="Filter by repo, #PR, check, or error…"></label>
      <label>Order<select class="field-select" name="sort">${renderSortOptions(sortChoices, selectedSort)}</select></label>
      <label>Rows<select class="field-select" name="size">${renderSizeOptions(q)}</select></label>
      <div class="filter-actions">
        <button class="btn btn-secondary">Apply</button>
        ${hasFilters ? `<a href="${target(q, "system", { tab: "incidents" })}">Reset</a>` : ""}
      </div>
    </form>
    <div class="facet-strip" role="group" aria-label="Filter by incident category">
      ${pill("active", "All active", c.active)}
      ${pill("critical", "Broken main & post-merge", c.critical)}
      ${pill("wip-cap", "WIP saturated", c["wip-cap"])}
      ${pill("conflicts", "Merge conflicts", c.conflicts)}
      ${pill("ci", "CI failures", c.ci)}
      ${pill("harness", "Harness clusters", c.harness)}
      ${pill("worktree", "Worktrees", c.worktree)}
      ${c.recovered > 0 ? pill("recovered", "Recovered main", c.recovered) : ""}
    </div>
  </section>`;
}

function renderActiveIncidentsTab(q: Query, proj: IncidentsProjectionView): string {
  const facet = Object.hasOwn(proj.counts, q.filter) ? q.filter : "active";
  const activeSort = q.sort || "severity";
  const filtered = filterIncidents(selectIncidentPool(proj, facet), q.q).sort((a, b) =>
    compareIncidents(a, b, activeSort),
  );
  const { slice, pager } = paginate(q, filtered);

  const thead = `<tr>
    ${renderSortableTh({ q, label: "Repository", ascKey: "repo-asc", descKey: "repo-desc", defaultDir: "asc", activeSort })}
    ${renderSortableTh({ q, label: "Incident / Pull request", ascKey: "title-asc", descKey: "title-desc", defaultDir: "asc", activeSort })}
    ${renderSortableTh({ q, label: "Failure & root cause", ascKey: "severity-asc", descKey: "severity", defaultDir: "desc", activeSort })}
    ${renderSortableTh({ q, label: "Updated", ascKey: "updated-asc", descKey: "updated-desc", defaultDir: "desc", activeSort })}
    <th scope="col" class="num col-actions">Actions</th>
  </tr>`;

  const body =
    filtered.length === 0
      ? q.q || facet !== "active"
        ? `<div class="empty-state stack-sm"><h2>No incidents match these filters.</h2><p class="muted">Reset your search or category selection to inspect all active incidents.</p><div class="flex-row"><a class="btn btn-primary btn-sm" href="${target(q, "system", { tab: "incidents" })}">Reset filters</a></div></div>`
        : `<div class="empty-state stack-sm"><h2>No active incidents.</h2><p class="muted">All main branches are passing and no pull requests, harness runs, or worktrees require remediation.</p></div>`
      : `<div class="table-shell" tabindex="0" role="region" aria-label="Active incidents">
          <table class="matrix data-grid">
            <caption class="sr-only">Active incidents ordered by blast radius</caption>
            <thead>${thead}</thead>
            <tbody>${slice.map((item) => renderIncidentRow(q, item)).join("")}</tbody>
          </table>
        </div>
        ${pager}`;

  return `${renderSummaryCards(q, proj, facet)}${renderIncidentToolbar(q, proj, facet)}${body}`;
}

export function renderIncidentsView(vm: Model, q: Query, extras: RenderExtras = {}): string {
  const activeTab = q.tab || "active";
  const proj = buildIncidentsProjection(vm, q);
  const scopedPrs = vm.snapshot.status.repositories
    .filter((r) => inScope(q, r.repository))
    .reduce((sum, r) => sum + r.prCount, 0);
  const scopedAlerts = alertsFor(vm, q);
  const subEntries: readonly (readonly [string, string, number | undefined])[] = [
    ["incidents", "Active incidents", proj.counts.active],
    ["pulls", "Pull requests", scopedPrs],
    ["alerts", "Alerts", scopedAlerts.length],
    ["slow", "Slow checks", undefined],
    ["main", "Main branch", undefined],
  ];
  const currentPill = activeTab === "active" ? "incidents" : activeTab;
  const tabBar = `<nav class="facet-strip" aria-label="Incident views">${subEntries
    .map(
      ([id, label, count]) =>
        `<a class="facet-btn" href="${target(q, "system", { tab: id })}" aria-current="${currentPill === id ? "true" : "false"}">${esc(label)}${typeof count === "number" ? ` <span class="tab-count">${count}</span>` : ""}</a>`,
    )
    .join("")}</nav>`;

  let content: string;
  if (activeTab === "active" || activeTab === "incidents") {
    content = renderActiveIncidentsTab(q, proj);
  } else {
    const listing =
      activeTab === "alerts"
        ? alerts(vm, q)
        : activeTab === "slow"
          ? slowChecks(vm, q)
          : activeTab === "main"
            ? mainBranch(vm, q)
            : pulls(vm, q, Boolean(extras.hilEnabled));
    const quickFilters = renderPullsQuickFilters(q, activeTab);
    const viz = renderPullsTabViz(
      vm,
      q,
      activeTab,
      scopedAlerts.map((a) => a.severity),
    );
    content = `${quickFilters}${viz}${renderListing(q, listing)}`;
  }

  return `<div class="between section-head"><div><h2>Incidents</h2><p class="muted">Blast-radius triage for broken main branches, post-merge failures, WIP saturation, blocked PRs, harness clusters, and worktrees · ${pluralize(proj.counts.active, "active incident")}</p></div>${tabBar}</div>${content}`;
}

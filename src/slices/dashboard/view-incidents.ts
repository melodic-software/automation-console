import {
  mainBranch,
  renderPullsQuickFilters,
  renderPullsTabViz,
  slowChecks,
} from "./checks-view.ts";
import { formatPaginationRange, pluralize, renderTimeTag } from "./copy-vocabulary.ts";
import type { DashboardViewModel as Model } from "./dashboard-model.ts";
import { inScope } from "./evidence.ts";
import {
  buildIncidentsProjection,
  type IncidentItem,
  type IncidentsProjectionView,
} from "./incidents-model.ts";
import { hidden, PAGE_SIZES, type Query, rawUrl, target, url } from "./query.ts";
import { renderListing } from "./records.ts";
import type { RenderExtras } from "./registry-types.ts";
import { escapeHtml as esc } from "./section-renderers.ts";
import {
  renderBadge,
  renderRowActionsCell,
  renderSortableTh,
  renderSubTabs,
} from "./ui-primitives.ts";
import { alerts, alertsFor, pulls } from "./work.ts";

const VALID_FACETS = new Set([
  "active",
  "critical",
  "pr-blockers",
  "local-harness",
  "main-broken",
  "post-merge",
  "wip-cap",
  "conflicts",
  "ci",
  "harness",
  "worktree",
  "dossier",
  "recovered",
]);

function resolveFacet(raw: string): string {
  return VALID_FACETS.has(raw) ? raw : "active";
}

function selectIncidentPool(proj: IncidentsProjectionView, facet: string): readonly IncidentItem[] {
  if (facet === "active") return proj.active;
  if (facet === "recovered") return proj.recovered;
  if (facet === "critical") {
    return proj.active.filter((i) => i.kind === "main-broken" || i.kind === "post-merge");
  }
  if (facet === "pr-blockers") {
    return proj.active.filter(
      (i) => i.kind === "wip-cap" || i.kind === "conflicts" || i.kind === "ci",
    );
  }
  if (facet === "local-harness") {
    return proj.active.filter(
      (i) => i.kind === "harness" || i.kind === "worktree" || i.kind === "dossier",
    );
  }
  return proj.active.filter((i) => i.kind === facet);
}

function filterIncidents(items: readonly IncidentItem[], search: string): IncidentItem[] {
  const tokens = search.trim().toLowerCase().split(/\s+/u).filter(Boolean);
  if (tokens.length === 0) return [...items];
  return items.filter((item) => {
    const hay = [
      item.repository,
      item.shortRepo,
      item.number ? `#${item.number}` : "",
      item.title,
      item.badgeLabel,
      item.summary,
      ...item.reasons,
    ]
      .join(" ")
      .toLowerCase();
    return tokens.every((tok) => hay.includes(tok));
  });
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
  const card = (key: string, label: string, value: number, tone: string, sub: string): string => {
    const active = facet === key;
    const href = url(q, { filter: key === "active" ? "" : key, page: "1", open: "" });
    return `<a class="metric-card" href="${href}" aria-current="${active ? "true" : "false"}"><span class="metric-label">${esc(label)}</span><strong class="metric-value ${tone}">${value}</strong><span class="metric-sub">${esc(sub)}</span></a>`;
  };
  return `<section class="summary-row" aria-label="Incidents summary">
    ${card("active", "Active incidents", c.active, c.active > 0 ? "danger" : "ok", `${c.recovered} recently recovered main`)}
    ${card("critical", "Broken main & post-merge", c.critical, c.critical > 0 ? "danger" : "ok", `${c["main-broken"]} red main · ${c["post-merge"]} post-merge`)}
    ${card("pr-blockers", "WIP & PR blockers", c["pr-blockers"], c["pr-blockers"] > 0 ? "warn" : "", `${c.conflicts} conflicts · ${c.ci} CI · ${c["wip-cap"]} WIP cap`)}
    ${card("local-harness", "Harness & worktrees", c["local-harness"], c["local-harness"] > 0 ? "warn" : "", `${c.harness} clusters · ${c.worktree} worktrees · ${c.dossier} dossiers`)}
  </section>`;
}

function renderIncidentRow(q: Query, item: IncidentItem): string {
  const selected = q.open === item.id;
  const openPatch = { open: selected ? "" : item.id };
  const openHref = url(q, openPatch);
  const rawOpenHref = rawUrl(q, openPatch);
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
    inspectHref: rawOpenHref,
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
  const pill = (key: string, label: string, count: number): string => {
    const href = url(q, { filter: key === "active" ? "" : key, page: "1", open: "" });
    return `<a class="facet-btn" href="${href}" aria-current="${facet === key ? "true" : "false"}">${esc(label)} <span class="tab-count">${count}</span></a>`;
  };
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
  const sortOpts = sortChoices
    .map(([v, l]) => `<option value="${v}"${selectedSort === v ? " selected" : ""}>${l}</option>`)
    .join("");
  const sizeOpts = PAGE_SIZES.map(
    (sz) => `<option value="${sz}"${q.size === sz ? " selected" : ""}>${sz} / page</option>`,
  ).join("");
  const hasFilters = Boolean(q.q || q.repo || facet !== "active" || q.sort);

  return `<section class="toolbar-shell" aria-label="Filter and sort incidents">
    <form class="filter-bar filters" method="get">
      ${hidden(q, ["q", "sort", "size", "page", "open"])}
      <label class="search">Search incidents<input class="field-input" name="q" type="search" maxlength="240" value="${esc(q.q)}" placeholder="Filter by repo, #PR, check, or error…"></label>
      <label>Order<select class="field-select" name="sort">${sortOpts}</select></label>
      <label>Rows<select class="field-select" name="size">${sizeOpts}</select></label>
      <div class="filter-actions">
        <button class="btn btn-secondary">Apply</button>
        ${hasFilters ? `<a href="${target(q, "incidents")}">Reset</a>` : ""}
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
      ${c.dossier > 0 ? pill("dossier", "Orphaned dossiers", c.dossier) : ""}
      ${c.recovered > 0 ? pill("recovered", "Recovered main", c.recovered) : ""}
    </div>
  </section>`;
}

function renderActiveIncidentsTab(vm: Model, q: Query): string {
  const proj = buildIncidentsProjection(vm, q);
  const facet = resolveFacet(q.filter);
  const activeSort = q.sort || "severity";
  const filtered = filterIncidents(selectIncidentPool(proj, facet), q.q).sort((a, b) =>
    compareIncidents(a, b, activeSort),
  );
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
    ${renderSortableTh({ q, label: "Incident / Pull request", ascKey: "title-asc", descKey: "title-desc", defaultDir: "asc", activeSort })}
    ${renderSortableTh({ q, label: "Failure & root cause", ascKey: "severity-asc", descKey: "severity", defaultDir: "desc", activeSort })}
    ${renderSortableTh({ q, label: "Updated", ascKey: "updated-asc", descKey: "updated-desc", defaultDir: "desc", activeSort })}
    <th scope="col" class="num col-actions">Actions</th>
  </tr>`;

  const body =
    filtered.length === 0
      ? q.q || facet !== "active" || q.repo
        ? `<div class="empty-state stack-sm"><h2>No incidents match these filters.</h2><p class="muted">Reset your search or category selection to inspect all active incidents.</p><div class="flex-row"><a class="btn btn-primary btn-sm" href="${target(q, "incidents")}">Reset filters</a></div></div>`
        : `<div class="empty-state stack-sm"><h2>No active incidents.</h2><p class="muted">All main branches are passing and no pull requests, harness runs, or worktrees require remediation.</p></div>`
      : `<div class="table-shell" tabindex="0" role="region" aria-label="Active incidents">
          <table class="matrix data-grid">
            <caption class="sr-only">Active incidents ordered by blast radius</caption>
            <thead>${thead}</thead>
            <tbody>${slice.map((item) => renderIncidentRow(q, item)).join("")}</tbody>
          </table>
        </div>
        <div class="between paging"><span>Showing ${esc(range)}</span><div class="flex-row">${prev}<span class="muted">Page ${page} of ${pages}</span>${next}</div></div>`;

  return `${renderSummaryCards(q, proj, facet)}${renderIncidentToolbar(q, proj, facet)}${body}`;
}

export function renderIncidentsView(vm: Model, q: Query, extras: RenderExtras = {}): string {
  const activeTab = q.tab || "active";
  const proj = buildIncidentsProjection(vm, q);
  const scopedPrs = vm.snapshot.status.repositories
    .filter((r) => inScope(q, r.repository))
    .reduce((sum, r) => sum + r.prCount, 0);
  const scopedAlerts = alertsFor(vm, q);
  const tabBar = renderSubTabs("incidents", activeTab, q, {
    active: proj.counts.active,
    pulls: scopedPrs,
    alerts: scopedAlerts.length,
  });

  let content: string;
  if (activeTab === "active") {
    content = renderActiveIncidentsTab(vm, q);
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

  return `<div class="between section-head"><div><h1>Incidents</h1><p class="muted">Blast-radius triage for broken main branches, post-merge failures, WIP saturation, blocked PRs, harness clusters, and worktrees · ${pluralize(proj.counts.active, "active incident")}</p></div>${tabBar}</div>${content}`;
}

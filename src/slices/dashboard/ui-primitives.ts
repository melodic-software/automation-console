import { escapeHtml } from "./escape.ts";
import { formatInteger, type MetricTone } from "./formatters.ts";
import { renderIcon } from "./icons.ts";
import { HUB_SUB_TABS, type Query, target, url } from "./query.ts";
import type { HubId } from "./registry-types.ts";

/** Options for rendering an accessible checkbox switch control. */
export interface SwitchOptions {
  readonly id?: string;
  readonly name?: string;
  readonly label: string;
  readonly checked: boolean;
  readonly dataAttrs?: Readonly<Record<string, string>>;
  readonly className?: string;
}

/** Human-readable display labels for the 4 canonical operator use-case views. */
export const HUB_LABELS: Readonly<Record<HubId, string>> = Object.freeze({
  "needs-you": "Needs You",
  incidents: "Incidents",
  "health-waste": "Health & Waste",
  sessions: "Sessions",
});

const SAFE_DATA_ATTR_RE = /^[a-z][a-z0-9-]*$/u;

function formatDataAttrs(dataAttrs: Readonly<Record<string, string>> | undefined): string {
  if (!dataAttrs) return "";
  const parts: string[] = [];
  for (const [rawKey, value] of Object.entries(dataAttrs)) {
    const key = rawKey.startsWith("data-") ? rawKey.slice(5) : rawKey;
    if (!SAFE_DATA_ATTR_RE.test(key)) continue;
    parts.push(value === "" ? ` data-${key}` : ` data-${key}="${escapeHtml(value)}"`);
  }
  return parts.join("");
}

/** Render primary sub-tabs for a hub with optional count badges. */
export function renderSubTabs(
  hubId: HubId,
  activeTab: string,
  baseQuery: Query,
  badgeCounts?: Readonly<Record<string, number>>,
): string {
  const tabs = HUB_SUB_TABS[hubId];
  if (tabs.length === 0) return "";
  const links = tabs
    .map((tab) => {
      const current = activeTab === tab.id ? ' aria-current="page"' : "";
      const rawCount =
        badgeCounts && Object.hasOwn(badgeCounts, tab.id) ? badgeCounts[tab.id] : undefined;
      const countHtml =
        typeof rawCount === "number" && Number.isFinite(rawCount) && rawCount >= 0
          ? ` <span class="tab-count">${escapeHtml(formatInteger(rawCount))}</span>`
          : "";
      return `<a class="tab-btn" href="${target(baseQuery, hubId, { tab: tab.id })}"${current}>${escapeHtml(tab.label)}${countHtml}</a>`;
    })
    .join("");
  return `<nav class="tabs" aria-label="Section views">${links}</nav>`;
}

/** Render a semantic tone badge with accessible shape indicator. */
export function renderBadge(label: string | number, tone: MetricTone = "neutral"): string {
  return `<span class="badge badge-${escapeHtml(tone)}">${escapeHtml(label)}</span>`;
}

/** Render an accessible switch toggle backed by a native checkbox input. */
export function renderSwitch(options: SwitchOptions): string {
  const idAttr = options.id ? ` id="${escapeHtml(options.id)}"` : "";
  const nameAttr = options.name ? ` name="${escapeHtml(options.name)}"` : "";
  const checkedAttr = options.checked ? " checked" : "";
  const cls = options.className ? `switch ${escapeHtml(options.className)}` : "switch";
  const dataStr = formatDataAttrs(options.dataAttrs);
  return `<label class="${cls}"><input type="checkbox" role="switch" class="switch-input"${idAttr}${nameAttr}${checkedAttr}${dataStr}><span class="switch-label">${escapeHtml(options.label)}</span></label>`;
}

/** Render a bidirectional sortable table column header with aria-sort. */
export function renderSortableTh(options: {
  readonly q: Query;
  readonly label: string;
  readonly ascKey: string;
  readonly descKey: string;
  readonly defaultDir: "asc" | "desc";
  readonly activeSort: string;
  readonly className?: string;
}): string {
  const { q, label, ascKey, descKey, defaultDir, activeSort, className } = options;
  const isAsc = activeSort === ascKey;
  const isDesc = activeSort === descKey;
  const active = isAsc || isDesc;
  const ariaSort = isAsc ? "ascending" : isDesc ? "descending" : "none";
  const nextSort = isAsc ? descKey : isDesc ? ascKey : defaultDir === "asc" ? ascKey : descKey;
  const arrow = isAsc ? " ↑" : isDesc ? " ↓" : "";
  const clsAttr = className ? ` class="${escapeHtml(className)}"` : "";
  const btnCls = active ? "sort-th-btn active" : "sort-th-btn";
  return `<th scope="col"${clsAttr} aria-sort="${ariaSort}"><a class="${btnCls}" href="${url(q, { sort: nextSort, page: "1" })}">${escapeHtml(label)}${arrow}</a></th>`;
}

/** Render contextual GitHub external link and ellipsis row action menu trigger. */
export function renderRowActionsCell(options: {
  readonly itemId: string;
  readonly kind: "item" | "repo";
  readonly title: string;
  readonly repository: string;
  readonly shortRepo: string;
  readonly refLabel: string;
  readonly inspectHref: string;
  readonly externalUrl?: string | null;
  readonly runId?: string | undefined;
}): string {
  const ghLink = options.externalUrl
    ? `<a class="icon-action-btn" href="${escapeHtml(options.externalUrl)}" target="_blank" rel="noopener noreferrer" title="Open on GitHub" aria-label="Open ${escapeHtml(options.refLabel)} on GitHub">${renderIcon("arrow-up-right", { size: 14 })}</a>`
    : "";
  const runAttr = options.runId ? ` data-menu-run-id="${escapeHtml(options.runId)}"` : "";
  const extAttr = options.externalUrl ? ` data-menu-url="${escapeHtml(options.externalUrl)}"` : "";
  return `<div class="row-actions-group">${ghLink}<button type="button" class="icon-action-btn" data-row-menu-trigger data-menu-kind="${options.kind}" data-menu-id="${escapeHtml(options.itemId)}" data-menu-repo="${escapeHtml(options.repository)}" data-menu-short-repo="${escapeHtml(options.shortRepo)}" data-menu-ref="${escapeHtml(options.refLabel)}" data-menu-href="${escapeHtml(options.inspectHref)}"${extAttr}${runAttr} aria-haspopup="menu" aria-expanded="false" aria-label="More actions for ${escapeHtml(options.title)}">${renderIcon("dots", { size: 14 })}</button></div>`;
}

/** Render a standardized section header with optional subtitle and trailing controls. */
export function renderSectionHeader(
  title: string,
  subtitle?: string,
  metaHtml?: string,
  headingId?: string,
): string {
  const idAttr = headingId ? ` id="${escapeHtml(headingId)}"` : "";
  const subHtml = subtitle ? `<p class="muted">${escapeHtml(subtitle)}</p>` : "";
  const meta = metaHtml ? metaHtml : "";
  return `<div class="between section-head"><div><h2${idAttr}>${escapeHtml(title)}</h2>${subHtml}</div>${meta}</div>`;
}

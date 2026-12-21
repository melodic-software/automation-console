/**
 * Pure zero-I/O composable HTML primitives shared across all 7 workspace hubs.
 * Single source of truth for hub labels, accessible sub-tabs, badges, switches,
 * and section headers without circular dependencies on `registries.ts`.
 */

import { escapeHtml } from "./escape.ts";
import { formatInteger, type MetricTone } from "./formatters.ts";
import { type Query, target } from "./query.ts";
import type { HubId } from "./registry-types.ts";

interface SubTabEntry {
  readonly id: string;
  readonly label: string;
}

export interface SwitchOptions {
  readonly id?: string;
  readonly name?: string;
  readonly label: string;
  readonly checked: boolean;
  readonly dataAttrs?: Readonly<Record<string, string>>;
  readonly className?: string;
}

export const HUB_LABELS: Readonly<Record<HubId, string>> = Object.freeze({
  overview: "Overview",
  pulls: "PRs & Checks",
  repositories: "Repos & Config",
  delivery: "Delivery & Trends",
  spend: "Spend & Waste",
  live: "Live & HIL",
  diagnostics: "Diagnostics",
});

const HUB_SUB_TABS: Readonly<Record<HubId, readonly SubTabEntry[]>> = Object.freeze({
  overview: Object.freeze([]),
  pulls: Object.freeze([
    Object.freeze({ id: "pulls", label: "Pull requests" }),
    Object.freeze({ id: "alerts", label: "Alerts" }),
    Object.freeze({ id: "slow", label: "Slow checks" }),
    Object.freeze({ id: "main", label: "Main branch" }),
  ]),
  repositories: Object.freeze([
    Object.freeze({ id: "repositories", label: "Repositories" }),
    Object.freeze({ id: "configuration", label: "Configuration" }),
  ]),
  delivery: Object.freeze([
    Object.freeze({ id: "targets", label: "Exit targets" }),
    Object.freeze({ id: "activity", label: "Stage activity" }),
    Object.freeze({ id: "metrics", label: "KPI scorecard" }),
  ]),
  spend: Object.freeze([
    Object.freeze({ id: "workflows", label: "By workflow" }),
    Object.freeze({ id: "limits", label: "Turn limits" }),
    Object.freeze({ id: "models", label: "By model" }),
    Object.freeze({ id: "credentials", label: "By credential" }),
  ]),
  live: Object.freeze([Object.freeze({ id: "stream", label: "Live stream" })]),
  diagnostics: Object.freeze([
    Object.freeze({ id: "collection", label: "Collection health" }),
    Object.freeze({ id: "traces", label: "Correlated traces" }),
    Object.freeze({ id: "worktrees", label: "Local worktrees" }),
    Object.freeze({ id: "sources", label: "Data sources" }),
  ]),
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

/**
 * Render WAI-ARIA compliant navigation sub-tabs using `<nav aria-label="Section views">`
 * and `aria-current="page"` on anchor links (never `role="tablist"` on `<a>`).
 */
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

/**
 * Render a unified semantic status badge supporting `ok | warn | danger | info | neutral`.
 */
export function renderBadge(label: string | number, tone: MetricTone = "neutral"): string {
  return `<span class="badge badge-${escapeHtml(tone)}">${escapeHtml(label)}</span>`;
}

/**
 * Render an accessible immediate-apply switch (`role="switch"` + `aria-checked`)
 * backed by a native checkbox input for progressive enhancement and keyboard parity.
 */
export function renderSwitch(options: SwitchOptions): string {
  const idAttr = options.id ? ` id="${escapeHtml(options.id)}"` : "";
  const nameAttr = options.name ? ` name="${escapeHtml(options.name)}"` : "";
  const checkedAttr = options.checked ? " checked" : "";
  const ariaChecked = options.checked ? "true" : "false";
  const cls = options.className ? `switch ${escapeHtml(options.className)}` : "switch";
  const dataStr = formatDataAttrs(options.dataAttrs);
  return `<label class="${cls}"><input type="checkbox" role="switch" class="switch-input"${idAttr}${nameAttr} aria-checked="${ariaChecked}"${checkedAttr}${dataStr}><span class="switch-label">${escapeHtml(options.label)}</span></label>`;
}

/**
 * Render a consistent section header with title, optional subtitle, and optional trailing meta HTML.
 */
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

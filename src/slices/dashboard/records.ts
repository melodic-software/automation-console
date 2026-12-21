/**
 * Pure accessible data table, compact filter bar, collapsible preset popover,
 * and en-dash pagination renderer (zero inline styles, scoped listing IDs).
 */

import { formatPaginationRange } from "./copy-vocabulary.ts";
import type { MetricTone } from "./formatters.ts";
import { renderIcon } from "./icons.ts";
import { hidden, PAGE_SIZES, type Query, target, url } from "./query.ts";
import type { BadgeCell } from "./registry-types.ts";
import { escapeHtml as esc } from "./section-renderers.ts";
import { HUB_LABELS } from "./ui-primitives.ts";

type Value = string | number;

export interface RawCell {
  readonly html: string;
  readonly searchText?: string | undefined;
}

type ColumnSpec =
  | string
  | {
      readonly label: string;
      readonly align?: "start" | "end" | undefined;
    };

export interface Row {
  readonly id: string;
  readonly cells: readonly (Value | BadgeCell | RawCell)[];
  readonly fields: Readonly<Record<string, Value | RawCell>>;
  readonly filter?: string | readonly string[] | undefined;
  readonly group?: string | readonly string[] | undefined;
  readonly links?: string | undefined;
  readonly prCommandItem?: { readonly label: string; readonly href: string } | undefined;
}

export interface Listing {
  readonly title?: string | undefined;
  readonly columns: readonly ColumnSpec[];
  readonly rows: readonly Row[];
  readonly layout?: "standard" | "counts" | undefined;
  readonly filter?: string | undefined;
  readonly group?: string | undefined;
  readonly note?: string | undefined;
  readonly empty?: string | undefined;
}

export function badge(text: Value, tone: MetricTone = "neutral"): BadgeCell {
  return { text, tone };
}

export function rawCell(html: string, searchText?: string): RawCell {
  return searchText === undefined ? { html } : { html, searchText };
}

function isRawCell(cell: Value | BadgeCell | RawCell): cell is RawCell {
  return typeof cell === "object" && "html" in cell;
}

function show(cell: Value | BadgeCell | RawCell): string {
  if (typeof cell !== "object") return esc(cell);
  if (isRawCell(cell)) return cell.html;
  return `<span class="badge badge-${esc(cell.tone)}">${esc(cell.text)}</span>`;
}

function columnLabel(col: ColumnSpec): string {
  return typeof col === "string" ? col : col.label;
}

function columnClass(col: ColumnSpec): string {
  return typeof col !== "string" && col.align === "end" ? ' class="num"' : "";
}

function safeAnchorId(raw: string): string {
  return `record-${raw.replaceAll(/[^a-zA-Z0-9_-]+/gu, "-").slice(0, 64)}`;
}

function listingSlug(q: Query, list: Listing): string {
  const raw = `${q.hub}-${q.tab || "main"}-${list.title ?? "items"}`;
  return raw
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replace(/^-|-$/gu, "");
}

function details(row: Row): string {
  const fields = Object.entries(row.fields)
    .map(([name, val]) => {
      const rendered = typeof val === "object" && "html" in val ? val.html : esc(val);
      return `<div><dt>${esc(name)}</dt><dd>${rendered}</dd></div>`;
    })
    .join("");
  return `<div class="record" id="${safeAnchorId(row.id)}" tabindex="-1"><dl>${fields}</dl>${row.links ? `<div class="actions">${row.links}</div>` : ""}</div>`;
}

function buildRowExpandHref(q: Query, row: Row, open: boolean): string {
  if (q.hub === "overview") {
    return `${target(q, q.repo ? "pulls" : "repositories", { open: row.id })}#${safeAnchorId(row.id)}`;
  }
  return `${url(q, { open: open ? "" : row.id })}${open ? "" : `#${safeAnchorId(row.id)}`}`;
}

function renderFirstCell(
  isOverview: boolean,
  expandHref: string,
  cell: Value | BadgeCell | RawCell,
  open: boolean,
): string {
  if (isOverview) {
    return `<th scope="row"><a href="${expandHref}">${show(cell)} <span class="glyph-chevron" aria-hidden="true">›</span></a></th>`;
  }
  return `<th scope="row"><a href="${expandHref}" aria-expanded="${open}"><span aria-hidden="true">${open ? "▾" : "▸"}</span> ${show(cell)}</a></th>`;
}

function rowHtml(q: Query, row: Row, columns: readonly ColumnSpec[]): string {
  const open = Boolean(q.open) && q.open === row.id;
  const isOverview = q.hub === "overview";
  const expandHref = buildRowExpandHref(q, row, open);
  const prAttrs = row.prCommandItem
    ? ` data-pr-item data-pr-label="${esc(row.prCommandItem.label)}" data-pr-href="${esc(row.prCommandItem.href)}"`
    : "";
  const cells = row.cells
    .map((cell, i) => {
      const spec = columns[i] ?? "";
      if (i === 0) return renderFirstCell(isOverview, expandHref, cell, open);
      return `<td${columnClass(spec)} data-label="${esc(columnLabel(spec))}">${show(cell)}</td>`;
    })
    .join("");
  const detailRow = open
    ? `<tr class="detail-row"><td colspan="${columns.length}">${details(row)}</td></tr>`
    : "";
  return `<tr${open ? ' class="chosen"' : ""} data-row-expand-href="${expandHref}"${prAttrs}>${cells}</tr>${detailRow}`;
}

export function table(q: Query, list: Listing, rows: readonly Row[]): string {
  const caption = list.title ?? HUB_LABELS[q.hub];
  const slug = listingSlug(q, list);
  const headers = list.columns
    .map((c) => `<th scope="col"${columnClass(c)}>${esc(columnLabel(c))}</th>`)
    .join("");
  const layoutClass = list.layout === "counts" ? " counts" : "";
  return `<div class="table-shell" tabindex="0" role="region" aria-label="${esc(caption)}"><table class="matrix${layoutClass}" data-listing-id="${esc(slug)}"><caption class="sr-only">${esc(caption)}</caption><thead><tr>${headers}</tr></thead><tbody>${rows.map((r) => rowHtml(q, r, list.columns)).join("")}</tbody></table></div>`;
}

function values(v: string | readonly string[] | undefined): readonly string[] {
  if (v === undefined) return [];
  return typeof v === "string" ? [v] : v;
}

function cellSearchText(cell: Value | BadgeCell | RawCell): string {
  if (typeof cell !== "object") return String(cell);
  if (isRawCell(cell)) return cell.searchText ?? "";
  return String(cell.text);
}

const HTML_ENTITY_MAP: Readonly<Record<string, string>> = Object.freeze({
  amp: "&",
  quot: '"',
  "#39": "'",
  lt: "<",
  gt: ">",
});

function extractSearchableLinkHrefs(linksHtml: string | undefined): string[] {
  if (!linksHtml) return [];
  const hrefs: string[] = [];
  for (const match of linksHtml.matchAll(/\bhref="([^"]+)"/giu)) {
    const raw = match[1]?.trim();
    if (!raw) continue;
    hrefs.push(
      raw.replace(
        /&(amp|quot|#39|lt|gt);/gu,
        (token, entity: string) => HTML_ENTITY_MAP[entity] ?? token,
      ),
    );
  }
  return hrefs;
}

export function filterRows(rows: readonly Row[], q: Query): Row[] {
  const terms = q.q.toLowerCase().split(/\s+/u).filter(Boolean);
  return rows.filter((row) => {
    if (q.filter && !values(row.filter).includes(q.filter)) return false;
    if (q.group && !values(row.group).includes(q.group)) return false;
    if (terms.length === 0) return true;
    const fieldTexts = Object.values(row.fields).map((v) =>
      typeof v === "object" && "html" in v ? (v.searchText ?? "") : String(v),
    );
    const haystack = [
      row.id,
      ...row.cells.map(cellSearchText),
      ...fieldTexts,
      ...values(row.filter),
      ...values(row.group),
      ...extractSearchableLinkHrefs(row.links),
    ]
      .join(" ")
      .toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
}

function renderSelect(
  q: Query,
  key: keyof Query,
  items: readonly string[],
  label: string,
  all?: string,
): string {
  const options = items
    .map(
      (item) =>
        `<option value="${esc(item)}"${q[key] === item ? " selected" : ""}>${esc(item)}</option>`,
    )
    .join("");
  return `<label>${esc(label)}<select class="field-select" name="${esc(key)}">${all ? `<option value="">${esc(all)}</option>` : ""}${options}</select></label>`;
}

const SHORT_SEARCH_LABELS: Readonly<Record<string, string>> = Object.freeze({
  "spend by workflow": "workflows",
  "spend by model": "models",
  "spend by credential": "credentials",
  "correlated traces": "traces",
  "local worktrees": "worktrees",
  "slow checks": "checks",
});

function shortSearchPlaceholder(rawTitle: string): string {
  const lower = rawTitle.toLowerCase();
  const label = SHORT_SEARCH_LABELS[lower] ?? lower;
  return `Search ${label}…`;
}

function renderFilterBar(q: Query, list: Listing): string {
  const menus = (["filter", "group"] as const)
    .map((k) => {
      const choices = [...new Set(list.rows.flatMap((row) => values(row[k])).filter(Boolean))].sort(
        (a, b) => a.localeCompare(b),
      );
      const label = list[k];
      return label && (choices.length > 1 || q[k]) ? renderSelect(q, k, choices, label, "All") : "";
    })
    .join("");
  const rawTitle = list.title ?? HUB_LABELS[q.hub];
  const titleLower = rawTitle.toLowerCase();
  const clearHref = target(q, q.hub, { tab: q.tab });
  const slug = listingSlug(q, list);
  const presetInputId = `preset-label-${slug}`;
  const presetPopover = `<details class="preset-popover-wrap"><summary class="btn btn-ghost btn-sm">${renderIcon("presets", { size: 14 })} Presets</summary><div class="preset-popover"><div class="chip-group" data-preset-list></div><div class="flex-row"><label class="sr-only" for="${esc(presetInputId)}">Preset name</label><input id="${esc(presetInputId)}" class="field-input flex-grow" data-preset-label type="text" maxlength="48" placeholder="Preset name…"><button type="button" class="btn btn-secondary btn-sm" data-save-preset>Save preset</button></div></div></details>`;
  return `<div class="between"><form class="filter-bar filters" method="get">${hidden(q, ["filter", "group", "page", "open", "q", "size"])}<label class="search">Search ${esc(titleLower)}<input class="field-input" name="q" type="search" maxlength="240" value="${esc(q.q)}" placeholder="${esc(shortSearchPlaceholder(rawTitle))}"></label>${menus}${renderSelect(q, "size", PAGE_SIZES, "Rows")}<div class="filter-actions"><button class="btn btn-secondary" aria-label="Apply ${esc(titleLower)} filters">Apply</button><a href="${clearHref}">Clear</a></div></form>${presetPopover}</div>`;
}

function pagination(q: Query, total: number, page: number, size: number): string {
  const pages = Math.ceil(total / size);
  const link = (label: string, n: number) =>
    n < 1 || n > pages
      ? ""
      : `<a class="btn btn-sm" href="${url(q, { page: String(n), open: "" })}">${label}</a>`;
  const info = formatPaginationRange((page - 1) * size + 1, Math.min(total, page * size), total);
  const nav =
    pages > 1
      ? `<form class="flex-row" method="get">${hidden(q, ["page", "open"])}${link("Previous", page - 1)}<label class="flex-row">Page <input class="field-input page-input" name="page" type="number" min="1" max="${pages}" value="${page}"></label><span>of ${pages}</span><button class="btn btn-secondary btn-sm" aria-label="Go to page">Go</button>${link("Next", page + 1)}</form>`
      : "";
  return `<div class="between paging"><span>${esc(info)}</span>${nav}</div>`;
}

export function renderListing(q: Query, list: Listing): string {
  const note = list.note ? `<p class="note">${esc(list.note)}</p>` : "";
  if (list.rows.length === 0) {
    return `${note}<p class="empty-state">${esc(list.empty ?? "No records in this snapshot.")}</p>`;
  }
  const matches = filterRows(list.rows, q);
  const form = renderFilterBar(q, list);
  if (matches.length === 0) {
    return `${note}${form}<p class="empty-state">No matching records. <a href="${target(q, q.hub, { tab: q.tab })}">Clear filters</a></p>`;
  }
  const size = Number(q.size);
  const selected = q.open ? matches.findIndex((r) => r.id === q.open) : -1;
  const page =
    selected >= 0
      ? Math.floor(selected / size) + 1
      : Math.min(Number(q.page), Math.ceil(matches.length / size));
  return (
    note +
    form +
    table({ ...q, page: String(page) }, list, matches.slice((page - 1) * size, page * size)) +
    pagination(q, matches.length, page, size)
  );
}

import { formatPaginationRange } from "./copy-vocabulary.ts";
import { escapeHtml as esc } from "./escape.ts";
import { PAGE_SIZES, type Query, url } from "./query.ts";

export function matchesSearch(search: string, parts: readonly string[]): boolean {
  const tokens = search.toLowerCase().split(/\s+/u).filter(Boolean);
  if (tokens.length === 0) return true;
  const hay = parts.join(" ").toLowerCase();
  return tokens.every((tok) => hay.includes(tok));
}

function renderPager(q: Query, total: number, page: number, size: number): string {
  const pages = Math.max(1, Math.ceil(total / size));
  const range = formatPaginationRange((page - 1) * size + 1, Math.min(total, page * size), total);
  const prev =
    page > 1
      ? `<a class="btn btn-secondary btn-sm" href="${url(q, { page: String(page - 1), open: "" })}">Previous</a>`
      : "";
  const next =
    page < pages
      ? `<a class="btn btn-secondary btn-sm" href="${url(q, { page: String(page + 1), open: "" })}">Next</a>`
      : "";
  return `<div class="between paging"><span>Showing ${esc(range)}</span><div class="flex-row">${prev}<span class="muted">Page ${page} of ${pages}</span>${next}</div></div>`;
}

export function paginate<T>(
  q: Query,
  items: readonly T[],
): { readonly slice: readonly T[]; readonly pager: string } {
  const size = Number(q.size);
  const pages = Math.max(1, Math.ceil(items.length / size));
  const page = Math.min(Math.max(1, Number(q.page)), pages);
  return {
    slice: items.slice((page - 1) * size, page * size),
    pager: renderPager(q, items.length, page, size),
  };
}

export function createFacetControls(q: Query, facet: string, defaultFacet: string) {
  const linkAttrs = (key: string): string =>
    `href="${url(q, { filter: key === defaultFacet ? "" : key, page: "1", open: "" })}" aria-current="${facet === key ? "true" : "false"}"`;
  return {
    pill: (key: string, label: string, count: number): string =>
      `<a class="facet-btn" ${linkAttrs(key)}>${esc(label)} <span class="tab-count">${count}</span></a>`,
    card: (key: string, label: string, value: number, tone: string, sub: string): string =>
      `<a class="metric-card" ${linkAttrs(key)}><span class="metric-label">${esc(label)}</span><strong class="metric-value ${tone}">${value}</strong><span class="metric-sub">${esc(sub)}</span></a>`,
  };
}

export function renderSortOptions(
  choices: readonly (readonly [string, string])[],
  selected: string,
): string {
  return choices
    .map(
      ([value, label]) =>
        `<option value="${value}"${selected === value ? " selected" : ""}>${label}</option>`,
    )
    .join("");
}

export function renderSizeOptions(q: Query): string {
  return PAGE_SIZES.map(
    (size) =>
      `<option value="${size}"${q.size === size ? " selected" : ""}>${size} / page</option>`,
  ).join("");
}

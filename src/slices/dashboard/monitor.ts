/**
 * Slim 7-hub dashboard orchestrator. Dispatches `(vm, params, extras)` through
 * `HUB_REGISTRY` and `shell.ts`, supporting both full SSR documents and partial
 * fragment responses for zero-reload View Transitions swaps.
 */

import type { DashboardViewModel as Model } from "./dashboard-model.ts";
import { shortName } from "./evidence.ts";
import { parseQuery, type Query, target } from "./query.ts";
import { FILTER_PRESET_REGISTRY, findHubDefinition } from "./registries.ts";
import type { RenderExtras } from "./registry-types.ts";
import { escapeHtml as esc } from "./section-renderers.ts";
import { renderShellDocument } from "./shell.ts";

export type RenderMonitorExtras = RenderExtras;

export interface MonitorFragmentResult {
  readonly html: string;
  readonly title: string;
  readonly hub: string;
  readonly repo: string;
}

function buildIncompleteWarning(vm: Model, q: Query): string {
  const errors =
    vm.snapshot.collector?.errors.filter(
      (e) => !q.repo || e.repository === "*" || e.repository === q.repo,
    ) ?? [];
  const partial = vm.snapshot.status.repositories.filter(
    (r) => (!q.repo || q.repo === r.repository) && (r.stale || r.gaps?.length),
  );
  if (errors.length === 0 && partial.length === 0) return "";
  const incompleteRepos = [
    ...new Set([
      ...partial.map((r) => r.repository),
      ...errors.map((e) => (e.repository === "*" ? "Collector" : e.repository)),
    ]),
  ];
  const extra = incompleteRepos.length > 2 ? `, +${incompleteRepos.length - 2} more` : "";
  return `<p class="warning">Incomplete data · ${incompleteRepos.slice(0, 2).map(esc).join(", ")}${extra}. Counts may be partial or stale. <a href="${target(q, "diagnostics", { tab: "collection" })}">Inspect collection</a></p>`;
}

function renderQuickPresets(q: Query): string {
  const presets = FILTER_PRESET_REGISTRY.filter(
    (p) => p.hub === q.hub && (p.tab === undefined || p.tab === q.tab),
  );
  if (presets.length === 0) return "";
  const chips = presets
    .map((p) => {
      const href = target(q, p.hub, { tab: p.tab ?? q.tab, ...p.patch });
      return `<a class="preset-chip" href="${href}">${esc(p.label)}</a>`;
    })
    .join("");
  return `<div class="chip-group" aria-label="Quick presets"><span class="muted">Quick filters:</span>${chips}</div>`;
}

function renderMainContent(
  vm: Model,
  q: Query,
  repos: readonly string[],
  extras: RenderExtras,
): {
  readonly hub: ReturnType<typeof findHubDefinition>;
  readonly title: string;
  readonly mainHtml: string;
} {
  const hub = findHubDefinition(q.hub);
  const scopeLabel = q.repo ? ` (${shortName(vm, q.repo)})` : "";
  const title = `${hub.label}${scopeLabel} · ${vm.title}`;
  const warning = buildIncompleteWarning(vm, q);
  if (q.repo && !repos.includes(q.repo)) {
    const missing = `<h1>Repository unavailable</h1><p class="empty-state">${esc(q.repo)} is missing from this snapshot. <a href="${target(q, q.hub, { repo: "" })}">Show all repositories</a></p>`;
    return { hub, title, mainHtml: warning + missing };
  }
  const presets = renderQuickPresets(q);
  const hubHtml = hub.render(vm, q, extras);
  return { hub, title, mainHtml: warning + presets + hubHtml };
}

export function renderMonitorFragment(
  vm: Model,
  params: URLSearchParams,
  extras: RenderMonitorExtras = {},
): MonitorFragmentResult {
  const q = parseQuery(params, vm.theme);
  const repos = vm.snapshot.status.repositories
    .map((r) => r.repository)
    .sort((a, b) => a.localeCompare(b));
  const { hub, title, mainHtml } = renderMainContent(vm, q, repos, extras);
  const html = `<!doctype html><html lang="en"><head><title>${esc(title)}</title></head><body><main id="main" tabindex="-1">${mainHtml}</main></body></html>`;
  return Object.freeze({ html, title, hub: hub.id, repo: q.repo });
}

export function renderMonitor(
  vm: Model,
  params: URLSearchParams,
  extras: RenderMonitorExtras = {},
): string {
  const q = parseQuery(params, vm.theme);
  const repos = vm.snapshot.status.repositories
    .map((r) => r.repository)
    .sort((a, b) => a.localeCompare(b));
  const { hub, title, mainHtml } = renderMainContent(vm, q, repos, extras);
  return renderShellDocument({ vm, q, hub, repos, title, mainHtml, extras });
}

import type { DashboardViewModel as Model } from "./dashboard-model.ts";
import { hasRedMain, shortName, sortedRepositoryNames } from "./evidence.ts";
import { countActiveIncidents } from "./incidents-model.ts";
import { renderInspectorSheet } from "./inspector-sheet.ts";
import { countNeedsYouActionable } from "./needs-you-model.ts";
import { parseQuery, type Query, resolveBreadcrumbLabel, target } from "./query.ts";
import { computeSystemHealth, renderSystemStatusPopover } from "./rail-shell.ts";
import { findHubDefinition } from "./registries.ts";
import type { RenderExtras } from "./registry-types.ts";
import { escapeHtml as esc } from "./section-renderers.ts";
import { renderShellDocument } from "./shell.ts";

export type RenderMonitorExtras = RenderExtras;

export interface MonitorFragmentResult {
  readonly html: string;
  readonly title: string;
  readonly hub: string;
  readonly hubLabel: string;
  readonly repo: string;
}

const BUDGET_RESERVE_MSG_RE = /GitHub API budget reserve:/iu;
const RESERVE_GAP_REASON_RE = /budget reserve|REST fallback/iu;

function summarizePartialReasons(
  partial: readonly Model["snapshot"]["status"]["repositories"][number][],
  inReserve: boolean,
): string {
  const counts = new Map<string, number>();
  for (const repo of partial) {
    for (const gap of repo.gaps ?? []) {
      if (inReserve && RESERVE_GAP_REASON_RE.test(gap.reason)) continue;
      counts.set(gap.reason, (counts.get(gap.reason) ?? 0) + 1);
    }
  }
  const top = [...counts.entries()][0];
  if (!top) return "GitHub API coverage limit reached";
  const [reason, count] = top;
  return count > 1 ? `${reason} (${count} PRs)` : reason;
}

function buildIncompleteWarning(vm: Model, q: Query): string {
  const inReserve = vm.collection?.state === "budget-reserve";
  const errors =
    vm.snapshot.collector?.errors.filter(
      (e) =>
        (!q.repo || e.repository === "*" || e.repository === q.repo) &&
        (!inReserve || !BUDGET_RESERVE_MSG_RE.test(e.message)),
    ) ?? [];
  const partial = vm.snapshot.status.repositories.filter(
    (r) =>
      (!q.repo || q.repo === r.repository) &&
      (r.stale ||
        (r.gaps?.some((g) => !inReserve || !RESERVE_GAP_REASON_RE.test(g.reason)) ?? false)),
  );
  if (errors.length === 0 && partial.length === 0) return "";
  const incompleteRepos = [
    ...new Set([
      ...partial.map((r) => r.repository),
      ...errors.map((e) => (e.repository === "*" ? "Collector" : e.repository)),
    ]),
  ];
  const extra = incompleteRepos.length > 2 ? `, +${incompleteRepos.length - 2} more` : "";
  const onlyPartialCaps = errors.length === 0 && partial.every((r) => !r.stale);
  if (onlyPartialCaps) {
    const names = incompleteRepos
      .slice(0, 2)
      .map((r) => esc(shortName(vm, r)))
      .join(", ");
    const reason = esc(summarizePartialReasons(partial, inReserve));
    return `<p class="warning warning-partial">Partial data · ${names}${extra} (${reason}). <a href="${target(q, "system", { tab: "collection" })}">Inspect collection</a></p>`;
  }
  return `<p class="warning">Incomplete data · ${incompleteRepos.slice(0, 2).map(esc).join(", ")}${extra}. Counts may be partial or stale. <a href="${target(q, "system", { tab: "collection" })}">Inspect collection</a></p>`;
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
  const hubHtml = hub.render(vm, q, extras);
  return { hub, title, mainHtml: warning + hubHtml };
}

export function renderMonitorFragment(
  vm: Model,
  params: URLSearchParams,
  extras: RenderMonitorExtras = {},
): MonitorFragmentResult {
  const q = parseQuery(params, vm.theme);
  const repos = sortedRepositoryNames(vm);
  const { hub, title, mainHtml } = renderMainContent(vm, q, repos, extras);
  const inspectorHtml = renderInspectorSheet(vm, q);
  const nyCount = countNeedsYouActionable(vm, q.repo);
  const incCount = countActiveIncidents(vm, q.repo);
  const healthRed = hasRedMain(vm, q);
  const health = computeSystemHealth(vm, extras.nowMs);
  const completedAt = vm.snapshot.collector?.completedAt ?? "";
  const completedAttr = completedAt ? ` data-completed-at="${esc(completedAt)}"` : "";
  const navData = `<div id="nav-badge-data" hidden data-nav-needs-you="${nyCount}" data-nav-incidents="${incCount}" data-nav-health-red="${healthRed ? "true" : "false"}" data-base-tone="${health.tone}"${completedAttr}></div>`;
  const statusPopHtml = renderSystemStatusPopover(vm, q, extras);
  const html = `<!doctype html><html lang="en"><head><title>${esc(title)}</title></head><body><main id="main" tabindex="-1">${mainHtml}</main>${inspectorHtml}${navData}${statusPopHtml}</body></html>`;
  const hubLabel = resolveBreadcrumbLabel(q.hub, q.tab, hub.label);
  return Object.freeze({ html, title, hub: hub.id, hubLabel, repo: q.repo });
}

export function renderMonitor(
  vm: Model,
  params: URLSearchParams,
  extras: RenderMonitorExtras = {},
): string {
  const q = parseQuery(params, vm.theme);
  const repos = sortedRepositoryNames(vm);
  const { hub, title, mainHtml } = renderMainContent(vm, q, repos, extras);
  return renderShellDocument({ vm, q, hub, repos, title, mainHtml, extras });
}

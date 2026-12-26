import { formatGroupedInt, renderTimeTag } from "./copy-vocabulary.ts";
import type { DashboardViewModel as Model } from "./dashboard-model.ts";
import { evaluateCapacityTone, formatGiB, hasRedMain } from "./evidence.ts";
import { apiHeadroomTone } from "./formatters.ts";
import { renderIcon } from "./icons.ts";
import { countActiveIncidents } from "./incidents-model.ts";
import { countNeedsYouActionable } from "./needs-you-model.ts";
import { type Query, target } from "./query.ts";
import { HUB_REGISTRY } from "./registries.ts";
import type { HubId, RenderExtras } from "./registry-types.ts";
import { escapeHtml as esc } from "./section-renderers.ts";

interface SystemHealthSummary {
  readonly tone: "ok" | "warn" | "danger";
  readonly label: string;
  readonly isStaleFreshness: boolean;
  readonly isLowTmp: boolean;
  readonly apiTone: "ok" | "warn" | "danger";
  readonly collectorErrors: number;
  readonly degradedUnits: number;
}

const STALE_FRESHNESS_MS = 15 * 60_000;

function evaluateApiTone(vm: Model): "ok" | "warn" | "danger" {
  const b = vm.snapshot.budget;
  if (vm.collection?.state === "budget-reserve") return "danger";
  if (!b || b.limit === null || b.limit <= 0 || b.remaining === null) return "ok";
  return apiHeadroomTone(b.remaining / b.limit);
}

export function computeSystemHealth(vm: Model, nowMs?: number): SystemHealthSummary {
  const apiTone = evaluateApiTone(vm);
  const { tone: capTone, isLowTmp } = evaluateCapacityTone(vm.snapshot.localCapacity);
  const collectorErrors = vm.snapshot.collector?.errors.length ?? 0;
  const systemd = vm.snapshot.hostSystemd;
  const degradedUnits = systemd?.available ? systemd.units.filter((u) => !u.healthy).length : 0;
  const completedIso = vm.snapshot.collector?.completedAt;
  const completedMs = completedIso ? Date.parse(completedIso) : Number.NaN;
  const generatedMs = Date.parse(vm.generatedAt);
  const refMs =
    typeof nowMs === "number" && Number.isFinite(nowMs)
      ? nowMs
      : Number.isFinite(generatedMs)
        ? generatedMs
        : Date.parse(vm.observedAt);
  const isStaleFreshness =
    Number.isFinite(completedMs) &&
    Number.isFinite(refMs) &&
    refMs - completedMs > STALE_FRESHNESS_MS;

  let tone: "ok" | "warn" | "danger" = "ok";
  if (apiTone === "danger" || capTone === "danger") {
    tone = "danger";
  } else if (
    apiTone === "warn" ||
    capTone === "warn" ||
    isStaleFreshness ||
    collectorErrors > 0 ||
    degradedUnits > 0 ||
    vm.collection?.state === "paused"
  ) {
    tone = "warn";
  }
  const label =
    tone === "danger"
      ? "System status: degraded"
      : tone === "warn"
        ? "System status: notice"
        : "System status: healthy";
  return { tone, label, isStaleFreshness, isLowTmp, apiTone, collectorErrors, degradedUnits };
}

function renderCapacityRows(vm: Model, health: SystemHealthSummary): string {
  const cap = vm.snapshot.localCapacity;
  if (!cap) {
    return '<div class="status-kv-row"><span class="status-kv-k">Local capacity</span><span class="mono muted">Not reported</span></div>';
  }
  const ramVal = `${formatGiB(cap.memAvailableBytes)}/${formatGiB(cap.memTotalBytes)} · load ${cap.loadAvg1m.toFixed(2)}`;
  const diskVal = `${formatGiB(cap.worktreesFreeBytes)} · /tmp ${formatGiB(cap.tmpFreeBytes)}${health.isLowTmp ? " (low)" : ""}`;
  return `<div class="status-kv-row"><span class="status-kv-k">Local capacity</span><span class="mono">${esc(ramVal)}</span></div>
    <div class="status-kv-row"><span class="status-kv-k">Disk / temp free</span><span class="mono${health.isLowTmp ? " warn" : ""}">${esc(diskVal)}</span></div>`;
}

function renderSystemdRow(vm: Model): string {
  const sysd = vm.snapshot.hostSystemd;
  if (!sysd) return "";
  if (!sysd.available) {
    return `<div class="status-kv-row"><span class="status-kv-k">Host services</span><span class="mono muted">${esc(sysd.reason ?? "Unavailable")}</span></div>`;
  }
  const healthy = sysd.units.filter((u) => u.healthy).length;
  const total = sysd.units.length;
  const cls = healthy < total ? "mono warn" : "mono";
  return `<div class="status-kv-row"><span class="status-kv-k">Host services</span><span class="${cls}">${healthy}/${total} units healthy</span></div>`;
}

export function renderSystemStatusPopover(vm: Model, q: Query, extras: RenderExtras): string {
  const health = computeSystemHealth(vm, extras.nowMs);
  const hostId = extras.hostId || "local";
  const budget = vm.snapshot.budget;
  const apiVal =
    budget && budget.limit !== null && budget.remaining !== null
      ? `${formatGroupedInt(budget.remaining)} / ${formatGroupedInt(budget.limit)}`
      : "Not reported";
  const apiCls =
    health.apiTone === "danger" ? "mono danger" : health.apiTone === "warn" ? "mono warn" : "mono";
  const freshness = renderTimeTag(
    vm.snapshot.collector?.completedAt ?? vm.observedAt,
    "Not recorded",
  );

  return `<div id="system-status-popover" class="popover system-status-pop" data-popover role="dialog" aria-labelledby="system-status-title" hidden>
    <div class="between"><p class="pop-title" id="system-status-title">System status</p><small>Host &amp; collector health</small></div>
    <div class="status-kv">
      <div class="status-kv-row"><span class="status-kv-k">Host</span><span class="mono">${esc(hostId)}</span></div>
      <div class="status-kv-row"><span class="status-kv-k">Data freshness</span><span class="mono${health.isStaleFreshness ? " warn" : ""}" data-freshness-el>${freshness}</span></div>
      ${renderCapacityRows(vm, health)}
      <div class="status-kv-row"><span class="status-kv-k">GitHub API headroom</span><span class="${apiCls}">${esc(apiVal)}</span></div>
      ${renderSystemdRow(vm)}
      <div class="status-kv-row"><span class="status-kv-k">Collector errors</span><span class="mono${health.collectorErrors > 0 ? " warn" : ""}">${health.collectorErrors}</span></div>
    </div>
    <div class="pop-divider"></div>
    <div class="between">
      <small>Cycle #${vm.snapshot.collector?.cycleCount ?? 0}</small>
      <a class="btn btn-ghost btn-sm" href="${target(q, "system", { tab: "collection" })}">Collection diagnostics <span class="glyph-arrow" aria-hidden="true">→</span></a>
    </div>
  </div>`;
}

function renderNavBadge(hubId: HubId, vm: Model, q: Query): string {
  if (hubId === "needs-you") {
    const count = countNeedsYouActionable(vm, q.repo);
    return count > 0 ? `<span class="nav-count warn">${count}</span>` : "";
  }
  if (hubId === "sessions") {
    return '<span id="nav-count-sessions" class="nav-count accent" hidden>0</span>';
  }
  if (hubId === "runs") {
    return '<span id="nav-count-runs" class="nav-count info" hidden>0</span>';
  }
  const incCount = countActiveIncidents(vm, q.repo);
  if (incCount > 0) return `<span class="nav-count danger">${incCount}</span>`;
  return hasRedMain(vm, q) ? '<span class="nav-dot danger" aria-hidden="true"></span>' : "";
}

export function renderLeftRail(vm: Model, q: Query, extras: RenderExtras): string {
  const health = computeSystemHealth(vm, extras.nowMs);
  const activeIncidents = countActiveIncidents(vm, q.repo);
  const systemAlert = activeIncidents > 0 || hasRedMain(vm, q) || health.tone !== "ok";
  const primaryHubs = HUB_REGISTRY.filter((h) => h.group === "primary");
  const systemHub = HUB_REGISTRY.find((h) => h.id === "system");
  const navItems = primaryHubs
    .map((hub) => {
      const isCurrent = hub.id === q.hub;
      const current = isCurrent ? ' aria-current="page"' : "";
      const indicator = renderNavBadge(hub.id, vm, q);
      return `<li><a class="rail-link" href="${target(q, hub.id)}" data-hub="${hub.id}" data-hub-label="${esc(hub.label)}"${current}>${renderIcon(hub.id, { size: 16, active: isCurrent })}<span class="rail-link-label">${esc(hub.label)}</span>${indicator}</a></li>`;
    })
    .join("");
  const systemCurrent = q.hub === "system";
  const systemLinkHtml = systemHub
    ? `<div class="rail-system"><a class="rail-link rail-system-btn" href="${target(q, "system")}" data-hub="system" data-hub-label="${esc(systemHub.label)}" data-system-alert="${systemAlert ? "true" : "false"}"${systemCurrent ? ' aria-current="page"' : ""}>${renderIcon("system", { size: 16, active: systemCurrent })}<span class="rail-link-label">${esc(systemHub.label)}</span>${renderNavBadge("system", vm, q)}</a></div>`
    : "";

  const nextThemeLabel = q.theme === "light" ? "Obsidian theme" : "Daylight theme";
  const repoSummary = `${vm.snapshot.status.repositories.length} repos · ${vm.snapshot.status.summary.totalPrs} open PRs`;
  const completedAt = vm.snapshot.collector?.completedAt ?? "";
  const completedAttr = completedAt ? ` data-completed-at="${esc(completedAt)}"` : "";

  const collectorShortLabel =
    health.tone === "danger"
      ? "Collector: Degraded"
      : health.tone === "warn"
        ? "Collector: Notice"
        : "Collector: OK";

  return `<div class="rail-backdrop" aria-hidden="true"></div>
  <nav id="topics" class="rail" aria-label="Primary navigation" data-open="false" tabindex="-1">
    <div class="stack-sm">
      <div class="between rail-mobile-head">
        <span class="rail-group-label">Navigation</span>
        <button type="button" id="mobile-nav-close" class="btn btn-ghost btn-sm rail-close" aria-label="Close navigation menu">×</button>
      </div>
      <ul class="rail-list">${navItems}</ul>
    </div>
    <div class="rail-footer">
      ${systemLinkHtml}
      <button type="button" id="system-status-trigger" class="footer-btn" data-popover-trigger="system-status-popover" data-base-tone="${health.tone}"${completedAttr} aria-expanded="false" aria-controls="system-status-popover" aria-label="${esc(health.label)}">
        <span class="footer-btn-left">
          <span class="footer-icon-slot" aria-hidden="true"><span class="nav-dot ${health.tone}"></span></span>
          <span>${collectorShortLabel}</span>
        </span>
      </button>
      <button type="button" id="rail-theme-toggle" class="footer-btn" data-toggle-theme>
        <span class="footer-btn-left">
          <span class="footer-icon-slot" aria-hidden="true">${renderIcon("sun", { size: 14 })}</span>
          <span id="rail-theme-label">${nextThemeLabel}</span>
        </span>
      </button>
      <a class="footer-btn" href="/report" data-no-spa>
        <span class="footer-btn-left">
          <span class="footer-icon-slot" aria-hidden="true">${renderIcon("arrow-up-right", { size: 14 })}</span>
          <span>Static report</span>
        </span>
      </a>
      <small class="rail-summary" data-rail-summary>${repoSummary}</small>
    </div>
  </nav>
  ${renderSystemStatusPopover(vm, q, extras)}`;
}

/**
 * Declarative registries for the 7 workspace hubs, customizable Overview widgets,
 * calibrated accents, and built-in filter presets (SSOT / Open-Closed).
 */

import type { DashboardViewModel as Model } from "./dashboard-model.ts";
import { renderDiagnosticsHub } from "./diagnostics.ts";
import { renderLiveConsoleSection } from "./live-panel.ts";
import { renderDeliveryHub, renderSpendHub } from "./measures.ts";
import {
  renderActiveReposWidget,
  renderAlertsWidget,
  renderDodStripWidget,
  renderKpiBentoWidget,
  renderOverviewHub,
  renderPipelineWidget,
  renderSpendSummaryWidget,
} from "./overview.ts";
import type {
  FilterPresetDefinition,
  HubDefinition,
  HubId,
  WidgetDefinition,
} from "./registry-types.ts";
import { ACCENT_TOKENS } from "./styles/index.ts";
import { alertsFor, inScope, renderPullsHub, renderReposHub } from "./work.ts";

export { ACCENT_TOKENS as ACCENT_REGISTRY };

export const OVERVIEW_WIDGET_REGISTRY: readonly WidgetDefinition<Model>[] = Object.freeze([
  Object.freeze({
    id: "kpi-bento",
    title: "Hero KPI Bento",
    description: "Open PRs, blocked count, ready issues, and WIP limits",
    defaultVisible: true,
    defaultOrder: 1,
    render: renderKpiBentoWidget,
  }),
  Object.freeze({
    id: "alerts",
    title: "High Priority Alerts",
    description: "Actionable alerts sorted by severity",
    defaultVisible: true,
    defaultOrder: 2,
    render: renderAlertsWidget,
  }),
  Object.freeze({
    id: "dod-targets",
    title: "Delivery Targets",
    description: "Six exit criteria with pass, fail, and pending counts",
    defaultVisible: true,
    defaultOrder: 3,
    dataSection: "dod-scorecard",
    render: renderDodStripWidget,
  }),
  Object.freeze({
    id: "spend-summary",
    title: "Spend & Waste Summary",
    description: "Total spend, metered vs OAuth split, and turn-limit waste",
    defaultVisible: true,
    defaultOrder: 4,
    dataSection: "spend-waste",
    render: renderSpendSummaryWidget,
  }),
  Object.freeze({
    id: "pipeline",
    title: "7-Stage Pipeline",
    description: "Span volume, failures, and p90 duration by stage",
    defaultVisible: true,
    defaultOrder: 5,
    render: renderPipelineWidget,
  }),
  Object.freeze({
    id: "active-repos",
    title: "Active Repositories",
    description: "Repositories with open pull requests, ready issues, or blockers",
    defaultVisible: true,
    defaultOrder: 6,
    render: renderActiveReposWidget,
  }),
]);

function countScopedPulls(vm: Model, repo: string): number {
  let total = 0;
  for (const r of vm.snapshot.status.repositories) {
    if (!repo || r.repository === repo) total += r.prCount;
  }
  return total;
}

function defineHub(def: HubDefinition<Model>): HubDefinition<Model> {
  return Object.freeze(def);
}

export const HUB_REGISTRY: readonly HubDefinition<Model>[] = Object.freeze([
  defineHub({
    id: "overview",
    label: "Overview",
    shortLabel: "Overview",
    group: "workspace",
    iconSvgPath:
      '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
    subTabs: Object.freeze([]),
    render: (vm, q) => renderOverviewHub(vm, q, OVERVIEW_WIDGET_REGISTRY),
  }),
  defineHub({
    id: "pulls",
    label: "PRs & Checks",
    shortLabel: "PRs",
    group: "operations",
    iconSvgPath:
      '<circle cx="6" cy="6" r="3"/><circle cx="18" cy="18" r="3"/><path d="M6 9v12M13 6h3a2 2 0 0 1 2 2v7"/>',
    subTabs: Object.freeze([
      {
        id: "pulls",
        label: "Pull requests",
        legacyView: "pulls",
        badgeCount: (vm, q) => countScopedPulls(vm, q.repo),
      },
      {
        id: "alerts",
        label: "Alerts",
        legacyView: "alerts",
        badgeCount: (vm, q) => alertsFor(vm, q).length,
      },
      { id: "slow", label: "Slow checks", legacyView: "slow" },
      { id: "main", label: "Main branch", legacyView: "main" },
    ]),
    render: (vm, q) => renderPullsHub(vm, q),
  }),
  defineHub({
    id: "repositories",
    label: "Repos & Config",
    shortLabel: "Repos",
    group: "operations",
    iconSvgPath: '<path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20"/>',
    subTabs: Object.freeze([
      {
        id: "repositories",
        label: "Repositories",
        legacyView: "repositories",
        badgeCount: (vm, q) =>
          vm.snapshot.status.repositories.filter((r) => inScope(q, r.repository)).length,
      },
      { id: "configuration", label: "Configuration", legacyView: "configuration" },
    ]),
    render: (vm, q) => renderReposHub(vm, q, findHubDefinition("repositories").subTabs),
  }),
  defineHub({
    id: "delivery",
    label: "Delivery & Trends",
    shortLabel: "Delivery",
    group: "analytics",
    iconSvgPath: '<path d="M3 3v18h18"/><path d="m7 14 4-4 4 3 5-6"/>',
    subTabs: Object.freeze([
      { id: "targets", label: "Exit targets", legacyView: "targets", fleetOnly: true },
      { id: "activity", label: "Stage activity", legacyView: "activity" },
      { id: "metrics", label: "KPI scorecard", legacyView: "metrics" },
    ]),
    render: (vm, q) => renderDeliveryHub(vm, q),
  }),
  defineHub({
    id: "spend",
    label: "Spend & Waste",
    shortLabel: "Spend",
    group: "analytics",
    fleetOnly: true,
    iconSvgPath: '<path d="M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/>',
    subTabs: Object.freeze([
      { id: "workflows", label: "By workflow", legacyView: "workflows", fleetOnly: true },
      { id: "limits", label: "Turn limits", legacyView: "limits" },
      { id: "models", label: "By model", legacyView: "models", fleetOnly: true },
      { id: "credentials", label: "By credential", legacyView: "credentials", fleetOnly: true },
    ]),
    render: (vm, q) => renderSpendHub(vm, q),
  }),
  defineHub({
    id: "live",
    label: "Live & HIL",
    shortLabel: "Live",
    group: "operations",
    iconSvgPath: '<path d="M2 12h4l3-8 4 16 3-8h6"/>',
    subTabs: Object.freeze([{ id: "stream", label: "Live stream" }]),
    render: (vm, _q, extras) => {
      const repos = vm.snapshot.status.repositories
        .map((r) => r.repository)
        .sort((a, b) => a.localeCompare(b));
      return renderLiveConsoleSection(repos, Boolean(extras.liveConsole));
    },
  }),
  defineHub({
    id: "diagnostics",
    label: "Diagnostics",
    shortLabel: "Diagnostics",
    group: "system",
    iconSvgPath: '<polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/>',
    subTabs: Object.freeze([
      { id: "collection", label: "Collection health", legacyView: "collection", fleetOnly: true },
      { id: "traces", label: "Correlated traces", legacyView: "traces" },
      { id: "worktrees", label: "Local worktrees", legacyView: "worktrees" },
      { id: "sources", label: "Data sources", legacyView: "sources", fleetOnly: true },
    ]),
    render: (vm, q) => renderDiagnosticsHub(vm, q),
  }),
]);

export const FILTER_PRESET_REGISTRY: readonly FilterPresetDefinition[] = Object.freeze([
  Object.freeze({
    id: "blocked-prs",
    hub: "pulls",
    tab: "pulls",
    label: "Blocked PRs",
    patch: { filter: "Blocked" },
  }),
  Object.freeze({
    id: "ready-prs",
    hub: "pulls",
    tab: "pulls",
    label: "Ready to merge",
    patch: { filter: "Ready" },
  }),
  Object.freeze({
    id: "high-alerts",
    hub: "pulls",
    tab: "alerts",
    label: "High alerts",
    patch: { filter: "high" },
  }),
]);

export function findHubDefinition(hubId: HubId): HubDefinition<Model> {
  return HUB_REGISTRY.find((h) => h.id === hubId) ?? (HUB_REGISTRY[0] as HubDefinition<Model>);
}

/**
 * Declarative registries for the 7 workspace hubs, customizable Overview widgets,
 * calibrated accents, and built-in filter presets (SSOT / Open-Closed).
 */

import type { DashboardViewModel as Model } from "./dashboard-model.ts";
import { renderDiagnosticsHub } from "./diagnostics.ts";
import { getIconInnerSvg } from "./icons.ts";
import { type LiveOutcomeCounts, renderLiveConsoleSection } from "./live-panel.ts";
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
import type { HubDefinition, HubId, WidgetDefinition } from "./registry-types.ts";
import { ACCENT_TOKENS } from "./styles/index.ts";
import { HUB_LABELS } from "./ui-primitives.ts";
import { alertsFor, inScope, renderPullsHub, renderReposHub } from "./work.ts";

export { ACCENT_TOKENS as ACCENT_REGISTRY, HUB_LABELS };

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

function summarizeLiveOutcomes(vm: Model): LiveOutcomeCounts {
  let completed = 0;
  let running = 0;
  let waiting = 0;
  let failed = 0;
  for (const st of vm.stages) {
    completed += st.successCount;
    failed += st.failureCount;
  }
  waiting += vm.snapshot.status.summary.waitingPrs;
  running += vm.snapshot.status.repositories.reduce((sum, r) => sum + r.activeWipSlots, 0);
  return { completed, running, waiting, failed };
}

function defineHub(def: HubDefinition<Model>): HubDefinition<Model> {
  return Object.freeze(def);
}

export const HUB_REGISTRY: readonly HubDefinition<Model>[] = Object.freeze([
  defineHub({
    id: "overview",
    label: HUB_LABELS.overview,
    shortLabel: "Overview",
    group: "workspace",
    iconSvgPath: getIconInnerSvg("overview"),
    subTabs: Object.freeze([]),
    render: (vm, q) => renderOverviewHub(vm, q, OVERVIEW_WIDGET_REGISTRY),
  }),
  defineHub({
    id: "pulls",
    label: HUB_LABELS.pulls,
    shortLabel: "PRs",
    group: "operations",
    iconSvgPath: getIconInnerSvg("pulls"),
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
    label: HUB_LABELS.repositories,
    shortLabel: "Repos",
    group: "operations",
    iconSvgPath: getIconInnerSvg("repositories"),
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
    label: HUB_LABELS.delivery,
    shortLabel: "Delivery",
    group: "analytics",
    iconSvgPath: getIconInnerSvg("delivery"),
    subTabs: Object.freeze([
      { id: "targets", label: "Exit targets", legacyView: "targets", fleetOnly: true },
      { id: "activity", label: "Stage activity", legacyView: "activity" },
      { id: "metrics", label: "KPI scorecard", legacyView: "metrics" },
    ]),
    render: (vm, q) => renderDeliveryHub(vm, q),
  }),
  defineHub({
    id: "spend",
    label: HUB_LABELS.spend,
    shortLabel: "Spend",
    group: "analytics",
    fleetOnly: true,
    iconSvgPath: getIconInnerSvg("spend"),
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
    label: HUB_LABELS.live,
    shortLabel: "Live",
    group: "operations",
    iconSvgPath: getIconInnerSvg("live"),
    subTabs: Object.freeze([{ id: "stream", label: "Live stream" }]),
    render: (vm, _q, extras) => {
      const repos = vm.snapshot.status.repositories
        .map((r) => r.repository)
        .sort((a, b) => a.localeCompare(b));
      return renderLiveConsoleSection(
        repos,
        Boolean(extras.liveConsole),
        summarizeLiveOutcomes(vm),
      );
    },
  }),
  defineHub({
    id: "diagnostics",
    label: HUB_LABELS.diagnostics,
    shortLabel: "Diagnostics",
    group: "system",
    iconSvgPath: getIconInnerSvg("diagnostics"),
    subTabs: Object.freeze([
      { id: "collection", label: "Collection health", legacyView: "collection", fleetOnly: true },
      { id: "traces", label: "Correlated traces", legacyView: "traces" },
      { id: "worktrees", label: "Local worktrees", legacyView: "worktrees" },
      { id: "sources", label: "Data sources", legacyView: "sources", fleetOnly: true },
    ]),
    render: (vm, q) => renderDiagnosticsHub(vm, q),
  }),
]);

export function findHubDefinition(hubId: HubId): HubDefinition<Model> {
  return HUB_REGISTRY.find((h) => h.id === hubId) ?? (HUB_REGISTRY[0] as HubDefinition<Model>);
}

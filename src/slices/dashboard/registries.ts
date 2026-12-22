/**
 * Declarative registries for the 7 workspace hubs, customizable Overview widgets,
 * calibrated accents, and built-in filter presets (SSOT / Open-Closed).
 */

import type { SnapshotRunRecord } from "../../shared/types.ts";
import type { DashboardViewModel as Model } from "./dashboard-model.ts";
import { renderDiagnosticsHub } from "./diagnostics.ts";
import { repositorySpans } from "./evidence.ts";
import { getIconInnerSvg } from "./icons.ts";
import {
  type LiveOutcomeSegment,
  type LiveOutcomeSummary,
  renderLiveConsoleSection,
} from "./live-panel.ts";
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
import type { Query } from "./query.ts";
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

const RUN_OK_STATUSES = new Set(["success", "ok", "pass", "passed", "completed"]);
const RUN_FAIL_STATUSES = new Set([
  "failure",
  "fail",
  "failed",
  "error",
  "timeout",
  "timed_out",
  "timed-out",
]);
const RUN_WAIT_STATUSES = new Set([
  "waiting-human",
  "waiting_human",
  "action_required",
  "action-required",
  "needs-human",
]);
const RUN_ACTIVE_STATUSES = new Set([
  "running",
  "in_progress",
  "in-progress",
  "queued",
  "pending",
  "requested",
  "waiting",
]);
const RUN_CANCEL_STATUSES = new Set(["cancellation", "cancelled", "canceled"]);
const RUN_SKIP_STATUSES = new Set(["skip", "skipped"]);

function classifyRunStatus(
  rawStatus: string | undefined,
): "ok" | "wait" | "active" | "fail" | "skip" | "cancel" | "other" {
  const st = (rawStatus ?? "").trim().toLowerCase();
  if (RUN_OK_STATUSES.has(st)) return "ok";
  if (RUN_WAIT_STATUSES.has(st)) return "wait";
  if (RUN_ACTIVE_STATUSES.has(st)) return "active";
  if (RUN_FAIL_STATUSES.has(st)) return "fail";
  if (RUN_SKIP_STATUSES.has(st)) return "skip";
  if (RUN_CANCEL_STATUSES.has(st)) return "cancel";
  return "other";
}

function summarizeRecentRuns(runs: readonly SnapshotRunRecord[], repo: string): LiveOutcomeSummary {
  const counts = { ok: 0, active: 0, wait: 0, fail: 0, skip: 0, cancel: 0, other: 0 };
  let total = 0;
  for (const run of runs) {
    if (repo && run.repository !== repo) continue;
    counts[classifyRunStatus(run.status)] += 1;
    total += 1;
  }
  const segments: LiveOutcomeSegment[] = [
    { label: "Succeeded", value: counts.ok, tone: "ok" },
    { label: "Running", value: counts.active, tone: "info" },
    { label: "Waiting human", value: counts.wait, tone: "warn" },
    { label: "Failed", value: counts.fail, tone: "danger" },
  ];
  if (counts.skip > 0) segments.push({ label: "Skipped", value: counts.skip, tone: "neutral" });
  if (counts.cancel > 0)
    segments.push({ label: "Cancelled", value: counts.cancel, tone: "neutral" });
  return {
    scopeLabel: total > 0 ? `Recent ${total} discovered runs` : undefined,
    ariaLabel: repo ? `Recent run outcomes for ${repo}` : "Recent run outcome distribution",
    segments,
  };
}

function countRepoSpanOutcomes(
  vm: Model,
  repo: string,
): {
  readonly passed: number;
  readonly failed: number;
  readonly skipped: number;
  readonly cancelled: number;
} {
  const counts = { ok: 0, fail: 0, skip: 0, cancel: 0, wait: 0, active: 0, other: 0 };
  for (const span of repositorySpans(vm, repo)) {
    counts[classifyRunStatus(span.status)] += 1;
  }
  return { passed: counts.ok, failed: counts.fail, skipped: counts.skip, cancelled: counts.cancel };
}

function countFleetStageOutcomes(vm: Model): {
  readonly passed: number;
  readonly failed: number;
  readonly skipped: number;
  readonly cancelled: number;
} {
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  let cancelled = 0;
  for (const st of vm.stages) {
    passed += st.successCount;
    failed += st.failureCount;
    skipped += st.skipCount;
    cancelled += st.cancelledCount;
  }
  return { passed, failed, skipped, cancelled };
}

function summarizeStageSpanOutcomes(vm: Model, repo: string): LiveOutcomeSummary {
  const { passed, failed, skipped, cancelled } = repo
    ? countRepoSpanOutcomes(vm, repo)
    : countFleetStageOutcomes(vm);
  const segments: LiveOutcomeSegment[] = [
    { label: "Passed", value: passed, tone: "ok" },
    { label: "Failed", value: failed, tone: "danger" },
  ];
  if (skipped > 0) segments.push({ label: "Skipped", value: skipped, tone: "neutral" });
  if (cancelled > 0) segments.push({ label: "Cancelled", value: cancelled, tone: "neutral" });
  return {
    ariaLabel: repo ? `Stage span outcomes for ${repo}` : "Stage span outcome distribution",
    segments,
  };
}

function summarizeLiveOutcomes(vm: Model, q: Query): LiveOutcomeSummary {
  const recentRuns = vm.snapshot.recentRuns ?? [];
  if (recentRuns.length > 0) return summarizeRecentRuns(recentRuns, q.repo);
  return summarizeStageSpanOutcomes(vm, q.repo);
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
    render: (vm, q, extras) => renderPullsHub(vm, q, extras),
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
      { id: "devex", label: "DevEx & outer loop", legacyView: "devex" },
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
    render: (vm, q, extras) => {
      const repos = vm.snapshot.status.repositories
        .map((r) => r.repository)
        .sort((a, b) => a.localeCompare(b));
      return renderLiveConsoleSection(
        repos,
        Boolean(extras.hilEnabled),
        summarizeLiveOutcomes(vm, q),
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

import { classifyRunStatus } from "../../shared/run-status.ts";
import type { SnapshotRunRecord } from "../../shared/types.ts";
import type { DashboardViewModel as Model } from "./dashboard-model.ts";
import { renderDiagnosticsHub } from "./diagnostics.ts";
import { repositorySpans, sortedRepositoryNames } from "./evidence.ts";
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
import { renderPullsHub, renderReposHub } from "./work.ts";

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
    render: renderDodStripWidget,
  }),
  Object.freeze({
    id: "spend-summary",
    title: "Spend & Waste Summary",
    description: "Total spend, metered vs OAuth split, and turn-limit waste",
    defaultVisible: true,
    defaultOrder: 4,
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
    group: "workspace",
    iconSvgPath: getIconInnerSvg("overview"),
    render: (vm, q) => renderOverviewHub(vm, q, OVERVIEW_WIDGET_REGISTRY),
  }),
  defineHub({
    id: "pulls",
    label: HUB_LABELS.pulls,
    group: "operations",
    iconSvgPath: getIconInnerSvg("pulls"),
    render: (vm, q, extras) => renderPullsHub(vm, q, extras),
  }),
  defineHub({
    id: "repositories",
    label: HUB_LABELS.repositories,
    group: "operations",
    iconSvgPath: getIconInnerSvg("repositories"),
    render: (vm, q) => renderReposHub(vm, q),
  }),
  defineHub({
    id: "delivery",
    label: HUB_LABELS.delivery,
    group: "analytics",
    iconSvgPath: getIconInnerSvg("delivery"),
    render: (vm, q) => renderDeliveryHub(vm, q),
  }),
  defineHub({
    id: "spend",
    label: HUB_LABELS.spend,
    group: "analytics",
    fleetOnly: true,
    iconSvgPath: getIconInnerSvg("spend"),
    render: (vm, q) => renderSpendHub(vm, q),
  }),
  defineHub({
    id: "live",
    label: HUB_LABELS.live,
    group: "operations",
    iconSvgPath: getIconInnerSvg("live"),
    render: (vm, q, extras) =>
      renderLiveConsoleSection(
        sortedRepositoryNames(vm),
        Boolean(extras.hilEnabled),
        summarizeLiveOutcomes(vm, q),
        vm.snapshot.orgVariables,
      ),
  }),
  defineHub({
    id: "diagnostics",
    label: HUB_LABELS.diagnostics,
    group: "system",
    iconSvgPath: getIconInnerSvg("diagnostics"),
    render: (vm, q) => renderDiagnosticsHub(vm, q),
  }),
]);

export function findHubDefinition(hubId: HubId): HubDefinition<Model> {
  return HUB_REGISTRY.find((h) => h.id === hubId) ?? (HUB_REGISTRY[0] as HubDefinition<Model>);
}

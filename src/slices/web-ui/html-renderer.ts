/**
 * XSS-safe HTML dashboard renderer facade for `automation-console` loopback Web UI.
 * Delegates to the pure dashboard slice for live hubs, fragments, stylesheets, and static reports.
 */

import type { KpiRollup } from "../../shared/kpi-types.ts";
import type {
  AutomationDashboardOptions,
  BottlenecksReport,
  CollectorMetadata,
  FleetStatusReport,
  RateLimitBudgetState,
  RepoConventionSummary,
  RepoMainRedBreakdown,
  SnapshotRunRecord,
  TraceQueryReport,
  WorktreeAuditReport,
} from "../../shared/types.ts";
import {
  buildDashboardViewModel,
  buildMonitorStylesheet,
  buildStandaloneReportStylesheet,
  escapeHtml,
  renderAutomationDashboardHtml,
  renderMonitor,
  renderMonitorFragment,
} from "../dashboard/index.ts";

export { buildDashboardViewModel, escapeHtml, renderAutomationDashboardHtml };
export type RenderMonitorExtras = NonNullable<Parameters<typeof renderMonitor>[2]>;

interface DashboardRenderData {
  readonly status: FleetStatusReport;
  readonly bottlenecks: BottlenecksReport;
  readonly traces: TraceQueryReport;
  readonly worktrees?: WorktreeAuditReport | null;
  readonly budget?: RateLimitBudgetState | null;
  readonly history?: readonly KpiRollup[];
  readonly repoConventions?: readonly RepoConventionSummary[];
  readonly collector?: CollectorMetadata | null;
  readonly mainRedDurationMs?: number | null;
  readonly mainRedByRepo?: readonly RepoMainRedBreakdown[];
  readonly recentRuns?: readonly SnapshotRunRecord[];
}

export function getMonitorStylesheet(): string {
  return buildMonitorStylesheet();
}

export function getStandaloneReportStylesheet(): string {
  return buildStandaloneReportStylesheet();
}

export function renderDashboardHtml(
  data: DashboardRenderData,
  options: AutomationDashboardOptions = {},
  params = new URLSearchParams(),
  extras: RenderMonitorExtras = {},
): string {
  return renderMonitor(
    buildDashboardViewModel(data, {
      title: "Repository automation",
      ...options,
    }),
    params,
    extras,
  );
}

export function renderDashboardFragment(
  data: DashboardRenderData,
  options: AutomationDashboardOptions = {},
  params = new URLSearchParams(),
  extras: RenderMonitorExtras = {},
): ReturnType<typeof renderMonitorFragment> {
  return renderMonitorFragment(
    buildDashboardViewModel(data, {
      title: "Repository automation",
      ...options,
    }),
    params,
    extras,
  );
}

export function renderStaticReportHtml(
  data: DashboardRenderData,
  options: AutomationDashboardOptions = {},
): string {
  return renderAutomationDashboardHtml(data, {
    title: "Repository automation",
    ...options,
  });
}

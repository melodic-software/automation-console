import type { KpiRollup } from "../../shared/kpi-types.ts";
import type {
  AutomationDashboardOptions,
  BottlenecksReport,
  CcarHealthSnapshot,
  CollectorMetadata,
  EnterpriseActionsSpendSummary,
  FleetStatusReport,
  HostSystemdSnapshot,
  LocalCapacitySnapshot,
  OrgVariablesSummary,
  RateLimitBudgetState,
  RepoConventionSummary,
  RepoMainRedBreakdown,
  SnapshotRunRecord,
  TraceQueryReport,
  WorktreeAuditReport,
} from "../../shared/types.ts";
import {
  buildDashboardViewModel,
  escapeHtml,
  renderAutomationDashboardHtml,
  renderMonitor,
} from "../dashboard/index.ts";

export { buildDashboardViewModel, escapeHtml, renderAutomationDashboardHtml };
export type RenderMonitorExtras = NonNullable<Parameters<typeof renderMonitor>[2]>;

export interface DashboardRenderData {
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
  readonly enterpriseActionsSpend?: EnterpriseActionsSpendSummary | null;
  readonly orgVariables?: OrgVariablesSummary | null;
  readonly ccarHealth?: CcarHealthSnapshot | null;
  readonly localCapacity?: LocalCapacitySnapshot | null;
  readonly hostSystemd?: HostSystemdSnapshot | null;
}

export function renderDashboardHtml(
  data: DashboardRenderData,
  options: AutomationDashboardOptions = {},
  params = new URLSearchParams(),
  extras: RenderMonitorExtras = {},
): string {
  return renderMonitor(buildDashboardViewModel(data, options), params, extras);
}

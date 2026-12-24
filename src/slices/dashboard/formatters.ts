import type { KpiRollup } from "../../shared/kpi-types.ts";
import type {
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

export type MetricTone = "ok" | "warn" | "danger" | "info" | "neutral";

export interface NormalizedDashboardSnapshot {
  readonly observedAt: string;
  readonly status: FleetStatusReport;
  readonly bottlenecks: BottlenecksReport;
  readonly traces: TraceQueryReport;
  readonly worktrees: WorktreeAuditReport | null;
  readonly budget: RateLimitBudgetState | null;
  readonly history: readonly KpiRollup[];
  readonly repoConventions: readonly RepoConventionSummary[];
  readonly collector: CollectorMetadata | null;
  readonly mainRedDurationMs: number | null;
  readonly mainRedByRepo: readonly RepoMainRedBreakdown[];
  readonly recentRuns?: readonly SnapshotRunRecord[];
  readonly enterpriseActionsSpend?: EnterpriseActionsSpendSummary | null;
  readonly orgVariables?: OrgVariablesSummary | null;
  readonly ccarHealth?: CcarHealthSnapshot | null;
  readonly localCapacity?: LocalCapacitySnapshot | null;
  readonly hostSystemd?: HostSystemdSnapshot | null;
}

export type SparklineUnit = "ms" | "ratio" | "count" | "usd";

export interface KpiCardViewModel {
  readonly id: string;
  readonly label: string;
  readonly primaryValue: string;
  readonly detail: string;
  readonly tone: MetricTone;
  readonly ratio: number | null;
  readonly sparkline: readonly number[];
  readonly sparklineUnit?: SparklineUnit | undefined;
  readonly stackedSegments?: readonly {
    readonly label: string;
    readonly value: number;
    readonly tone: MetricTone;
  }[];
}

export interface ValidationCheckItem {
  readonly id: string;
  readonly label: string;
  readonly status: "pass" | "warn" | "fail" | "info";
  readonly tone: MetricTone;
  readonly value: string;
  readonly detail: string;
  readonly detailHtml?: string;
}

export function isCollectorInitializing(collector: CollectorMetadata | null): boolean {
  return (
    collector !== null && collector.discoveryMode !== "offline" && (collector.cycleCount ?? 0) === 0
  );
}

export function apiHeadroomTone(ratio: number): "ok" | "warn" | "danger" {
  if (ratio < 0.15) return "danger";
  return ratio < 0.35 ? "warn" : "ok";
}

export function toFiniteNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

export function toNullableFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function formatDurationMs(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return "n/a";
  if (ms < 0) return "0ms";
  if (ms < 999.5) return `${Math.round(ms)}ms`;
  const seconds = ms / 1_000;
  if (seconds < 59.95) return `${seconds.toFixed(1)}s`;
  const minutes = seconds / 60;
  if (minutes < 59.95) return `${minutes.toFixed(1)}m`;
  const hours = minutes / 60;
  if (hours < 47.95) return `${hours.toFixed(1)}h`;
  const days = hours / 24;
  if (days < 365) return `${days.toFixed(1)}d`;
  const years = days / 365;
  return `${years.toFixed(1)}y`;
}

export function formatPercent(ratio: number): string {
  if (!Number.isFinite(ratio)) return "0.0%";
  return `${(ratio * 100).toFixed(1)}%`;
}

export function formatNullablePercent(ratio: number | null | undefined): string {
  return ratio == null ? "n/a" : formatPercent(ratio);
}

export function formatCompactCount(value: number): string {
  if (!Number.isFinite(value)) return "0";
  const sign = value < 0 ? "-" : "";
  const abs = Math.abs(value);
  if (abs >= 999_995_000_000) return `${sign}${(abs / 1_000_000_000_000).toFixed(2)}T`;
  if (abs >= 999_995_000) return `${sign}${(abs / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 999_950) return `${sign}${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 999.5) return `${sign}${(abs / 1_000).toFixed(1)}k`;
  const rounded = Math.round(abs);
  return rounded === 0 ? "0" : `${sign}${rounded}`;
}

const INTEGER_FORMATTER = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const USD_FORMATTER = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export function formatInteger(value: number): string {
  if (!Number.isFinite(value)) return "0";
  return INTEGER_FORMATTER.format(Math.round(value));
}

export function formatUsd(value: number): string {
  const safe = Number.isFinite(value) && value >= 0 ? value : 0;
  if (safe > 0 && safe < 0.01) return "<$0.01";
  return `$${USD_FORMATTER.format(safe)}`;
}

export function formatCompactUsd(usd: number): string {
  const safe = Number.isFinite(usd) && usd >= 0 ? usd : 0;
  if (safe < 10_000) return formatUsd(safe);
  if (safe >= 999_950_000_000) return `$${(safe / 1_000_000_000_000).toFixed(1)}T`;
  if (safe >= 999_950_000) return `$${(safe / 1_000_000_000).toFixed(1)}B`;
  if (safe >= 999_950) return `$${(safe / 1_000_000).toFixed(1)}M`;
  return `$${(safe / 1_000).toFixed(1)}k`;
}

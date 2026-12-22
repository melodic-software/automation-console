/**
 * Pure dashboard input normalization, formatters, and view-model builder.
 * Zero I/O. Reuses canonical `automation-console` reports and local KPI rollups.
 */

import {
  type ComputedKpiRollup,
  type KpiRollup,
  type KpiWasteSummary,
  type OuterLoopAdoptionSummary,
  summarizeOuterLoopAdoption,
} from "../../shared/kpi-types.ts";
import type {
  AutomationDashboardInput,
  AutomationDashboardOptions,
  AutomationDashboardSnapshotInput,
  BottlenecksReport,
  CollectionStatus,
  CollectorMetadata,
  DashboardTheme,
  DodScorecard,
  FleetStatusReport,
  RateLimitBudgetState,
  RepoConventionSummary,
  RepoMainRedBreakdown,
  SnapshotRunRecord,
  SpendBreakdownSummary,
  TraceQueryReport,
  WorktreeAuditReport,
} from "../../shared/types.ts";
import { analyzeBottlenecks } from "../bottlenecks/index.ts";
import { computeFleetStatus } from "../status/index.ts";
import { queryTraces } from "../trace/index.ts";
import { buildDodScorecard } from "./dod-scorecard.ts";
import {
  formatCompactCount,
  formatDurationMs,
  formatPercent,
  type KpiCardViewModel,
  type MetricTone,
  type NormalizedDashboardSnapshot,
  type ValidationCheckItem,
} from "./formatters.ts";
import { buildKpiCards } from "./kpi-cards.ts";
import {
  sanitizeBottlenecksReport,
  sanitizeBudgetState,
  sanitizeFleetStatus,
  sanitizeKpiRollup,
  sanitizeTraceReport,
  sanitizeWorktreeReport,
} from "./sanitize.ts";
import {
  sanitizeCollectorMetadata,
  sanitizeMainRedByRepo,
  sanitizeRepoConventions,
} from "./sanitize-conventions.ts";
import { sanitizeRecentRuns } from "./sanitize-reports.ts";
import { buildSanitizedSpendBreakdown } from "./sanitize-spend.ts";
import { type StageMetricsSummary, summarizeLifecycleStages } from "./stage-taxonomy.ts";
import { buildValidationChecks } from "./validation-checks.ts";

export type {
  AutomationDashboardInput,
  AutomationDashboardOptions,
  KpiCardViewModel,
  NormalizedDashboardSnapshot,
  ValidationCheckItem,
};
export { buildDodScorecard, formatCompactCount, formatDurationMs, formatPercent };

export interface DashboardViewModel {
  readonly schemaVersion: 1;
  readonly title: string;
  readonly subtitle: string;
  readonly theme: DashboardTheme;
  readonly observedAt: string;
  readonly overallTone: MetricTone;
  readonly overallLabel: string;
  readonly refreshIntervalSec: number | null;
  readonly apiStateUrl: string | null;
  /** Live collection state; `null` for offline snapshots and static exports. */
  readonly collection: CollectionStatus | null;
  readonly snapshot: NormalizedDashboardSnapshot;
  readonly stages: readonly StageMetricsSummary[];
  readonly dodScorecard: DodScorecard;
  readonly kpiCards: readonly KpiCardViewModel[];
  readonly validationChecks: readonly ValidationCheckItem[];
  readonly repoConventions: readonly RepoConventionSummary[];
  readonly outerLoopAdoption: OuterLoopAdoptionSummary;
  readonly spendBreakdown: SpendBreakdownSummary;
  readonly wasteSummary: KpiWasteSummary;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isKpiRollup(value: unknown): value is KpiRollup {
  return (
    isRecord(value) &&
    isRecord(value.e2eLeadTime) &&
    isRecord(value.autonomousMerge) &&
    isRecord(value.mergeQueue) &&
    isRecord(value.perfBudget)
  );
}

function isBottlenecksReport(value: unknown): value is BottlenecksReport {
  return isRecord(value) && isKpiRollup(value.kpiRollup) && Array.isArray(value.bottlenecks);
}

function isFleetStatusReport(value: unknown): value is FleetStatusReport {
  return isRecord(value) && isRecord(value.summary) && Array.isArray(value.repositories);
}

interface ExtractedSnapshotFields {
  readonly status?: FleetStatusReport | undefined;
  readonly bottlenecks?: BottlenecksReport | undefined;
  readonly traces?: TraceQueryReport | undefined;
  readonly worktrees: WorktreeAuditReport | null;
  readonly budget: RateLimitBudgetState | null;
  readonly history: readonly KpiRollup[];
  readonly repoConventions: readonly RepoConventionSummary[];
  readonly collector: CollectorMetadata | null;
  readonly mainRedDurationMs: number | null;
  readonly mainRedByRepo: readonly RepoMainRedBreakdown[];
  readonly recentRuns: readonly SnapshotRunRecord[];
}

function wrapRollupAsBottlenecks(rollup: KpiRollup, fallbackNow: string): BottlenecksReport {
  return Object.freeze({
    schemaVersion: 1 as const,
    observedAt: rollup.generatedAt || fallbackNow,
    kpiRollup: rollup,
    bottlenecks: Object.freeze([]),
  });
}

function readOptionalFiniteNonNeg(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function extractSnapshotRecord(
  snap: AutomationDashboardSnapshotInput,
  fallbackNow: string,
): ExtractedSnapshotFields {
  const bottlenecks = isBottlenecksReport(snap.bottlenecks)
    ? snap.bottlenecks
    : isKpiRollup(snap.kpiRollup)
      ? wrapRollupAsBottlenecks(snap.kpiRollup, fallbackNow)
      : undefined;
  return {
    status: isFleetStatusReport(snap.status) ? snap.status : undefined,
    bottlenecks,
    traces:
      isRecord(snap.traces) && Array.isArray(snap.traces.traces)
        ? (snap.traces as TraceQueryReport)
        : undefined,
    worktrees:
      isRecord(snap.worktrees) && Array.isArray(snap.worktrees.entries)
        ? (snap.worktrees as WorktreeAuditReport)
        : null,
    budget:
      isRecord(snap.budget) && typeof snap.budget.requestsSent === "number"
        ? (snap.budget as RateLimitBudgetState)
        : null,
    history: Array.isArray(snap.history) ? snap.history.filter(isKpiRollup) : [],
    repoConventions: Array.isArray(snap.repoConventions) ? snap.repoConventions : [],
    collector: isRecord(snap.collector) ? (snap.collector as CollectorMetadata) : null,
    mainRedDurationMs: readOptionalFiniteNonNeg(snap.mainRedDurationMs),
    mainRedByRepo: Array.isArray(snap.mainRedByRepo)
      ? sanitizeMainRedByRepo(snap.mainRedByRepo)
      : Object.freeze([]),
    recentRuns: Array.isArray(snap.recentRuns)
      ? sanitizeRecentRuns(snap.recentRuns)
      : Object.freeze([]),
  };
}

function extractInputFields(
  input: AutomationDashboardInput,
  fallbackNow: string,
): ExtractedSnapshotFields {
  const empty: ExtractedSnapshotFields = {
    worktrees: null,
    budget: null,
    history: [],
    repoConventions: [],
    collector: null,
    mainRedDurationMs: null,
    mainRedByRepo: Object.freeze([]),
    recentRuns: Object.freeze([]),
  };
  if (!isRecord(input)) return empty;
  if (input.kind === "kpi-rollup" && isKpiRollup(input.rollup)) {
    return { ...empty, bottlenecks: wrapRollupAsBottlenecks(input.rollup, fallbackNow) };
  }
  if (isKpiRollup(input)) {
    return { ...empty, bottlenecks: wrapRollupAsBottlenecks(input, fallbackNow) };
  }
  if (isBottlenecksReport(input)) return { ...empty, bottlenecks: input };
  if (isFleetStatusReport(input)) return { ...empty, status: input };
  return extractSnapshotRecord(input as AutomationDashboardSnapshotInput, fallbackNow);
}

function firstNonEmptyString(values: readonly (string | undefined)[]): string | undefined {
  for (const v of values) {
    if (typeof v === "string" && v.length > 0) return v;
  }
  return undefined;
}

/**
 * Normalize full or partial automation-console snapshots, KPI rollups, or reports into one canonical structure.
 */
export function normalizeDashboardSnapshot(
  input: AutomationDashboardInput,
  options: AutomationDashboardOptions = {},
): NormalizedDashboardSnapshot {
  const fallbackNow = options.generatedAt ?? new Date().toISOString();
  const raw = extractInputFields(input, fallbackNow);
  const observedAt =
    firstNonEmptyString([
      options.generatedAt,
      raw.status?.observedAt,
      raw.bottlenecks?.observedAt,
      raw.traces?.observedAt,
    ]) ?? fallbackNow;

  const resolvedStatus = raw.status
    ? sanitizeFleetStatus(raw.status, observedAt)
    : computeFleetStatus([], { observedAt });
  const resolvedBottlenecks = raw.bottlenecks
    ? sanitizeBottlenecksReport(raw.bottlenecks, observedAt)
    : analyzeBottlenecks({ events: [], repoSnapshots: [], observedAt });
  const resolvedTraces = raw.traces
    ? sanitizeTraceReport(raw.traces, observedAt)
    : queryTraces([], { observedAt });
  const resolvedHistory =
    raw.history.length > 0
      ? raw.history.map((item) => sanitizeKpiRollup(item, observedAt))
      : [resolvedBottlenecks.kpiRollup];
  const resolvedMainRedDurationMs =
    raw.mainRedDurationMs ??
    (typeof resolvedBottlenecks.mainRedDurationMs === "number"
      ? resolvedBottlenecks.mainRedDurationMs
      : null);
  const resolvedMainRedByRepo =
    raw.mainRedByRepo.length > 0
      ? raw.mainRedByRepo
      : sanitizeMainRedByRepo(resolvedBottlenecks.mainRedByRepo);

  return Object.freeze({
    observedAt,
    status: resolvedStatus,
    bottlenecks: resolvedBottlenecks,
    traces: resolvedTraces,
    worktrees: raw.worktrees ? sanitizeWorktreeReport(raw.worktrees, observedAt) : null,
    budget: raw.budget ? sanitizeBudgetState(raw.budget) : null,
    history: Object.freeze([...resolvedHistory]),
    repoConventions: sanitizeRepoConventions(raw.repoConventions),
    collector: raw.collector ? sanitizeCollectorMetadata(raw.collector) : null,
    mainRedDurationMs: resolvedMainRedDurationMs,
    mainRedByRepo: resolvedMainRedByRepo,
    recentRuns: raw.recentRuns,
  });
}

function hasAnyFleetActivity(snapshot: NormalizedDashboardSnapshot): boolean {
  const rollup = snapshot.bottlenecks.kpiRollup;
  return (
    snapshot.status.summary.repoCount > 0 ||
    snapshot.repoConventions.length > 0 ||
    snapshot.traces.traces.length > 0 ||
    rollup.workflowSkipRepeat.totalRuns > 0 ||
    rollup.e2eLeadTime.count > 0 ||
    rollup.autonomousMerge.totalMerges > 0
  );
}

function computeOverallHealth(
  snapshot: NormalizedDashboardSnapshot,
  stages: readonly StageMetricsSummary[],
  validationChecks: readonly ValidationCheckItem[],
): { readonly overallTone: MetricTone; readonly overallLabel: string } {
  const hasHigh =
    snapshot.bottlenecks.bottlenecks.some((b) => b.severity === "high") ||
    snapshot.status.summary.ciRegressions > 0 ||
    stages.some((s) => s.tone === "danger") ||
    validationChecks.some((c) => c.status === "fail");
  if (hasHigh) return { overallTone: "danger", overallLabel: "Action Needed" };

  const hasWarn =
    snapshot.status.repositories.some((r) => r.stale || r.gaps?.length) ||
    snapshot.bottlenecks.bottlenecks.some((b) => b.severity === "medium") ||
    snapshot.status.summary.blockedPrs > 0 ||
    stages.some((s) => s.tone === "warn") ||
    validationChecks.some((c) => c.status === "warn");
  if (hasWarn) return { overallTone: "warn", overallLabel: "Degraded" };

  if (hasAnyFleetActivity(snapshot)) return { overallTone: "ok", overallLabel: "Healthy" };
  const isInitializing =
    snapshot.collector !== null &&
    snapshot.collector.discoveryMode !== "offline" &&
    (snapshot.collector.cycleCount ?? 0) === 0;
  return {
    overallTone: "neutral",
    overallLabel: isInitializing ? "Initializing cycle #1..." : "Idle / Empty",
  };
}

function normalizeRefreshInterval(raw: number | null | undefined): number | null {
  return typeof raw === "number" && Number.isFinite(raw) && raw >= 1 ? Math.round(raw) : null;
}

/**
 * Build the complete deterministic view model for the self-contained HTML dashboard and `/api/state`.
 */
export function buildDashboardViewModel(
  input: AutomationDashboardInput,
  options: AutomationDashboardOptions = {},
): DashboardViewModel {
  const snapshot = normalizeDashboardSnapshot(input, options);
  const stages = summarizeLifecycleStages(
    snapshot.traces,
    snapshot.status,
    snapshot.bottlenecks.kpiRollup,
    snapshot.repoConventions,
  );
  const dodScorecard = buildDodScorecard(snapshot, stages);
  const kpiCards = buildKpiCards(snapshot);
  const validationChecks = buildValidationChecks(snapshot);
  const { overallTone, overallLabel } = computeOverallHealth(snapshot, stages, validationChecks);
  const sanitizedRollup = sanitizeKpiRollup(
    snapshot.bottlenecks.kpiRollup,
    snapshot.observedAt,
  ) as ComputedKpiRollup;
  const spendBreakdown =
    snapshot.bottlenecks.spendBreakdown ?? buildSanitizedSpendBreakdown(sanitizedRollup);
  const wasteSummary = snapshot.bottlenecks.wasteSummary ?? sanitizedRollup.wasteSummary;

  return Object.freeze({
    schemaVersion: 1 as const,
    title: options.title ?? "Repository automation",
    subtitle: options.subtitle ?? "Read-only repository activity and checks",
    theme: options.theme ?? "auto",
    observedAt: snapshot.observedAt,
    overallTone,
    overallLabel,
    refreshIntervalSec: normalizeRefreshInterval(options.refreshIntervalSec),
    apiStateUrl: options.apiStateUrl ?? null,
    collection: snapshot.collector?.collection ?? null,
    snapshot,
    stages,
    dodScorecard,
    kpiCards,
    validationChecks,
    repoConventions: snapshot.repoConventions,
    outerLoopAdoption: summarizeOuterLoopAdoption(snapshot.repoConventions),
    spendBreakdown,
    wasteSummary,
  });
}

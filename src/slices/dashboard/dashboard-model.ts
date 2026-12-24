import { isPlainObject } from "../../shared/guards.ts";
import {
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
import { optNonNegNum } from "./coerce.ts";
import { buildDodScorecard } from "./dod-scorecard.ts";
import {
  formatCompactCount,
  formatDurationMs,
  formatPercent,
  isCollectorInitializing,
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
import { sanitizeHostObservability } from "./sanitize-needs-you.ts";
import {
  sanitizeCcarHealth,
  sanitizeEnterpriseActionsSpend,
  sanitizeOrgVariables,
} from "./sanitize-observability.ts";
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
  readonly generatedAt: string;
  readonly overallTone: MetricTone;
  readonly overallLabel: string;
  readonly refreshIntervalSec: number | null;
  readonly apiStateUrl: string | null;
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

function isKpiRollup(value: unknown): value is KpiRollup {
  return (
    isPlainObject(value) &&
    isPlainObject(value.e2eLeadTime) &&
    isPlainObject(value.autonomousMerge) &&
    isPlainObject(value.mergeQueue) &&
    isPlainObject(value.perfBudget)
  );
}

function isBottlenecksReport(value: unknown): value is BottlenecksReport {
  return isPlainObject(value) && isKpiRollup(value.kpiRollup) && Array.isArray(value.bottlenecks);
}

function isFleetStatusReport(value: unknown): value is FleetStatusReport {
  return isPlainObject(value) && isPlainObject(value.summary) && Array.isArray(value.repositories);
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
  readonly enterpriseActionsSpend: AutomationDashboardSnapshotInput["enterpriseActionsSpend"];
  readonly orgVariables: AutomationDashboardSnapshotInput["orgVariables"];
  readonly ccarHealth: AutomationDashboardSnapshotInput["ccarHealth"];
  readonly localCapacity: AutomationDashboardSnapshotInput["localCapacity"];
  readonly hostSystemd: AutomationDashboardSnapshotInput["hostSystemd"];
}

function wrapRollupAsBottlenecks(rollup: KpiRollup, fallbackNow: string): BottlenecksReport {
  return Object.freeze({
    schemaVersion: 1 as const,
    observedAt: rollup.generatedAt || fallbackNow,
    kpiRollup: rollup,
    bottlenecks: Object.freeze([]),
  });
}

function extractAuxSnapshotFields(snap: AutomationDashboardSnapshotInput) {
  return {
    collector: isPlainObject(snap.collector) ? (snap.collector as CollectorMetadata) : null,
    mainRedDurationMs: optNonNegNum(snap.mainRedDurationMs),
    mainRedByRepo: sanitizeMainRedByRepo(snap.mainRedByRepo),
    recentRuns: sanitizeRecentRuns(snap.recentRuns),
    enterpriseActionsSpend: snap.enterpriseActionsSpend ?? null,
    orgVariables: snap.orgVariables ?? null,
    ccarHealth: snap.ccarHealth ?? null,
    localCapacity: snap.localCapacity ?? null,
    hostSystemd: snap.hostSystemd ?? null,
  };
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
      isPlainObject(snap.traces) && Array.isArray(snap.traces.traces)
        ? (snap.traces as TraceQueryReport)
        : undefined,
    worktrees:
      isPlainObject(snap.worktrees) && Array.isArray(snap.worktrees.entries)
        ? (snap.worktrees as WorktreeAuditReport)
        : null,
    budget:
      isPlainObject(snap.budget) && typeof snap.budget.requestsSent === "number"
        ? (snap.budget as RateLimitBudgetState)
        : null,
    history: Array.isArray(snap.history) ? snap.history.filter(isKpiRollup) : [],
    repoConventions: Array.isArray(snap.repoConventions) ? snap.repoConventions : [],
    ...extractAuxSnapshotFields(snap),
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
    enterpriseActionsSpend: null,
    orgVariables: null,
    ccarHealth: null,
    localCapacity: null,
    hostSystemd: null,
  };
  if (!isPlainObject(input)) return empty;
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
    raw.mainRedDurationMs ?? resolvedBottlenecks.mainRedDurationMs ?? null;
  const resolvedMainRedByRepo =
    raw.mainRedByRepo.length > 0
      ? raw.mainRedByRepo
      : sanitizeMainRedByRepo(resolvedBottlenecks.mainRedByRepo);

  const enterpriseActionsSpend = sanitizeEnterpriseActionsSpend(
    raw.enterpriseActionsSpend,
    observedAt,
  );
  const orgVariables = sanitizeOrgVariables(raw.orgVariables, observedAt);
  const ccarHealth = sanitizeCcarHealth(raw.ccarHealth, observedAt);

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
    ...(enterpriseActionsSpend ? { enterpriseActionsSpend } : {}),
    ...(orgVariables ? { orgVariables } : {}),
    ...(ccarHealth ? { ccarHealth } : {}),
    ...sanitizeHostObservability(raw.localCapacity, raw.hostSystemd, observedAt),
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
  return {
    overallTone: "neutral",
    overallLabel: isCollectorInitializing(snapshot.collector)
      ? "Initializing cycle #1..."
      : "Idle / Empty",
  };
}

function normalizeRefreshInterval(raw: number | null | undefined): number | null {
  return typeof raw === "number" && Number.isFinite(raw) && raw >= 1 ? Math.round(raw) : null;
}

function resolveSpendAndWaste(
  snapshot: NormalizedDashboardSnapshot,
): Pick<DashboardViewModel, "spendBreakdown" | "wasteSummary"> {
  const { spendBreakdown, wasteSummary, kpiRollup } = snapshot.bottlenecks;
  const enterpriseActionsSpend = snapshot.enterpriseActionsSpend ?? undefined;
  if (spendBreakdown && wasteSummary) {
    const mergedSpend =
      enterpriseActionsSpend && !spendBreakdown.enterpriseActionsSpend
        ? Object.freeze({ ...spendBreakdown, enterpriseActionsSpend })
        : spendBreakdown;
    return { spendBreakdown: mergedSpend, wasteSummary };
  }
  const rollup = sanitizeKpiRollup(kpiRollup, snapshot.observedAt);
  const baseSpend = spendBreakdown ?? buildSanitizedSpendBreakdown(rollup);
  const mergedSpend =
    enterpriseActionsSpend && !baseSpend.enterpriseActionsSpend
      ? Object.freeze({ ...baseSpend, enterpriseActionsSpend })
      : baseSpend;
  return {
    spendBreakdown: mergedSpend,
    wasteSummary: wasteSummary ?? rollup.wasteSummary,
  };
}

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
  const { spendBreakdown, wasteSummary } = resolveSpendAndWaste(snapshot);

  return Object.freeze({
    schemaVersion: 1 as const,
    title: options.title ?? "Repository automation",
    subtitle: options.subtitle ?? "Read-only repository activity and checks",
    theme: options.theme ?? "auto",
    observedAt: snapshot.observedAt,
    generatedAt: options.generatedAt ?? new Date().toISOString(),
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

import type { CcarHealthSnapshot } from "./ccar-types.ts";
import type { PrSnapshotIR, PrVerdict, StackFrontierVerdict } from "./contracts/index.ts";
import type { EnterpriseActionsSpendSummary } from "./enterprise-actions-spend.ts";
import type {
  HarnessProblemEntry,
  HarnessProblemsReport,
  SnapshotRunRecord,
} from "./harness-problems.ts";
import type { HostSystemdSnapshot, LocalCapacitySnapshot } from "./host-health-types.ts";
import type { KpiRollup, SpendBreakdownSummary } from "./kpi-types.ts";
import type { PrSignalMetadata, WorkStatusIssueSignal } from "./needs-you-signals.ts";
import type { OrgVariablesSummary } from "./org-variables.ts";
import type {
  CollectorErrorEntry,
  RepoConventionSummary,
  RepositoryEvidence,
} from "./registry-types.ts";

export type {
  CollectorErrorEntry,
  CoverageGap,
  DiscoveredLabel,
  DiscoveredWorkflow,
  MonitoredRepoConfig,
  OrgRegistrySnapshot,
  RepoCapabilities,
  RepoConventionSummary,
  RepoLiveMetadata,
  RepoOwnerType,
  RepoVisibility,
  TrustedActorEntry,
  VocabularyEntry,
  WorkflowVocabulary,
} from "./registry-types.ts";
export type {
  CcarHealthSnapshot,
  EnterpriseActionsSpendSummary,
  HarnessProblemEntry,
  HarnessProblemsReport,
  HostSystemdSnapshot,
  LocalCapacitySnapshot,
  OrgVariablesSummary,
  SnapshotRunRecord,
  SpendBreakdownSummary,
};

export interface WatchPrTransition {
  readonly prNumber: number;
  readonly previousStatus: PrVerdict["status"] | null;
  readonly nextStatus: PrVerdict["status"];
  readonly ciRegressed: boolean;
  readonly ownerGateIsolated: boolean;
}

export interface WatchPrState {
  readonly schemaVersion: 1;
  readonly sequence: number;
  readonly observedAt: string;
  readonly frontier: StackFrontierVerdict;
  readonly ciRegressions: readonly number[];
  readonly ownerGatePendingPrs: readonly number[];
  readonly transitions: readonly WatchPrTransition[];
  readonly terminal: boolean;
}

export interface PrTimestampInput {
  readonly number: number;
  readonly createdAt?: string;
  readonly updatedAt?: string;
  readonly title?: string;
  readonly url?: string;
}

interface CollectionStatusBase {
  readonly pollIntervalMs: number;
  readonly effectivePollIntervalMs?: number;
  readonly budgetReserve: number;
  readonly source: "app" | "config";
  readonly message: string;
  readonly updatedAt?: string;
}
export type CollectionStatus =
  | (CollectionStatusBase & { readonly state: "active"; readonly enabled: true })
  | (CollectionStatusBase & { readonly state: "paused"; readonly enabled: false })
  | (CollectionStatusBase & {
      readonly state: "budget-reserve";
      readonly enabled: true;
      readonly resumeAt?: string;
    });

export type CollectionSettingsUpdate =
  | { readonly kind: "reset" }
  | { readonly kind: "patch"; readonly enabled: boolean; readonly pollIntervalMs?: number }
  | { readonly kind: "patch"; readonly enabled?: boolean; readonly pollIntervalMs: number };

export interface CollectorMetadata {
  readonly collection?: CollectionStatus;
  readonly completedAt?: string;
  readonly lastCycleAt?: string;
  readonly latestEventAt?: string;
  readonly lastSuccessAt?: string;
  readonly startedAt?: string;
  readonly since?: string;
  readonly cacheEntries?: number;
  readonly historyLimits?: readonly CollectorErrorEntry[];
  readonly durationsMs?: Readonly<Record<string, number>>;
  readonly discoveryMode: "org" | "user" | "enterprise" | "multi" | "configured" | "offline";
  readonly org?: string;
  readonly webBaseUrl?: string;
  readonly pollIntervalMs?: number;
  readonly tokenSource?: string;
  readonly cycleCount?: number;
  readonly errors: readonly CollectorErrorEntry[];
}

export interface UnattendedMergeDemotion {
  readonly number: number;
  readonly signal: string;
  readonly sha: string;
  readonly title: string;
  readonly url?: string;
  readonly createdAt?: string;
}

export interface RepoSnapshotInput extends RepositoryEvidence {
  readonly owner: string;
  readonly repo: string;
  readonly defaultBranch?: string;
  readonly observedAt: string;
  readonly prs: readonly PrSnapshotIR[];
  readonly prTimestamps?: readonly PrTimestampInput[];
  readonly prSignals?: readonly PrSignalMetadata[];
  readonly openReadyIssues?: number;
  readonly workStatusIssues?: readonly WorkStatusIssueSignal[];
  readonly activeWipSlots?: number;
  readonly maxConcurrent?: number;
  readonly convention?: RepoConventionSummary;
  readonly unattendedMergeDemotions?: readonly UnattendedMergeDemotion[];
}

export interface RepoFleetStatus extends RepositoryEvidence {
  readonly repository: string;
  readonly observedAt: string;
  readonly prCount: number;
  readonly readyCount: number;
  readonly waitingCount: number;
  readonly blockedCount: number;
  readonly frontierPr: number | null;
  readonly ciRegressions: readonly number[];
  readonly ownerGatePendingPrs: readonly number[];
  readonly openReadyIssues: number;
  readonly activeWipSlots: number;
  readonly maxConcurrent: number;
  readonly oldestPrAgeMs?: number | null;
  readonly stalePrCount?: number;
  readonly prTimestamps?: readonly PrTimestampInput[];
  readonly prSignals?: readonly PrSignalMetadata[];
  /** Draft PR numbers. Verdicts report only the winning blocker, which can hide draft state. */
  readonly draftPrNumbers?: readonly number[];
  readonly workStatusIssues?: readonly WorkStatusIssueSignal[];
  readonly unattendedMergeDemotions?: readonly UnattendedMergeDemotion[];
  readonly verdicts: readonly PrVerdict[];
}

export interface FleetStatusReport {
  readonly schemaVersion: 1;
  readonly observedAt: string;
  readonly summary: {
    readonly repoCount: number;
    readonly totalPrs: number;
    readonly readyPrs: number;
    readonly waitingPrs: number;
    readonly blockedPrs: number;
    readonly ciRegressions: number;
    readonly ownerGatePendingPrs: number;
  };
  readonly repositories: readonly RepoFleetStatus[];
}

export interface PerfBudgetOffender {
  readonly budgetMs?: number;
  readonly job: string;
  readonly repository: string;
  readonly durationMs: number;
  readonly url?: string;
  readonly recordKind?: "job" | "run";
  readonly queueWaitMs?: number;
  readonly interJobHopWaitMs?: number;
  readonly recordedAt?: string;
}

export interface MainRedInterval {
  readonly startAt: string;
  readonly endAt: string;
  readonly durationMs: number;
}

export interface RepoMainRedBreakdown {
  readonly repository: string;
  readonly durationMs: number;
  readonly intervals: readonly MainRedInterval[];
  readonly currentlyRed?: boolean;
  readonly rollsOffAt?: string | null;
  readonly nextRollOffAt?: string | null;
}

export interface RunnerQueueWaitSummary {
  readonly sampleCount: number;
  readonly breachCount: number;
  readonly p50Ms: number | null;
  readonly p95Ms: number | null;
  readonly maxMs: number | null;
  readonly thresholdMs: number;
  readonly sustained: boolean;
  readonly hopSampleCount?: number;
  readonly p50HopWaitMs?: number | null;
  readonly p95HopWaitMs?: number | null;
  readonly maxHopWaitMs?: number | null;
}

export interface BottleneckFinding {
  readonly id: string;
  readonly category:
    | "lead-time"
    | "skip-repeat"
    | "ci-hold-churn"
    | "merge-queue"
    | "concurrency"
    | "tokens"
    | "revert-rate"
    | "review-rounds"
    | "eval-baseline"
    | "perf-budget"
    | "runner-queue-wait"
    | "runner-waste"
    | "harness-problems"
    | "pr-blocker"
    | "draft-pr"
    | "pr-age";
  readonly severity: "high" | "medium" | "low";
  readonly summary: string;
  readonly metricValue: number;
  readonly repository?: string;
  readonly metric?: string;
  readonly threshold?: number;
  readonly topOffenders?: readonly PerfBudgetOffender[];
}

export type DodStatus = "pass" | "fail" | "pending";

export interface DodKpiItem {
  readonly id: string;
  readonly label: string;
  readonly target: string;
  readonly currentValue: string;
  readonly status: DodStatus;
  readonly tone: "ok" | "warn" | "danger" | "neutral";
  readonly detail: string;
}

export interface DodScorecard {
  readonly programRef: string;
  readonly passedCount: number;
  readonly failedCount: number;
  readonly pendingCount: number;
  readonly totalCount: number;
  readonly overallStatus: DodStatus;
  readonly items: readonly DodKpiItem[];
}

export interface BottlenecksReport {
  readonly schemaVersion: 1;
  readonly observedAt: string;
  readonly kpiRollup: KpiRollup;
  readonly bottlenecks: readonly BottleneckFinding[];
  readonly mainRedDurationMs?: number | null;
  readonly mainRedByRepo?: readonly RepoMainRedBreakdown[];
  readonly mainRedIncompleteRepos?: readonly string[];
  readonly incompleteRepos?: readonly string[];
  readonly runnerQueueWait?: RunnerQueueWaitSummary;
  readonly harnessProblems?: HarnessProblemsReport;
  readonly spendBreakdown?: SpendBreakdownSummary;
  readonly wasteSummary?: import("./kpi-types.ts").KpiWasteSummary;
}

export interface TraceSpanNode {
  readonly spanId: string;
  readonly parentSpanId: string | null;
  readonly name: string;
  readonly stage: string;
  readonly lane: string;
  readonly status: string;
  readonly durationMs: number | null;
  readonly recordedAt: string;
  readonly repository?: string;
  readonly runId?: string;
  readonly entityKind?: string;
  readonly entityId?: string;
}

interface TraceDiagnostics {
  readonly selfParentedCount: number;
  readonly orphanedParentCount: number;
}

export interface CorrelatedTraceTimeline {
  readonly traceId: string;
  readonly entityKind: string | null;
  readonly entityId: string | null;
  readonly spanCount: number;
  readonly orphanedParentCount?: number;
  readonly spans: readonly TraceSpanNode[];
}

export interface TraceQueryReport {
  readonly schemaVersion: 1;
  readonly observedAt: string;
  readonly diagnostics?: TraceDiagnostics;
  readonly traces: readonly CorrelatedTraceTimeline[];
}

export interface WorktreeAuditEntry {
  readonly repository?: string;
  readonly statusChecked?: boolean;
  readonly path: string;
  readonly branch: string;
  readonly headSha: string;
  readonly dirty: boolean;
  readonly detached: boolean;
  readonly locked: boolean;
  readonly stale: boolean;
  readonly reasons: readonly string[];
}

export interface WorktreeAuditReport {
  readonly schemaVersion: 1;
  readonly observedAt: string;
  readonly readOnly: true;
  readonly totalWorktrees: number;
  readonly dirtyCount: number;
  readonly staleCount: number;
  readonly lockedCount: number;
  readonly uncheckedCount?: number;
  readonly entries: readonly WorktreeAuditEntry[];
}

export interface RateLimitBudgetState {
  readonly requestsSent: number;
  readonly notModifiedHits: number;
  readonly remaining: number | null;
  readonly limit: number | null;
  readonly resetAtIso: string | null;
  readonly peakUtilizationRatio: number;
}

export type DashboardTheme = "auto" | "dark" | "light";

export interface AutomationDashboardOptions {
  readonly title?: string;
  readonly subtitle?: string;
  readonly theme?: DashboardTheme;
  readonly generatedAt?: string;
  readonly refreshIntervalSec?: number | null;
  readonly apiStateUrl?: string;
  readonly webBaseUrl?: string;
  readonly served?: boolean;
}

export interface AutomationDashboardSnapshotInput {
  readonly status?: FleetStatusReport;
  readonly bottlenecks?: BottlenecksReport;
  readonly traces?: TraceQueryReport;
  readonly worktrees?: WorktreeAuditReport | null;
  readonly budget?: RateLimitBudgetState | null;
  readonly kpiRollup?: KpiRollup;
  readonly history?: readonly KpiRollup[];
  readonly repoConventions?: readonly RepoConventionSummary[];
  readonly collector?: CollectorMetadata | null;
  readonly mainRedDurationMs?: number | null;
  readonly mainRedByRepo?: readonly RepoMainRedBreakdown[];
  readonly mainRedIncompleteRepos?: readonly string[];
  readonly incompleteRepos?: readonly string[];
  readonly recentRuns?: readonly SnapshotRunRecord[];
  readonly enterpriseActionsSpend?: EnterpriseActionsSpendSummary | null;
  readonly orgVariables?: OrgVariablesSummary | null;
  readonly ccarHealth?: CcarHealthSnapshot | null;
  readonly localCapacity?: LocalCapacitySnapshot | null;
  readonly hostSystemd?: HostSystemdSnapshot | null;
}

export type AutomationDashboardInput =
  | AutomationDashboardSnapshotInput
  | KpiRollup
  | BottlenecksReport
  | FleetStatusReport
  | { readonly kind: "kpi-rollup"; readonly rollup: KpiRollup }
  | null
  | undefined;

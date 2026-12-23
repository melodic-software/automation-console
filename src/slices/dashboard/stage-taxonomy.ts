/**
 * Canonical 7-stage automation lifecycle taxonomy derived from shared capability contracts.
 * Zero I/O, zero dual lane taxonomies, zero legacy retired lane names.
 */

import { CAPABILITY_METADATA, type CapabilityId } from "../../shared/contracts/index.ts";
import { computePercentile } from "../../shared/kpi-rollup.ts";
import type { KpiRollup } from "../../shared/kpi-types.ts";
import { resolveLifecycleStage } from "../../shared/taxonomy-resolver.ts";
import type {
  FleetStatusReport,
  RepoConventionSummary,
  TraceQueryReport,
  TraceSpanNode,
} from "../../shared/types.ts";

export {
  AI_AUXILIARY_WORKFLOW_CATEGORIES,
  resolveAiWorkflowCategory,
} from "./ai-workflow-taxonomy.ts";

export type AutomationLifecycleStageId =
  "intake" | "dossier" | "work" | "pr-pipeline" | "unblock" | "merge" | "sweep";

export interface AutomationLifecycleStageDef {
  readonly id: AutomationLifecycleStageId;
  readonly workflowLane: CapabilityId;
  readonly label: string;
  readonly order: number;
}

const RAW_LIFECYCLE_STAGES: readonly AutomationLifecycleStageDef[] = [
  Object.freeze({
    id: "intake",
    workflowLane: "work-triage",
    label: "Issue intake",
    order: 1,
  }),
  Object.freeze({
    id: "dossier",
    workflowLane: "exploration",
    label: "Issue context",
    order: 2,
  }),
  Object.freeze({
    id: "work",
    workflowLane: "work-implementation",
    label: "Work",
    order: 3,
  }),
  Object.freeze({
    id: "pr-pipeline",
    workflowLane: "pull-request-review",
    label: "Pull request checks",
    order: 4,
  }),
  Object.freeze({
    id: "unblock",
    workflowLane: "pull-request-unblocking",
    label: "Resolve blockers",
    order: 5,
  }),
  Object.freeze({
    id: "merge",
    workflowLane: "pull-request-merging",
    label: "Merge",
    order: 6,
  }),
  Object.freeze({
    id: "sweep",
    workflowLane: "work-admission",
    label: "Scheduled checks",
    order: 7,
  }),
];

for (const stageDef of RAW_LIFECYCLE_STAGES) {
  if (!(stageDef.workflowLane in CAPABILITY_METADATA)) {
    throw new Error(
      `Lifecycle stage "${stageDef.id}" references unknown capability "${stageDef.workflowLane}"`,
    );
  }
}

export const AUTOMATION_LIFECYCLE_STAGES: readonly AutomationLifecycleStageDef[] =
  Object.freeze(RAW_LIFECYCLE_STAGES);

export const SUCCESS_STATUSES: ReadonlySet<string> = new Set([
  "success",
  "ok",
  "pass",
  "passed",
  "completed",
]);
export const FAILURE_STATUSES: ReadonlySet<string> = new Set([
  "failure",
  "fail",
  "failed",
  "error",
  "timeout",
  "timed_out",
  "timed-out",
]);
export const CANCELLED_STATUSES: ReadonlySet<string> = new Set([
  "cancellation",
  "cancelled",
  "canceled",
]);
export const SKIP_STATUSES: ReadonlySet<string> = new Set(["skip", "skipped"]);

/**
 * Resolve a trace span's `(stage, lane)` pair to one of the 7 canonical lifecycle stages.
 */
export function resolveLifecycleStageId(
  stage: string,
  lane: string,
): AutomationLifecycleStageId | null {
  return resolveLifecycleStage(stage, lane);
}

export interface StageMetricsSummary {
  readonly id: AutomationLifecycleStageId;
  readonly workflowLane: string;
  readonly label: string;
  readonly order: number;
  readonly spanCount: number;
  readonly successCount: number;
  readonly failureCount: number;
  readonly cancelledCount: number;
  readonly skipCount: number;
  readonly avgDurationMs: number | null;
  readonly p90DurationMs: number | null;
  readonly durationsMs: readonly number[];
  readonly fleetSignal: string;
  readonly tone: "ok" | "warn" | "danger" | "neutral";
}

function countReposEnablingStage(
  stageId: AutomationLifecycleStageId,
  conventions: readonly RepoConventionSummary[],
): number {
  let count = 0;
  for (const repo of conventions) {
    if (!repo.hasAutomationConfig) continue;
    const activeStages =
      repo.explicitEnabledStages && repo.explicitEnabledStages.length > 0
        ? repo.explicitEnabledStages
        : repo.enabledStages;
    const matchesStage = activeStages.some(
      (enabledName) => resolveLifecycleStageId(enabledName, "") === stageId,
    );
    if (matchesStage) {
      count += 1;
    }
  }
  return count;
}

function buildFleetSignal(
  stageId: AutomationLifecycleStageId,
  status: FleetStatusReport,
  kpiRollup: KpiRollup,
  conventions: readonly RepoConventionSummary[] = [],
): string {
  const totalOpenReadyIssues = status.repositories.reduce((sum, r) => sum + r.openReadyIssues, 0);
  const activeWip = status.repositories.reduce((sum, r) => sum + r.activeWipSlots, 0);
  const maxWip = status.repositories.reduce((sum, r) => sum + r.maxConcurrent, 0);
  const configuredCount = conventions.filter((c) => c.hasAutomationConfig).length;
  const coverage =
    configuredCount > 0
      ? ` (${countReposEnablingStage(stageId, conventions)}/${configuredCount} repos)`
      : "";

  switch (stageId) {
    case "intake":
      return `${totalOpenReadyIssues} ready issues${coverage}`;
    case "dossier":
      return `${status.summary.repoCount} repos tracked${coverage}`;
    case "work":
      return maxWip > 0
        ? `${activeWip}/${maxWip} PRs / limit${coverage}`
        : `0 PRs / limit${coverage}`;
    case "pr-pipeline":
      return `${status.summary.totalPrs} open PRs${coverage}`;
    case "unblock":
      return `${status.summary.blockedPrs} blocked, ${status.summary.ciRegressions} CI reg${coverage}`;
    case "merge":
      return `${status.summary.readyPrs} ready, ${kpiRollup.autonomousMerge.totalMerges} merged${coverage}`;
    case "sweep":
      return `${kpiRollup.workflowSkipRepeat.totalRuns} total runs${coverage}`;
  }
}

function createStageBucket() {
  return {
    spanCount: 0,
    successCount: 0,
    failureCount: 0,
    cancelledCount: 0,
    skipCount: 0,
    otherNonSuccessCount: 0,
    durationsMs: [] as number[],
  };
}

type StageBucket = ReturnType<typeof createStageBucket>;

function tallySpan(bucket: StageBucket, span: TraceSpanNode): void {
  bucket.spanCount += 1;
  const st = span.status.trim().toLowerCase();
  if (SUCCESS_STATUSES.has(st)) {
    bucket.successCount += 1;
  } else if (FAILURE_STATUSES.has(st)) {
    bucket.failureCount += 1;
  } else if (CANCELLED_STATUSES.has(st)) {
    bucket.cancelledCount += 1;
  } else if (SKIP_STATUSES.has(st)) {
    bucket.skipCount += 1;
  } else {
    bucket.otherNonSuccessCount += 1;
  }
  if (
    typeof span.durationMs === "number" &&
    Number.isFinite(span.durationMs) &&
    span.durationMs > 0
  ) {
    bucket.durationsMs.push(span.durationMs);
  }
}

function resolveStageTone(
  stageId: AutomationLifecycleStageId,
  bucket: StageBucket,
  status: FleetStatusReport,
): StageMetricsSummary["tone"] {
  const { spanCount, failureCount } = bucket;
  if (failureCount > 0 && failureCount / spanCount >= 0.15) return "danger";
  const hasBlockedWork =
    stageId === "unblock" && (status.summary.blockedPrs > 0 || status.summary.ciRegressions > 0);
  const nonSuccessCount =
    failureCount + bucket.cancelledCount + bucket.skipCount + bucket.otherNonSuccessCount;
  if (hasBlockedWork || nonSuccessCount > 0) return "warn";
  return bucket.successCount > 0 ? "ok" : "neutral";
}

/**
 * Aggregate correlated trace spans and fleet status into ordered 7-stage lifecycle summaries.
 */
export function summarizeLifecycleStages(
  traces: TraceQueryReport,
  status: FleetStatusReport,
  kpiRollup: KpiRollup,
  repoConventions: readonly RepoConventionSummary[] = [],
): readonly StageMetricsSummary[] {
  const buckets = new Map(
    AUTOMATION_LIFECYCLE_STAGES.map((def) => [def.id, createStageBucket()] as const),
  );

  for (const trace of traces.traces) {
    for (const span of trace.spans) {
      const stageId = resolveLifecycleStageId(span.stage, span.lane);
      if (!stageId) continue;
      const bucket = buckets.get(stageId);
      if (!bucket) continue;
      tallySpan(bucket, span);
    }
  }

  return Object.freeze(
    AUTOMATION_LIFECYCLE_STAGES.map((def) => {
      const bucket = buckets.get(def.id) ?? createStageBucket();
      const {
        spanCount,
        successCount,
        failureCount,
        cancelledCount,
        skipCount,
        durationsMs: durations,
      } = bucket;
      const avgDurationMs =
        durations.length > 0
          ? Math.round(durations.reduce((sum, val) => sum + val, 0) / durations.length)
          : null;
      const p90DurationMs = computePercentile(durations, 90);

      const tone = resolveStageTone(def.id, bucket, status);

      return Object.freeze({
        id: def.id,
        workflowLane: def.workflowLane,
        label: def.label,
        order: def.order,
        spanCount,
        successCount,
        failureCount,
        cancelledCount,
        skipCount,
        avgDurationMs,
        p90DurationMs,
        durationsMs: Object.freeze([...durations]),
        fleetSignal: buildFleetSignal(def.id, status, kpiRollup, repoConventions),
        tone,
      });
    }),
  );
}

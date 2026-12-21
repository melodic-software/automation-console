/**
 * Pure GitHub Actions workflow run, artifact record, closed PR, and open PR CI-hold
 * event mappers for `slices/daemon/telemetry-collector.ts`.
 */

import { DEFAULT_ORG_REGISTRY } from "../../shared/registry-defaults.ts";
import type { OrgRegistrySnapshot } from "../../shared/types.ts";
import {
  extractExecutionDurationMs,
  extractQueueWaitMs,
  extractWorkflowRunTiming,
  type JobLevelTimingSummary,
} from "./artifact-timing.ts";
import {
  flushMergeQueueGroups,
  isMergeQueueGateWorkflow,
  MERGE_QUEUE_NON_GATING_WORKFLOWS,
  type MergeQueueRunEntry,
} from "./merge-queue-gates.ts";
import { buildSnapshotPrCiHoldEvents, mapClosedPrsToEvents } from "./pr-event-mappers.ts";
import type { RunBillingSummary } from "./run-billing-fetcher.ts";
import { buildSyntheticRunSpan } from "./synthetic-run-span.ts";
import {
  AI_WORKFLOW_MAP,
  AUTOMATION_WORKFLOW_MAP,
  classifyWorkflowStem,
} from "./workflow-taxonomy.ts";

export {
  AI_WORKFLOW_MAP,
  AUTOMATION_WORKFLOW_MAP,
  buildSnapshotPrCiHoldEvents,
  isMergeQueueGateWorkflow,
  MERGE_QUEUE_NON_GATING_WORKFLOWS,
  mapClosedPrsToEvents,
};

const PERF_CHECK_WORKFLOWS = new Set(["pr-require-checks", "run-checks"]);

export function extractWorkflowStem(run: Record<string, unknown>): string {
  if (typeof run.path === "string" && run.path.trim() !== "") {
    const base = run.path.trim().split("/").pop() ?? "";
    const stem = base.replace(/\.ya?ml$/iu, "").toLowerCase();
    if (stem) return stem;
  }
  if (typeof run.name === "string" && run.name.trim() !== "") {
    return run.name
      .trim()
      .toLowerCase()
      .split(/[^a-z0-9]+/u)
      .filter(Boolean)
      .join("-");
  }
  return "";
}

function mapConclusion(conclusion: unknown): {
  readonly outcome: "success" | "failure" | "timeout" | "skip" | "cancellation";
  readonly taskResult: "success" | "failure" | "skipped" | "cancelled";
  readonly skipped: boolean;
} {
  const norm = typeof conclusion === "string" ? conclusion.trim().toLowerCase() : "";
  if (norm === "success") return { outcome: "success", taskResult: "success", skipped: false };
  if (norm === "skipped" || norm === "neutral")
    return { outcome: "skip", taskResult: "skipped", skipped: true };
  if (norm === "cancelled")
    return { outcome: "cancellation", taskResult: "cancelled", skipped: false };
  if (norm === "timed_out") return { outcome: "timeout", taskResult: "failure", skipped: false };
  return { outcome: "failure", taskResult: "failure", skipped: false };
}

interface MapWorkflowRunsInput {
  readonly runs: readonly Record<string, unknown>[];
  readonly repoKey: string;
  readonly artifactSpanRunIds: ReadonlySet<string>;
  readonly artifactLaneOutcomeRunIds: ReadonlySet<string>;
  readonly artifactFailedSpanRunIds?: ReadonlySet<string>;
  readonly observedAt: string;
  readonly jobTimingsByRunKey?: ReadonlyMap<string, JobLevelTimingSummary>;
  readonly billingByRunId?: ReadonlyMap<number, RunBillingSummary>;
  readonly registry?: OrgRegistrySnapshot;
  readonly defaultHarness?: string;
}

interface MappedRunContext {
  readonly run: Record<string, unknown>;
  readonly repoKey: string;
  readonly runId: number;
  readonly attempt: number;
  readonly stem: string;
  readonly runName?: string;
  readonly htmlUrl?: string;
  readonly startMs: number | null;
  readonly endMs: number | null;
  readonly execDurationMs: number | null;
  readonly queueWaitMs: number | null;
  readonly jobTiming?: JobLevelTimingSummary;
  readonly recordedAt: string;
  readonly observedAt: string;
  readonly result: ReturnType<typeof mapConclusion>;
}

function isPerfCheckStem(stem: string): boolean {
  const stripped = stem.startsWith("on-") ? stem.slice(3) : stem;
  return PERF_CHECK_WORKFLOWS.has(stem) || PERF_CHECK_WORKFLOWS.has(stripped);
}

function appendPerfCheckEvents(ctx: MappedRunContext, out: Record<string, unknown>[]): void {
  const { execDurationMs, result, stem, jobTiming, repoKey, runId, attempt, htmlUrl, runName } =
    ctx;
  if (
    !isPerfCheckStem(stem) ||
    execDurationMs === null ||
    (execDurationMs <= 0 && result.skipped)
  ) {
    return;
  }
  if (jobTiming && jobTiming.jobs.length > 0) {
    for (const job of jobTiming.jobs) {
      const resolvedUrl = job.url || htmlUrl;
      out.push(
        Object.freeze({
          kind: "perf-check",
          recordKind: "job" as const,
          repository: repoKey,
          runId,
          runAttempt: attempt,
          jobId: job.id,
          jobName: job.name,
          workflow: stem,
          ...(resolvedUrl ? { url: resolvedUrl } : {}),
          durationMs: job.execDurationMs,
          execDurationMs: job.execDurationMs,
          queueWaitMs: job.queueWaitMs,
          interJobHopWaitMs: jobTiming.interJobHopWaitMs,
          recordedAt: ctx.recordedAt,
        }),
      );
    }
    return;
  }
  out.push(
    Object.freeze({
      kind: "perf-check",
      recordKind: "run" as const,
      repository: repoKey,
      runId,
      runAttempt: attempt,
      workflow: stem,
      ...(runName ? { name: runName } : {}),
      ...(htmlUrl ? { url: htmlUrl } : {}),
      durationMs: execDurationMs,
      execDurationMs,
      ...(ctx.queueWaitMs === null ? {} : { queueWaitMs: ctx.queueWaitMs }),
      recordedAt: ctx.recordedAt,
    }),
  );
}

function buildWorkflowRunEvent(
  ctx: MappedRunContext,
  mapped: { readonly lane: string; readonly stage: string; readonly category?: string },
): Record<string, unknown> {
  const includeDur = ctx.execDurationMs !== null && (ctx.execDurationMs > 0 || !ctx.result.skipped);
  const record: Record<string, unknown> = {
    kind: "workflow-run",
    repository: ctx.repoKey,
    lane: mapped.lane,
    stage: mapped.stage,
    outcome: ctx.result.outcome,
    skipped: ctx.result.skipped,
    runId: ctx.runId,
    runAttempt: ctx.attempt,
    recordedAt: ctx.recordedAt,
  };
  if (mapped.category) record.spendCategory = mapped.category;
  if (ctx.runName) record.name = ctx.runName;
  if (ctx.htmlUrl) record.url = ctx.htmlUrl;
  if (includeDur) {
    record.durationMs = ctx.execDurationMs;
    record.execDurationMs = ctx.execDurationMs;
  }
  if (ctx.queueWaitMs !== null) record.queueWaitMs = ctx.queueWaitMs;
  return Object.freeze(record);
}

function hasRunMatch(
  ids: ReadonlySet<string> | undefined,
  attemptKey: string,
  runIdStr: string,
  allowBareRunId: boolean,
): boolean {
  if (!ids) return false;
  return ids.has(attemptKey) || (allowBareRunId && ids.has(runIdStr));
}

function appendAutomationRunEvents(
  ctx: MappedRunContext,
  input: MapWorkflowRunsInput,
  out: Record<string, unknown>[],
): void {
  const classified = classifyWorkflowStem(ctx.stem, input.registry ?? DEFAULT_ORG_REGISTRY);
  if (!classified) return;
  const mapped = {
    stage: classified.rawStage,
    lane: classified.lane,
    capability: classified.capability,
    usesAgentInference: classified.usesAgentInference,
    ...(classified.spendCategory === "automation" ? {} : { category: classified.spendCategory }),
  };
  const runIdStr = String(ctx.runId);
  const attemptKey = `${runIdStr}:${ctx.attempt}`;
  const hasOutcome = hasRunMatch(input.artifactLaneOutcomeRunIds, attemptKey, runIdStr, true);
  const hasSpan = hasRunMatch(input.artifactSpanRunIds, attemptKey, runIdStr, true);
  const hasFailedSpan = hasRunMatch(
    input.artifactFailedSpanRunIds,
    attemptKey,
    runIdStr,
    ctx.attempt === 1,
  );
  const isFailed = ctx.result.outcome === "failure" || ctx.result.outcome === "timeout";

  if (!hasOutcome) out.push(buildWorkflowRunEvent(ctx, mapped));
  if (!hasSpan || (isFailed && !hasFailedSpan)) {
    const spanMapped =
      hasSpan && isFailed ? { ...mapped, lane: `${mapped.lane}:run-failure` } : mapped;
    out.push(
      buildSyntheticRunSpan({
        run: ctx.run,
        mapped: spanMapped,
        repoKey: ctx.repoKey,
        outcome: ctx.result.outcome,
        startMs: ctx.startMs,
        endMs: ctx.endMs,
        observedAt: ctx.observedAt,
        ...(input.defaultHarness ? { defaultHarness: input.defaultHarness } : {}),
      }) as unknown as Record<string, unknown>,
    );
  }
}

function appendRunnerQueueWaitEvent(ctx: MappedRunContext, out: Record<string, unknown>[]): void {
  if (ctx.result.skipped || ctx.queueWaitMs === null) return;
  const record: Record<string, unknown> = {
    kind: "runner-queue-wait",
    repository: ctx.repoKey,
    runId: ctx.runId,
    runAttempt: ctx.attempt,
    workflow: ctx.stem || "default",
    queueWaitMs: ctx.queueWaitMs,
    recordedAt: ctx.recordedAt,
  };
  if (ctx.runName) record.name = ctx.runName;
  if (ctx.htmlUrl) record.url = ctx.htmlUrl;
  if (ctx.jobTiming) {
    record.initialQueueWaitMs = ctx.jobTiming.initialQueueWaitMs;
    record.interJobHopWaitMs = ctx.jobTiming.interJobHopWaitMs;
    record.trueJobExecMs = ctx.jobTiming.trueJobExecMs;
  }
  if (ctx.execDurationMs !== null) record.execDurationMs = ctx.execDurationMs;
  out.push(Object.freeze(record));
}

function buildMappedRunContext(
  run: Record<string, unknown>,
  input: MapWorkflowRunsInput,
  base: {
    readonly runId: number;
    readonly attempt: number;
    readonly stem: string;
    readonly startMs: number | null;
    readonly endMs: number | null;
    readonly recordedAt: string;
  },
): MappedRunContext {
  const jobTiming = input.jobTimingsByRunKey?.get(`${base.runId}:${base.attempt}`);
  const htmlUrl = typeof run.html_url === "string" ? run.html_url.trim() || undefined : undefined;
  const runName = typeof run.name === "string" ? run.name.trim() || undefined : undefined;
  return {
    run,
    repoKey: input.repoKey,
    ...base,
    ...(runName ? { runName } : {}),
    ...(htmlUrl ? { htmlUrl } : {}),
    execDurationMs: jobTiming ? jobTiming.trueJobExecMs : extractExecutionDurationMs(run),
    queueWaitMs: jobTiming ? jobTiming.totalQueueWaitMs : extractQueueWaitMs(run),
    ...(jobTiming ? { jobTiming } : {}),
    observedAt: input.observedAt,
    result: mapConclusion(run.conclusion),
  };
}

function recordMergeQueueEntry(
  run: Record<string, unknown>,
  entryMeta: {
    readonly runId: number;
    readonly attempt: number;
    readonly stem: string;
    readonly completed: boolean;
    readonly durationMs: number | null;
    readonly recordedAt: string;
  },
  mqGroups: Map<string, MergeQueueRunEntry[]>,
): void {
  if (run.event !== "merge_group" || !isMergeQueueGateWorkflow(entryMeta.stem)) return;
  const rawSha = typeof run.head_sha === "string" ? run.head_sha.trim() : "";
  const groupKey = `${rawSha || `run:${entryMeta.runId}`}:${entryMeta.attempt}`;
  const bucket = mqGroups.get(groupKey) ?? [];
  bucket.push({
    runId: entryMeta.runId,
    attempt: entryMeta.attempt,
    workflow: entryMeta.stem,
    completed: entryMeta.completed,
    conclusion: run.conclusion,
    durationMs: entryMeta.completed ? entryMeta.durationMs : null,
    recordedAt: entryMeta.recordedAt,
  });
  mqGroups.set(groupKey, bucket);
}

function mapSingleWorkflowRun(
  run: Record<string, unknown>,
  input: MapWorkflowRunsInput,
  mqGroups: Map<string, MergeQueueRunEntry[]>,
  out: Record<string, unknown>[],
): void {
  if (!run || typeof run !== "object" || typeof run.id !== "number") return;
  const runId = run.id;
  const status = typeof run.status === "string" ? run.status.toLowerCase() : "";
  const { startMs, endMs, durationMs } = extractWorkflowRunTiming(run);
  const attempt =
    typeof run.run_attempt === "number" && run.run_attempt >= 1 ? Math.floor(run.run_attempt) : 1;
  const recordedAt =
    typeof run.updated_at === "string" && run.updated_at ? run.updated_at : input.observedAt;
  const stem = extractWorkflowStem(run);

  recordMergeQueueEntry(
    run,
    { runId, attempt, stem, completed: status === "completed", durationMs, recordedAt },
    mqGroups,
  );
  if (status !== "completed") return;

  const ctx = buildMappedRunContext(run, input, {
    runId,
    attempt,
    stem,
    startMs,
    endMs,
    recordedAt,
  });
  appendRunnerQueueWaitEvent(ctx, out);
  appendPerfCheckEvents(ctx, out);
  appendAutomationRunEvents(ctx, input, out);
  const billing = input.billingByRunId?.get(runId);
  if (billing) {
    out.push(
      Object.freeze({
        kind: "runner-billing",
        repository: input.repoKey,
        runId,
        runAttempt: attempt,
        workflow: stem || "default",
        totalBillableMs: billing.totalBillableMs,
        ...(billing.runDurationMs === null ? {} : { runDurationMs: billing.runDurationMs }),
        byOs: billing.byOs,
        recordedAt,
      }),
    );
  }
}

/**
 * Map GitHub Actions workflow runs into canonical KPI events and synthetic OTLP spans
 * when no richer OTel artifact exists for a given `runId`.
 */
export function mapWorkflowRunsToEvents(input: MapWorkflowRunsInput): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const mqGroups = new Map<string, MergeQueueRunEntry[]>();
  for (const run of input.runs) {
    mapSingleWorkflowRun(run, input, mqGroups, out);
  }
  flushMergeQueueGroups(mqGroups, input.repoKey, out);
  return out;
}

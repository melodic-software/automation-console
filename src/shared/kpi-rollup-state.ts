/**
 * Stateful event accumulator for console KPI rollups.
 * Zero Node builtins, zero I/O.
 */

import { createSpendBreakdownAccumulator } from "./kpi-spend-accumulator.ts";
import { selectPerfBudgetEvents } from "./perf-budget-dedupe.ts";
import { isSubscriptionIncludedCost } from "./telemetry-entity.ts";

export function ratio(numerator: number, denominator: number): number {
  if (denominator <= 0) return 0;
  return Math.round((numerator / denominator) * 10_000) / 10_000;
}

function nonNegNum(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

function readCleanId(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return typeof value === "string" ? value.trim() : "";
}

function readFirstId(ev: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    const id = readCleanId(ev[key]);
    if (id !== "") return id;
  }
  return "";
}

function readRepoPrefix(ev: Record<string, unknown>): string {
  const raw = readFirstId(ev, ["repository", "repo"]);
  return raw !== "" && raw.toLowerCase() !== "unknown" ? raw : "";
}

function readEventUsage(ev: Record<string, unknown>) {
  const usage = ev.usage as Record<string, unknown> | undefined;
  if (!usage || typeof usage !== "object") {
    return {
      hasUsage: false,
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheCreation: nonNegNum(ev.cacheCreationTokens),
      reasoning: nonNegNum(ev.reasoningTokens),
    };
  }
  return {
    hasUsage: true,
    input: nonNegNum(usage.input ?? usage.inputTokens),
    output: nonNegNum(usage.output ?? usage.outputTokens),
    cacheRead: nonNegNum(usage.cacheRead ?? usage.cacheReadTokens),
    cacheCreation: nonNegNum(
      usage.cacheCreation ??
        usage.cacheCreationTokens ??
        usage.cacheWriteTokens ??
        usage.cache_creation_input_tokens ??
        ev.cacheCreationTokens,
    ),
    reasoning: nonNegNum(
      usage.reasoning ?? usage.reasoningTokens ?? usage.reasoning_tokens ?? ev.reasoningTokens,
    ),
  };
}

export function createRollupState() {
  return {
    leadTimesMs: [] as number[],
    mqResidencyMs: [] as number[],
    perfDurationsMs: [] as number[],
    slotUtilizations: [] as number[],
    seenRunKeys: new Set<string>(),
    runHasSkip: new Set<string>(),
    runHasNonSkip: new Set<string>(),
    seenExecutionRunByKey: new Map<string, string>(),
    repeatedRunKeys: new Set<string>(),
    tokensByRun: new Map<string, number>(),
    spendAcc: createSpendBreakdownAccumulator(),
    anonymousRuns: 0,
    anonymousSkippedRuns: 0,
    anonymousRepeatRuns: 0,
    totalPrs: 0,
    ciHoldEvents: 0,
    rechecksAfterHold: 0,
    enqueuedCount: 0,
    evictedCount: 0,
    maxActiveSlots: 0,
    maxConcurrentSeen: 0,
    saturatedCount: 0,
    totalInputTokens: 0,
    totalOutputTokens: 0,
    totalCacheReadTokens: 0,
    totalCacheCreationTokens: 0,
    totalReasoningTokens: 0,
    peakLegTokens: 0,
    peakRunTokens: 0,
    peakContextTokens: 0,
    totalCostUsd: 0,
    meteredCostUsd: 0,
    subscriptionIncludedCostUsd: 0,
    totalMerges: 0,
    autonomousMerges: 0,
    laneEligibleMerges: 0,
    laneEligibleAutonomousMerges: 0,
    humanAuthoredMerges: 0,
    revertedMerges: 0,
    perfBudgetBreaches: 0,
  };
}

export type RollupState = ReturnType<typeof createRollupState>;

export function recordOutcomeRun(state: RollupState, ev: Record<string, unknown>): void {
  const runId = readCleanId(ev.runId);
  const repoPrefix = readRepoPrefix(ev);
  const workflowRunKey = runId === "" ? null : `${repoPrefix}:${runId}`;
  const isSkipped = ev.outcome === "skip" || (typeof ev.skipped === "boolean" && ev.skipped);

  if (workflowRunKey === null) {
    state.anonymousRuns += 1;
    if (isSkipped) state.anonymousSkippedRuns += 1;
  } else {
    state.seenRunKeys.add(workflowRunKey);
    if (isSkipped) state.runHasSkip.add(workflowRunKey);
    else state.runHasNonSkip.add(workflowRunKey);
  }

  if (typeof ev.repeated === "boolean" && ev.repeated) {
    if (workflowRunKey === null) state.anonymousRepeatRuns += 1;
    else state.repeatedRunKeys.add(workflowRunKey);
  }

  if (workflowRunKey !== null) {
    const lane = readCleanId(ev.lane) || readCleanId(ev.workflow);
    const stage = readCleanId(ev.stage);
    const entityKind = readCleanId(ev.entityKind);
    const entityId = readCleanId(ev.entityId);
    const headSha = readFirstId(ev, ["headSha", "head_sha"]);
    if (entityId !== "" || headSha !== "") {
      const executionKey = JSON.stringify([
        repoPrefix,
        lane || stage,
        entityKind,
        entityId,
        headSha,
      ]);
      const firstRunKey = state.seenExecutionRunByKey.get(executionKey);
      if (firstRunKey !== undefined && firstRunKey !== workflowRunKey) {
        state.repeatedRunKeys.add(workflowRunKey);
      } else if (firstRunKey === undefined) {
        state.seenExecutionRunByKey.set(executionKey, workflowRunKey);
      }
    }
  }

  const u = readEventUsage(ev);
  if (u.hasUsage) {
    state.totalInputTokens += u.input;
    state.totalOutputTokens += u.output;
    state.totalCacheReadTokens += u.cacheRead;
    state.totalCacheCreationTokens += u.cacheCreation;
    state.totalReasoningTokens += u.reasoning;
    const legTokens = u.input + u.output;
    if (legTokens > state.peakLegTokens) state.peakLegTokens = legTokens;
    const contextTokens = u.input + u.output + u.cacheRead + u.cacheCreation + u.reasoning;
    if (contextTokens > state.peakContextTokens) state.peakContextTokens = contextTokens;
    if (workflowRunKey !== null) {
      const nextRun = (state.tokensByRun.get(workflowRunKey) ?? 0) + legTokens;
      state.tokensByRun.set(workflowRunKey, nextRun);
      if (nextRun > state.peakRunTokens) state.peakRunTokens = nextRun;
    } else if (legTokens > state.peakRunTokens) {
      state.peakRunTokens = legTokens;
    }
  } else {
    if (u.cacheCreation > 0) state.totalCacheCreationTokens += u.cacheCreation;
    if (u.reasoning > 0) state.totalReasoningTokens += u.reasoning;
  }

  const costUsd = nonNegNum(ev.costUsd);
  state.totalCostUsd += costUsd;
  if (costUsd > 0) {
    if (isSubscriptionIncludedCost(ev.costSource, ev.credential, ev.credentialKind)) {
      state.subscriptionIncludedCostUsd += costUsd;
    } else {
      state.meteredCostUsd += costUsd;
    }
  }
  state.spendAcc.record(ev, {
    workflowRunKey,
    inputTokens: u.input,
    outputTokens: u.output,
    cacheReadTokens: u.cacheRead,
    cacheCreationTokens: u.cacheCreation,
    costUsd,
  });
}

function recordConcurrencySample(state: RollupState, ev: Record<string, unknown>): void {
  if (ev.scope === "repo") return;
  const active = nonNegNum(ev.activeSlots);
  const maxC = Math.max(1, nonNegNum(ev.maxConcurrent) || 1);
  if (active > state.maxActiveSlots) state.maxActiveSlots = active;
  if (maxC > state.maxConcurrentSeen) state.maxConcurrentSeen = maxC;
  state.slotUtilizations.push(Math.min(1, active / maxC));
  if (active >= maxC) state.saturatedCount += 1;
}

function recordPrMerge(state: RollupState, ev: Record<string, unknown>): void {
  state.totalMerges += 1;
  const isHumanAuthored =
    (typeof ev.humanAuthored === "boolean" && ev.humanAuthored) ||
    (typeof ev.laneEligible === "boolean" && !ev.laneEligible);
  const isAutonomous =
    typeof ev.autonomous === "boolean" &&
    ev.autonomous &&
    (typeof ev.manualIntervention !== "boolean" || !ev.manualIntervention);
  if (isAutonomous) state.autonomousMerges += 1;
  if (isHumanAuthored) {
    state.humanAuthoredMerges += 1;
  } else {
    state.laneEligibleMerges += 1;
    if (isAutonomous) state.laneEligibleAutonomousMerges += 1;
  }
  if (typeof ev.reverted === "boolean" && ev.reverted) state.revertedMerges += 1;
}

function recordPrCiHold(state: RollupState, ev: Record<string, unknown>): void {
  state.totalPrs += 1;
  const heldFallback = typeof ev.held === "boolean" && ev.held ? 1 : 0;
  state.ciHoldEvents += nonNegNum(ev.holdCount ?? heldFallback);
  state.rechecksAfterHold += nonNegNum(ev.recheckCount);
}

function recordMergeQueueEvent(state: RollupState, ev: Record<string, unknown>): void {
  state.enqueuedCount += 1;
  if (typeof ev.evicted === "boolean" && ev.evicted) state.evictedCount += 1;
  if (typeof ev.residencyMs === "number" && ev.residencyMs >= 0) {
    state.mqResidencyMs.push(ev.residencyMs);
  }
}

export function recordAuxiliaryEvent(state: RollupState, ev: Record<string, unknown>): void {
  const kind = typeof ev.kind === "string" ? ev.kind : "";
  if (kind === "e2e-lead-time") {
    if (typeof ev.leadTimeMs === "number" && ev.leadTimeMs >= 0) {
      state.leadTimesMs.push(ev.leadTimeMs);
    }
    return;
  }
  if (kind === "pr-ci-hold") recordPrCiHold(state, ev);
  else if (kind === "merge-queue") recordMergeQueueEvent(state, ev);
  else if (kind === "concurrency-sample") recordConcurrencySample(state, ev);
  else if (kind === "pr-merge") recordPrMerge(state, ev);
}

export function recordPerfBudgets(
  state: RollupState,
  normalizedEvents: readonly Record<string, unknown>[],
  perfBudgetMs: number,
): void {
  for (const ev of selectPerfBudgetEvents(normalizedEvents)) {
    const kind = typeof ev.kind === "string" ? ev.kind : "";
    if (kind === "perf-check") {
      const duration = nonNegNum(ev.durationMs);
      state.perfDurationsMs.push(duration);
      if (duration > (nonNegNum(ev.budgetMs) || perfBudgetMs)) {
        state.perfBudgetBreaches += 1;
      }
    } else if (typeof ev.durationMs === "number" && ev.durationMs >= 0) {
      state.perfDurationsMs.push(ev.durationMs);
      if (ev.durationMs > perfBudgetMs) state.perfBudgetBreaches += 1;
    }
  }
}

/**
 * Low-cardinality KPI rollup calculator and Markdown/NDJSON formatters for console telemetry.
 * Zero Node builtins, zero I/O.
 */

import { renderKpiRollupMarkdown } from "./kpi-rollup-format.ts";
import {
  createRollupState,
  finalizeRunnerBilling,
  ratio,
  recordAuxiliaryEvent,
  recordOutcomeRun,
  recordPerfBudgets,
} from "./kpi-rollup-state.ts";
import type { ComputedKpiRollup } from "./kpi-types.ts";
import { roundUsd } from "./kpi-types.ts";
import { reconcileTelemetryEvents } from "./telemetry-reconciler.ts";

export { renderKpiRollupMarkdown };

const DEFAULT_PERF_BUDGET_MS = 300_000;

function minOf(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  let best = values[0] as number;
  for (let i = 1; i < values.length; i += 1) {
    const v = values[i] as number;
    if (v < best) best = v;
  }
  return best;
}

function maxOf(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  let best = values[0] as number;
  for (let i = 1; i < values.length; i += 1) {
    const v = values[i] as number;
    if (v > best) best = v;
  }
  return best;
}

/**
 * Compute deterministic nearest-rank percentile on non-negative finite numbers.
 */
export function computePercentile(values: readonly number[], p: number): number | null {
  const clean = values
    .filter((n) => typeof n === "number" && Number.isFinite(n) && n >= 0)
    .sort((a, b) => a - b);
  if (clean.length === 0) return null;
  const clamped = Math.max(0, Math.min(100, p));
  const rank = Math.max(
    0,
    Math.min(clean.length - 1, Math.ceil((clamped / 100) * clean.length) - 1),
  );
  return clean[rank] ?? null;
}

/**
 * Compute scorecard KPI rollups from structured console telemetry events
 * (`lane-outcome`, `workflow-run`, `run-result.v1.json`, `lifecycle-event.v1.jsonl`, and KPI samples).
 */
export function computeKpiRollup(
  events: readonly Record<string, unknown>[],
  options: {
    readonly perfBudgetMs?: number | undefined;
    readonly generatedAt?: string | undefined;
    readonly preReconciled?: boolean | undefined;
  } = {},
): ComputedKpiRollup {
  const perfBudgetMs = options.perfBudgetMs ?? DEFAULT_PERF_BUDGET_MS;
  const generatedAt = options.generatedAt ?? new Date().toISOString();
  const state = createRollupState();
  const normalizedEvents = options.preReconciled ? events : reconcileTelemetryEvents(events);

  for (const ev of normalizedEvents) {
    const kind = typeof ev.kind === "string" ? ev.kind : "";
    if (kind === "lane-outcome" || kind === "workflow-run") {
      recordOutcomeRun(state, ev);
    } else {
      recordAuxiliaryEvent(state, ev);
    }
  }

  recordPerfBudgets(state, normalizedEvents, perfBudgetMs);

  const avgUtilization =
    state.slotUtilizations.length === 0
      ? 0
      : Math.round(
          (state.slotUtilizations.reduce((a, b) => a + b, 0) / state.slotUtilizations.length) *
            10_000,
        ) / 10_000;

  const totalRuns = state.seenRunKeys.size + state.anonymousRuns;
  const repeatRuns = state.repeatedRunKeys.size + state.anonymousRepeatRuns;
  let skippedRuns = state.anonymousSkippedRuns;
  for (const key of state.runHasSkip) {
    if (!state.runHasNonSkip.has(key)) skippedRuns += 1;
  }
  const breakdowns = state.spendAcc.finalize();
  const devex = state.devexAcc.finalize(computePercentile);
  const runnerBilling = finalizeRunnerBilling(state);

  return Object.freeze({
    schemaVersion: 1 as const,
    generatedAt,
    e2eLeadTime: Object.freeze({
      count: state.leadTimesMs.length,
      p50Ms: computePercentile(state.leadTimesMs, 50),
      p90Ms: computePercentile(state.leadTimesMs, 90),
      minMs: minOf(state.leadTimesMs),
      maxMs: maxOf(state.leadTimesMs),
    }),
    workflowSkipRepeat: Object.freeze({
      totalRuns,
      skippedRuns,
      skipRate: ratio(skippedRuns, totalRuns),
      repeatRuns,
      repeatRate: ratio(repeatRuns, totalRuns),
    }),
    prCiHoldChurn: Object.freeze({
      totalPrs: state.totalPrs,
      ciHoldEvents: state.ciHoldEvents,
      rechecksAfterHold: state.rechecksAfterHold,
      churnRate: ratio(state.ciHoldEvents + state.rechecksAfterHold, Math.max(1, state.totalPrs)),
    }),
    mergeQueue: Object.freeze({
      enqueuedCount: state.enqueuedCount,
      evictedCount: state.evictedCount,
      evictionRate: ratio(state.evictedCount, state.enqueuedCount),
      residencyP50Ms: computePercentile(state.mqResidencyMs, 50),
      residencyP90Ms: computePercentile(state.mqResidencyMs, 90),
    }),
    concurrencySaturation: Object.freeze({
      samples: state.slotUtilizations.length,
      maxActiveSlots: state.maxActiveSlots,
      maxConcurrent: state.maxConcurrentSeen,
      avgUtilization,
      saturatedCount: state.saturatedCount,
      saturationRate: ratio(state.saturatedCount, state.slotUtilizations.length),
    }),
    tokenUsage: Object.freeze({
      totalInputTokens: state.totalInputTokens,
      totalOutputTokens: state.totalOutputTokens,
      totalCacheReadTokens: state.totalCacheReadTokens,
      totalCacheCreationTokens: state.totalCacheCreationTokens,
      totalReasoningTokens: state.totalReasoningTokens,
      peakLegTokens: state.peakLegTokens,
      peakRunTokens: state.peakRunTokens,
      peakContextTokens: state.peakContextTokens,
      totalCostUsd: roundUsd(state.totalCostUsd),
      meteredCostUsd: roundUsd(state.meteredCostUsd),
      subscriptionIncludedCostUsd: roundUsd(state.subscriptionIncludedCostUsd),
    }),
    autonomousMerge: Object.freeze({
      totalMerges: state.totalMerges,
      autonomousMerges: state.autonomousMerges,
      humanAssistedMerges: state.totalMerges - state.autonomousMerges,
      autonomousMergeShare: ratio(state.autonomousMerges, state.totalMerges),
      laneEligibleMerges: state.laneEligibleMerges,
      laneEligibleAutonomousMerges: state.laneEligibleAutonomousMerges,
      laneEligibleManualMerges: state.laneEligibleMerges - state.laneEligibleAutonomousMerges,
      humanAuthoredMerges: state.humanAuthoredMerges,
      laneEligibleAutonomousMergeShare: ratio(
        state.laneEligibleAutonomousMerges,
        state.laneEligibleMerges,
      ),
    }),
    postMergeRevert: devex.postMergeRevert,
    perfBudget: Object.freeze({
      checksCount: state.perfDurationsMs.length,
      budgetBreaches: state.perfBudgetBreaches,
      maxDurationMs: maxOf(state.perfDurationsMs),
      p95DurationMs: computePercentile(state.perfDurationsMs, 95),
      budgetMs: perfBudgetMs,
    }),
    devexLatency: devex.devexLatency,
    reviewRounds: devex.reviewRounds,
    evalBaselines: devex.evalBaselines,
    spendByCategory: breakdowns.spendByCategory,
    spendByLane: breakdowns.spendByLane,
    spendByCredential: breakdowns.spendByCredential,
    spendByModel: breakdowns.spendByModel,
    wasteSummary: breakdowns.wasteSummary,
    ...(runnerBilling === undefined ? {} : { runnerBilling }),
  });
}

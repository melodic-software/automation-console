/**
 * Per-cycle aggregation for `slices/daemon`: fleet status, default-branch red time,
 * bottlenecks, traces, and the bounded KPI rollup history.
 */

import type { KpiRollup } from "../../shared/kpi-types.ts";
import { reconcileTelemetryEvents } from "../../shared/telemetry-reconciler.ts";
import type { RepoSnapshotInput, SnapshotRunRecord } from "../../shared/types.ts";
import { analyzeBottlenecks } from "../bottlenecks/index.ts";
import { computeFleetStatus } from "../status/index.ts";
import { queryTraces } from "../trace/index.ts";
import { computeMainRedBreakdown } from "./main-branch-red.ts";

const MAX_HISTORY_ROLLUPS = 24;
const MAX_RECENT_RUNS = 200;

function extractRecentRuns(
  records: readonly Record<string, unknown>[],
): readonly SnapshotRunRecord[] {
  const byRunId = new Map<string, SnapshotRunRecord>();
  for (const ev of reconcileTelemetryEvents(records)) {
    const kind = typeof ev.kind === "string" ? ev.kind : "";
    if (kind !== "lane-outcome" && kind !== "workflow-run") continue;
    const rawId = ev.runId;
    const runId =
      typeof rawId === "number" && Number.isFinite(rawId)
        ? String(Math.trunc(rawId))
        : typeof rawId === "string"
          ? rawId.trim()
          : "";
    if (!runId) continue;
    const repository =
      typeof ev.repository === "string" && ev.repository.trim() !== ""
        ? ev.repository.trim()
        : undefined;
    const stage =
      typeof ev.lane === "string" && ev.lane.trim() !== ""
        ? ev.lane.trim()
        : typeof ev.stage === "string" && ev.stage.trim() !== ""
          ? ev.stage.trim()
          : undefined;
    const status =
      typeof ev.outcome === "string" && ev.outcome.trim() !== "" ? ev.outcome.trim() : undefined;
    const models = Array.isArray(ev.models) ? ev.models : [];
    const model = typeof models[0] === "string" && models[0].trim() ? models[0].trim() : undefined;
    const durationMs =
      typeof ev.durationMs === "number" && Number.isFinite(ev.durationMs) && ev.durationMs >= 0
        ? ev.durationMs
        : undefined;
    const costUsd =
      typeof ev.costUsd === "number" && Number.isFinite(ev.costUsd) && ev.costUsd >= 0
        ? ev.costUsd
        : undefined;
    const recordedAt =
      typeof ev.recordedAt === "string" && ev.recordedAt.trim() !== ""
        ? ev.recordedAt.trim()
        : undefined;
    const runUrl = typeof ev.url === "string" && ev.url.trim() !== "" ? ev.url.trim() : undefined;
    const entityKind =
      typeof ev.entityKind === "string" && ev.entityKind.trim() !== ""
        ? ev.entityKind.trim()
        : undefined;
    const entityId =
      typeof ev.entityId === "string" && ev.entityId.trim() !== "" ? ev.entityId.trim() : undefined;
    const prev = byRunId.get(runId);
    const mergedCost =
      prev?.costUsd !== undefined || costUsd !== undefined
        ? Math.round(((prev?.costUsd ?? 0) + (costUsd ?? 0)) * 1_000_000) / 1_000_000
        : undefined;
    const mergedDur =
      prev?.durationMs !== undefined && (durationMs === undefined || prev.durationMs >= durationMs)
        ? prev.durationMs
        : durationMs;
    const mergedRepo = repository ?? prev?.repository;
    const mergedStage = stage ?? prev?.stage;
    const mergedStatus = status ?? prev?.status;
    const mergedModel = model ?? prev?.model;
    const mergedRecordedAt = recordedAt ?? prev?.recordedAt;
    const mergedRunUrl = runUrl ?? prev?.runUrl;
    const mergedEntityKind = entityKind ?? prev?.entityKind;
    const mergedEntityId = entityId ?? prev?.entityId;
    byRunId.set(
      runId,
      Object.freeze({
        runId,
        ...(mergedRepo === undefined ? {} : { repository: mergedRepo }),
        ...(mergedStage === undefined ? {} : { stage: mergedStage }),
        ...(mergedStatus === undefined ? {} : { status: mergedStatus }),
        ...(mergedModel === undefined ? {} : { model: mergedModel }),
        ...(mergedRecordedAt === undefined ? {} : { recordedAt: mergedRecordedAt }),
        ...(mergedDur === undefined ? {} : { durationMs: mergedDur }),
        ...(mergedCost === undefined ? {} : { costUsd: mergedCost }),
        ...(mergedRunUrl === undefined ? {} : { runUrl: mergedRunUrl }),
        ...(mergedEntityKind === undefined ? {} : { entityKind: mergedEntityKind }),
        ...(mergedEntityId === undefined ? {} : { entityId: mergedEntityId }),
      }),
    );
  }
  const sorted = [...byRunId.values()].sort(
    (a, b) =>
      (b.recordedAt ?? "").localeCompare(a.recordedAt ?? "") || a.runId.localeCompare(b.runId),
  );
  return Object.freeze(sorted.slice(0, MAX_RECENT_RUNS));
}

export interface CycleReportsInput {
  readonly snapshots: RepoSnapshotInput[];
  readonly records: Parameters<typeof computeMainRedBreakdown>[0];
  readonly observedAt: string;
  readonly history: readonly KpiRollup[];
  readonly perfBudgetMs?: number;
}

/** Build the empty reports a daemon publishes before its first cycle completes. */
export function buildInitialReports(observedAt: string, perfBudgetMs?: number) {
  return {
    status: computeFleetStatus([], { observedAt }),
    bottlenecks: analyzeBottlenecks({
      observedAt,
      ...(perfBudgetMs === undefined ? {} : { perfBudgetMs }),
    }),
    traces: queryTraces([], { observedAt }),
  };
}

/** Build every report one completed collection cycle publishes. */
export function buildCycleReports(input: CycleReportsInput) {
  const { snapshots, records, observedAt } = input;
  const mainRed = computeMainRedBreakdown(records, observedAt);
  const bottlenecks = analyzeBottlenecks({
    events: records,
    repoSnapshots: snapshots,
    observedAt,
    mainRedDurationMs: mainRed.mainRedDurationMs,
    mainRedByRepo: mainRed.mainRedByRepo,
    ...(input.perfBudgetMs === undefined ? {} : { perfBudgetMs: input.perfBudgetMs }),
  });
  return {
    status: computeFleetStatus(snapshots, { observedAt }),
    mainRed,
    bottlenecks,
    traces: queryTraces(records, { observedAt }),
    recentRuns: extractRecentRuns(records),
    history: Object.freeze([...input.history, bottlenecks.kpiRollup].slice(-MAX_HISTORY_ROLLUPS)),
  };
}

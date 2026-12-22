/**
 * Per-cycle aggregation for `slices/daemon`: fleet status, default-branch red time,
 * bottlenecks, traces, and the bounded KPI rollup history.
 */

import type { DiscloseLimitsConfig } from "../../shared/contracts/telemetry-types.ts";
import {
  extractDiscloseLimits,
  extractHarnessProblems,
  mergeHarnessProblemLists,
} from "../../shared/harness-problems.ts";
import type { KpiRollup } from "../../shared/kpi-types.ts";
import { reconcileTelemetryEvents } from "../../shared/telemetry-reconciler.ts";
import type { RepoSnapshotInput, SnapshotRunRecord } from "../../shared/types.ts";
import { analyzeBottlenecks } from "../bottlenecks/index.ts";
import { computeFleetStatus } from "../status/index.ts";
import { queryTraces } from "../trace/index.ts";
import { computeMainRedBreakdown } from "./main-branch-red.ts";

const MAX_HISTORY_ROLLUPS = 24;
const MAX_RECENT_RUNS = 200;

interface RecentRunAccumulator {
  readonly summary: SnapshotRunRecord;
  readonly attempt: number;
  readonly recordedMs: number;
}

function readTrimmed(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

function readRunId(rawId: unknown): string {
  if (typeof rawId === "number" && Number.isFinite(rawId)) return String(Math.trunc(rawId));
  return typeof rawId === "string" ? rawId.trim() : "";
}

function readRunAttempt(ev: Record<string, unknown>): number {
  for (const key of ["runAttempt", "attempt", "run_attempt"] as const) {
    const raw = ev[key];
    if (typeof raw === "number" && Number.isFinite(raw) && raw >= 1) {
      return Math.floor(raw);
    }
    if (typeof raw === "string" && /^\d+$/u.test(raw.trim())) {
      const parsed = Number(raw.trim());
      if (Number.isSafeInteger(parsed) && parsed >= 1) return parsed;
    }
  }
  return 1;
}

function readNonNegFinite(raw: unknown): number | undefined {
  return typeof raw === "number" && Number.isFinite(raw) && raw >= 0 ? raw : undefined;
}

function buildSnapshotRunRecord(fields: {
  readonly runId: string;
  readonly repository?: string | undefined;
  readonly stage?: string | undefined;
  readonly status?: string | undefined;
  readonly harness?: string | undefined;
  readonly model?: string | undefined;
  readonly recordedAt?: string | undefined;
  readonly durationMs?: number | undefined;
  readonly costUsd?: number | undefined;
  readonly runUrl?: string | undefined;
  readonly entityKind?: string | undefined;
  readonly entityId?: string | undefined;
  readonly harnessProblemsCount?: number | undefined;
  readonly harnessProblems?: readonly string[] | undefined;
  readonly discloseLimits?: DiscloseLimitsConfig | undefined;
}): SnapshotRunRecord {
  const out: Record<string, unknown> = { runId: fields.runId };
  for (const [key, val] of Object.entries(fields)) {
    if (key !== "runId" && val !== undefined) out[key] = val;
  }
  return Object.freeze(out as unknown as SnapshotRunRecord);
}

function parseRecentRunEvent(ev: Record<string, unknown>): RecentRunAccumulator | null {
  const kind = typeof ev.kind === "string" ? ev.kind : "";
  if (kind !== "lane-outcome" && kind !== "workflow-run") return null;
  const runId = readRunId(ev.runId);
  if (!runId) return null;
  const models = Array.isArray(ev.models) ? ev.models : [];
  const recordedAt = readTrimmed(ev.recordedAt);
  const recordedMs = recordedAt ? Date.parse(recordedAt) : Number.NaN;
  const problems = extractHarnessProblems(ev);
  const discloseLimits = extractDiscloseLimits(ev);
  const summary = buildSnapshotRunRecord({
    runId,
    repository: readTrimmed(ev.repository),
    stage: readTrimmed(ev.lane) ?? readTrimmed(ev.stage),
    status: readTrimmed(ev.outcome),
    harness: readTrimmed(ev.harness),
    model: readTrimmed(models[0]),
    recordedAt,
    durationMs: readNonNegFinite(ev.durationMs),
    costUsd: readNonNegFinite(ev.costUsd),
    runUrl: readTrimmed(ev.url),
    entityKind: readTrimmed(ev.entityKind),
    entityId: readTrimmed(ev.entityId),
    harnessProblemsCount: problems.count,
    harnessProblems: problems.entries,
    discloseLimits,
  });
  return {
    summary,
    attempt: readRunAttempt(ev),
    recordedMs: Number.isFinite(recordedMs) ? recordedMs : -1,
  };
}

function isIncomingRunNewer(prev: RecentRunAccumulator, next: RecentRunAccumulator): boolean {
  if (next.attempt !== prev.attempt) return next.attempt > prev.attempt;
  if (next.recordedMs !== prev.recordedMs) return next.recordedMs > prev.recordedMs;
  return false;
}

function sumOptionalCost(a: number | undefined, b: number | undefined): number | undefined {
  if (a === undefined && b === undefined) return undefined;
  return Math.round(((a ?? 0) + (b ?? 0)) * 1_000_000) / 1_000_000;
}

function maxOptionalDuration(a: number | undefined, b: number | undefined): number | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return Math.max(a, b);
}

function mergeRecentRunHarness(
  primary: SnapshotRunRecord,
  fallback: SnapshotRunRecord,
): Pick<SnapshotRunRecord, "harnessProblems" | "harnessProblemsCount" | "discloseLimits"> {
  const harnessProblems = mergeHarnessProblemLists(
    primary.harnessProblems,
    fallback.harnessProblems,
  );
  const hasCount =
    primary.harnessProblemsCount !== undefined || fallback.harnessProblemsCount !== undefined;
  return {
    ...(harnessProblems === undefined ? {} : { harnessProblems }),
    ...(hasCount
      ? {
          harnessProblemsCount: Math.max(
            harnessProblems?.length ?? 0,
            primary.harnessProblemsCount ?? 0,
            fallback.harnessProblemsCount ?? 0,
          ),
        }
      : {}),
    ...((primary.discloseLimits ?? fallback.discloseLimits)
      ? { discloseLimits: primary.discloseLimits ?? fallback.discloseLimits }
      : {}),
  };
}

function mergeRecentRunEntry(
  prev: RecentRunAccumulator,
  next: RecentRunAccumulator,
): RecentRunAccumulator {
  const newer = isIncomingRunNewer(prev, next);
  const primary = newer ? next.summary : prev.summary;
  const fallback = newer ? prev.summary : next.summary;
  return {
    attempt: newer ? next.attempt : prev.attempt,
    recordedMs: newer ? next.recordedMs : prev.recordedMs,
    summary: buildSnapshotRunRecord({
      runId: prev.summary.runId,
      repository: primary.repository ?? fallback.repository,
      stage: primary.stage ?? fallback.stage,
      status: primary.status ?? fallback.status,
      harness: primary.harness ?? fallback.harness,
      model: primary.model ?? fallback.model,
      recordedAt: primary.recordedAt ?? fallback.recordedAt,
      durationMs: maxOptionalDuration(prev.summary.durationMs, next.summary.durationMs),
      costUsd: sumOptionalCost(prev.summary.costUsd, next.summary.costUsd),
      runUrl: primary.runUrl ?? fallback.runUrl,
      entityKind: primary.entityKind ?? fallback.entityKind,
      entityId: primary.entityId ?? fallback.entityId,
      ...mergeRecentRunHarness(primary, fallback),
    }),
  };
}

function extractRecentRuns(
  reconciledRecords: readonly Record<string, unknown>[],
): readonly SnapshotRunRecord[] {
  const byRunId = new Map<string, RecentRunAccumulator>();
  for (const ev of reconciledRecords) {
    const parsed = parseRecentRunEvent(ev);
    if (!parsed) continue;
    const prev = byRunId.get(parsed.summary.runId);
    byRunId.set(parsed.summary.runId, prev ? mergeRecentRunEntry(prev, parsed) : parsed);
  }
  const sorted = [...byRunId.values()]
    .map((entry) => entry.summary)
    .sort(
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
  const reconciled = reconcileTelemetryEvents(records);
  const mainRed = computeMainRedBreakdown(records, observedAt);
  const bottlenecks = analyzeBottlenecks({
    events: reconciled,
    preReconciled: true,
    repoSnapshots: snapshots,
    observedAt,
    mainRedDurationMs: mainRed.mainRedDurationMs,
    knownMainRedDurationMs: mainRed.knownRedDurationMs,
    mainRedByRepo: mainRed.mainRedByRepo,
    mainRedIncompleteRepos: mainRed.incompleteRepos,
    ...(input.perfBudgetMs === undefined ? {} : { perfBudgetMs: input.perfBudgetMs }),
  });
  return {
    status: computeFleetStatus(snapshots, { observedAt }),
    mainRed,
    bottlenecks,
    traces: queryTraces(records, { observedAt }),
    recentRuns: extractRecentRuns(reconciled),
    history: Object.freeze([...input.history, bottlenecks.kpiRollup].slice(-MAX_HISTORY_ROLLUPS)),
  };
}

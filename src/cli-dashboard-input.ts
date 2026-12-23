/**
 * Input file loading and validation helpers for `automation-console dashboard`.
 */

import { existsSync, readFileSync } from "node:fs";

import { compactObject, isPlainObject, parseBoundedInt } from "./shared/guards.ts";
import type { KpiRollup } from "./shared/kpi-types.ts";
import type {
  AutomationDashboardInput,
  DashboardTheme,
  RepoConventionSummary,
  RepoSnapshotInput,
} from "./shared/types.ts";
import { analyzeBottlenecks } from "./slices/bottlenecks/index.ts";
import {
  computeMainRedBreakdown,
  filterRecordsSince,
  parseJsonlRecords,
  readJsonlRecords,
} from "./slices/daemon/index.ts";
import { computeFleetStatus } from "./slices/status/index.ts";
import { queryTraces } from "./slices/trace/index.ts";

const DEFAULT_DASHBOARD_SERVE_PORT = 8775;
const MAX_TCP_PORT = 65535;
const VALID_THEMES = new Set<DashboardTheme>(["auto", "dark", "light"]);
const TELEMETRY_EVENT_KINDS = new Set([
  "lane-outcome",
  "lifecycle-event",
  "workflow-run",
  "e2e-lead-time",
  "pr-ci-hold",
  "merge-queue",
  "concurrency-sample",
  "pr-merge",
  "perf-check",
  "runner-queue-wait",
  "runner-billing",
  "main-branch-ci",
  "main-branch-ci-coverage",
]);

const RECOGNIZED_DASHBOARD_OBJECT_KEYS = new Set([
  "status",
  "bottlenecks",
  "traces",
  "worktrees",
  "budget",
  "kpiRollup",
  "history",
  "repoConventions",
  "collector",
  "mainRedDurationMs",
  "mainRedByRepo",
  "summary",
  "repositories",
  "rollup",
]);

function isRecognizedDashboardObject(value: unknown): value is AutomationDashboardInput {
  if (!isPlainObject(value)) return false;
  if (isKpiRollupRecord(value)) return true;
  return Object.keys(value).some((key) => RECOGNIZED_DASHBOARD_OBJECT_KEYS.has(key));
}

function isTelemetryRecord(value: unknown): value is Record<string, unknown> {
  if (!isPlainObject(value)) return false;
  if (Array.isArray(value.resourceSpans)) return true;
  if (
    typeof value.stage === "string" &&
    typeof value.status === "string" &&
    typeof value.runId === "string" &&
    (value.schemaVersion === "1.0.0" || value.schemaVersion === 1)
  ) {
    return true;
  }
  if (
    typeof value.eventType === "string" &&
    typeof value.timestamp === "string" &&
    isPlainObject(value.runRef)
  ) {
    return true;
  }
  return typeof value.kind === "string" && TELEMETRY_EVENT_KINDS.has(value.kind);
}

function isKpiRollupRecord(value: unknown): value is KpiRollup {
  return (
    isPlainObject(value) &&
    isPlainObject(value.e2eLeadTime) &&
    isPlainObject(value.autonomousMerge) &&
    isPlainObject(value.mergeQueue) &&
    isPlainObject(value.perfBudget)
  );
}

function isRepoSnapshotArray(value: unknown): value is RepoSnapshotInput[] {
  if (!Array.isArray(value)) return false;
  if (value.length === 0) return true;
  const first = value[0];
  return isPlainObject(first) && typeof first.owner === "string" && typeof first.repo === "string";
}

interface OfflineReportInputs {
  readonly events: readonly Record<string, unknown>[];
  readonly repoSnapshots: readonly RepoSnapshotInput[];
  readonly observedAt: string;
  readonly perfBudgetMs: number | undefined;
}

/** Read telemetry JSONL records at or after the cutoff; an omitted path yields no records. */
export async function readTelemetrySince(
  telemetryPath: string | undefined,
  sinceCutoffMs: number | null,
): Promise<readonly Record<string, unknown>[]> {
  if (!telemetryPath) return [];
  return filterRecordsSince(
    await readJsonlRecords<Record<string, unknown>>(telemetryPath),
    sinceCutoffMs,
  );
}

/** Analyze offline events and snapshots, carrying the main-red totals beside the report. */
export function analyzeOfflineEvents(inputs: OfflineReportInputs) {
  const { events, repoSnapshots, observedAt, perfBudgetMs } = inputs;
  const { mainRedDurationMs, mainRedByRepo } = computeMainRedBreakdown(events, observedAt);
  const bottlenecks = analyzeBottlenecks({
    events,
    repoSnapshots,
    observedAt,
    mainRedDurationMs,
    mainRedByRepo,
    ...compactObject({ perfBudgetMs }),
  });
  return { bottlenecks, mainRedDurationMs, mainRedByRepo };
}

/** Build every dashboard report derivable from repository snapshots plus telemetry events. */
export function buildSnapshotReports(inputs: OfflineReportInputs) {
  const { events, repoSnapshots, observedAt } = inputs;
  const repoConventions = repoSnapshots
    .map((repo) => repo.convention)
    .filter((conv): conv is RepoConventionSummary => conv !== undefined);
  return {
    status: computeFleetStatus(repoSnapshots, { observedAt }),
    ...analyzeOfflineEvents(inputs),
    traces: queryTraces(events, { observedAt }),
    repoConventions,
  };
}

function extractKpiRollups(rec: Record<string, unknown>): KpiRollup[] {
  if (rec.kind === "kpi-rollup" && isKpiRollupRecord(rec.rollup)) return [rec.rollup];
  return isKpiRollupRecord(rec) ? [rec] : [];
}

function buildRollupHistoryInput(rollups: readonly KpiRollup[]): AutomationDashboardInput {
  return { ...compactObject({ kpiRollup: rollups.at(-1) }), history: rollups };
}

function buildTelemetryDashboardInput(
  records: readonly Record<string, unknown>[],
  observedAt: string,
  perfBudgetMs: number | undefined,
  sinceCutoffMs: number | null = null,
): AutomationDashboardInput {
  const events = filterRecordsSince(records, sinceCutoffMs);
  const rollups = events.flatMap(extractKpiRollups);
  if (rollups.length > 0) return buildRollupHistoryInput(rollups);
  return {
    ...analyzeOfflineEvents({ events, repoSnapshots: [], observedAt, perfBudgetMs }),
    traces: queryTraces(events, { observedAt }),
  };
}

export function parseDashboardTheme(raw: string | undefined): DashboardTheme | undefined {
  if (raw === undefined) return undefined;
  if (!VALID_THEMES.has(raw as DashboardTheme)) {
    throw new RangeError(`--theme must be one of auto, dark, light (got "${raw}")`);
  }
  return raw as DashboardTheme;
}

export function parseDashboardPort(raw: string | undefined): number {
  return (
    parseBoundedInt(raw, "--port", { min: 0, max: MAX_TCP_PORT }) ?? DEFAULT_DASHBOARD_SERVE_PORT
  );
}

export function parsePositiveIntFlag(
  raw: string | undefined,
  flagName: string,
): number | undefined {
  return parseBoundedInt(raw, flagName, { min: 1 });
}

function tryParseJson(raw: string): { readonly ok: boolean; readonly value: unknown } {
  try {
    return { ok: true, value: JSON.parse(raw) as unknown };
  } catch {
    return { ok: false, value: undefined };
  }
}

function buildRepoSnapshotsInput(
  repos: RepoSnapshotInput[],
  observedAt: string,
  perfBudgetMs: number | undefined,
): AutomationDashboardInput {
  return {
    status: computeFleetStatus(repos, { observedAt }),
    bottlenecks: analyzeBottlenecks({
      repoSnapshots: repos,
      observedAt,
      ...compactObject({ perfBudgetMs }),
    }),
    traces: queryTraces([], { observedAt }),
  };
}

function parseDashboardInputArray(
  parsed: unknown[],
  observedAt: string,
  perfBudgetMs: number | undefined,
  sinceCutoffMs: number | null,
): AutomationDashboardInput {
  if (parsed.length > 0 && parsed.every(isKpiRollupRecord)) {
    const filteredRollups = filterRecordsSince(
      parsed as unknown as Record<string, unknown>[],
      sinceCutoffMs,
    ) as unknown as KpiRollup[];
    return buildRollupHistoryInput(filteredRollups);
  }
  if (parsed.length > 0 && parsed.some(isTelemetryRecord)) {
    return buildTelemetryDashboardInput(
      parsed.filter(isPlainObject),
      observedAt,
      perfBudgetMs,
      sinceCutoffMs,
    );
  }
  if (isRepoSnapshotArray(parsed)) {
    return buildRepoSnapshotsInput(parsed, observedAt, perfBudgetMs);
  }
  throw new Error("unsupported JSON array in --input file");
}

export async function loadDashboardInputPayload(
  inputPath: string,
  observedAt: string,
  perfBudgetMs: number | undefined,
  sinceCutoffMs: number | null = null,
): Promise<AutomationDashboardInput> {
  if (!existsSync(inputPath)) {
    throw new Error(`input file not found: ${inputPath}`);
  }
  const raw = readFileSync(inputPath, "utf8").trim();
  if (!raw) return null;

  const jsonResult = tryParseJson(raw);
  if (!jsonResult.ok) {
    const records = parseJsonlRecords<Record<string, unknown>>(raw);
    return buildTelemetryDashboardInput(records, observedAt, perfBudgetMs, sinceCutoffMs);
  }

  const parsed = jsonResult.value;
  if (Array.isArray(parsed)) {
    return parseDashboardInputArray(parsed, observedAt, perfBudgetMs, sinceCutoffMs);
  }
  if (
    isPlainObject(parsed) &&
    Array.isArray(parsed.repositories) &&
    !isPlainObject(parsed.summary)
  ) {
    return buildRepoSnapshotsInput(
      parsed.repositories as RepoSnapshotInput[],
      observedAt,
      perfBudgetMs,
    );
  }
  if (isTelemetryRecord(parsed)) {
    return buildTelemetryDashboardInput([parsed], observedAt, perfBudgetMs, sinceCutoffMs);
  }
  if (isRecognizedDashboardObject(parsed)) {
    return parsed;
  }
  throw new RangeError(
    "unsupported JSON object in --input file (expected snapshot, KPI rollup, bottlenecks/status report, or telemetry record)",
  );
}

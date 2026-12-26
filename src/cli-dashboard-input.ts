import { readFileOption, requireRepoSnapshots } from "./cli-snapshot-file.ts";
import {
  compactObject,
  describeBrokenJsonWithoutSource,
  isPlainObject,
  parseBoundedInt,
  tryParseJson,
} from "./shared/guards.ts";
import type { KpiRollup } from "./shared/kpi-types.ts";
import type {
  AutomationDashboardInput,
  DashboardTheme,
  RepoConventionSummary,
  RepoSnapshotInput,
} from "./shared/types.ts";
import { analyzeBottlenecks } from "./slices/bottlenecks/index.ts";
import {
  buildSnapshotPrCiHoldEvents,
  collectCoveredCiHoldKeys,
  computeMainRedBreakdown,
  filterRecordsSince,
  parseJsonlRecords,
  readJsonlRecords,
  resolveGitHubHostConfig,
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
  "pr-devex-latency",
  "pr-review-rounds",
  "release-deployment",
  "silent-revert",
  "eval-baseline",
  "pr-ci-hold",
  "merge-queue",
  "concurrency-sample",
  "pr-merge",
  "perf-check",
  "runner-queue-wait",
  "runner-billing",
  "main-branch-ci",
  "main-branch-ci-coverage",
  "main-branch-coverage",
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

function isCachedArtifactEnvelope(value: Record<string, unknown>): boolean {
  return (
    typeof value.id === "number" &&
    Number.isFinite(value.id) &&
    typeof value.repository === "string" &&
    value.repository.trim() !== "" &&
    typeof value.cachedAtMs === "number" &&
    Number.isFinite(value.cachedAtMs) &&
    Array.isArray(value.records)
  );
}

function expandTelemetryRecords(
  records: readonly Record<string, unknown>[],
): readonly Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const rec of records) {
    if (!isCachedArtifactEnvelope(rec)) {
      out.push(rec);
      continue;
    }
    const repo = (rec.repository as string).trim();
    for (const inner of rec.records as readonly unknown[]) {
      if (!isPlainObject(inner)) continue;
      const missingRepo =
        !Array.isArray(inner.resourceSpans) &&
        (typeof inner.repository !== "string" || inner.repository.trim() === "");
      out.push(missingRepo ? Object.freeze({ ...inner, repository: repo }) : inner);
    }
  }
  return out;
}

function isTelemetryRecord(value: unknown): value is Record<string, unknown> {
  if (!isPlainObject(value)) return false;
  if (Array.isArray(value.resourceSpans) || isCachedArtifactEnvelope(value)) return true;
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

function namesRepository(value: unknown): boolean {
  return isPlainObject(value) && typeof value.owner === "string" && typeof value.repo === "string";
}

interface OfflineReportOptions {
  readonly observedAt: string;
  readonly perfBudgetMs: number | undefined;
  readonly githubHost?: string | undefined;
}

interface OfflineReportInputs extends OfflineReportOptions {
  readonly events: readonly Record<string, unknown>[];
  readonly repoSnapshots: readonly RepoSnapshotInput[];
}

interface DashboardInputOptions extends OfflineReportOptions {
  readonly sinceCutoffMs: number | null;
}

export async function readTelemetrySince(
  telemetryPath: string | undefined,
  sinceCutoffMs: number | null,
): Promise<readonly Record<string, unknown>[]> {
  if (!telemetryPath) return [];
  return filterRecordsSince(
    expandTelemetryRecords(await readJsonlRecords(telemetryPath)),
    sinceCutoffMs,
  );
}

export function analyzeOfflineEvents(inputs: OfflineReportInputs) {
  const { events, repoSnapshots, observedAt, perfBudgetMs, githubHost } = inputs;
  const mergedEvents =
    repoSnapshots.length > 0
      ? [
          ...events,
          ...buildSnapshotPrCiHoldEvents(
            repoSnapshots,
            observedAt,
            collectCoveredCiHoldKeys(events),
          ),
        ]
      : events;
  const { mainRedDurationMs, mainRedByRepo, knownRedDurationMs, incompleteRepos } =
    computeMainRedBreakdown(mergedEvents, observedAt);
  const bottlenecks = analyzeBottlenecks({
    events: mergedEvents,
    repoSnapshots,
    observedAt,
    mainRedDurationMs,
    knownMainRedDurationMs: knownRedDurationMs,
    mainRedByRepo,
    mainRedIncompleteRepos: incompleteRepos,
    webBaseUrl: resolveGitHubHostConfig({ host: githubHost }).webBaseUrl,
    ...compactObject({ perfBudgetMs }),
  });
  return { bottlenecks, mainRedDurationMs, mainRedByRepo };
}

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
  options: DashboardInputOptions,
): AutomationDashboardInput {
  const events = filterRecordsSince(expandTelemetryRecords(records), options.sinceCutoffMs);
  const rollups = events.flatMap(extractKpiRollups);
  if (rollups.length > 0) return buildRollupHistoryInput(rollups);
  return {
    ...analyzeOfflineEvents({ ...options, events, repoSnapshots: [] }),
    traces: queryTraces(events, { observedAt: options.observedAt }),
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

function parseDashboardInputArray(
  file: string,
  parsed: unknown[],
  options: DashboardInputOptions,
): AutomationDashboardInput {
  if (parsed.length > 0 && parsed.every(isKpiRollupRecord)) {
    const filteredRollups = filterRecordsSince(
      parsed as unknown as Record<string, unknown>[],
      options.sinceCutoffMs,
    ) as unknown as KpiRollup[];
    return buildRollupHistoryInput(filteredRollups);
  }
  if (parsed.length > 0 && parsed.some(isTelemetryRecord)) {
    return buildTelemetryDashboardInput(parsed.filter(isPlainObject), options);
  }
  if (parsed.length === 0 || parsed.some(namesRepository)) {
    return buildSnapshotReports({
      ...options,
      events: [],
      repoSnapshots: requireRepoSnapshots(file, parsed),
    });
  }
  const unknownEntry = parsed.findIndex((entry) => !isKpiRollupRecord(entry));
  throw new Error(
    `${file} has no repository snapshot, KPI rollup or telemetry record at [${unknownEntry}]. Fix: write a list of one of these kinds, as fixtures/demo-snapshot.json does for snapshots. Not a fix: an empty list`,
  );
}

export async function loadDashboardInputPayload(
  inputPath: string,
  options: DashboardInputOptions,
): Promise<AutomationDashboardInput> {
  const file = `input file ${inputPath}`;
  const raw = readFileOption("--input", "input file", inputPath).replace(/^\uFEFF/u, "");
  const content = raw.trim();
  if (!content) return null;

  const jsonResult = tryParseJson(raw);
  if (!jsonResult.ok) {
    const [firstLine = ""] = content.split("\n", 1);
    if (!tryParseJson(firstLine).ok) {
      throw new Error(describeBrokenJsonWithoutSource(file, jsonResult.error));
    }
    const records = parseJsonlRecords(file, raw);
    return buildTelemetryDashboardInput(records, options);
  }

  const parsed = jsonResult.value;
  if (Array.isArray(parsed)) {
    return parseDashboardInputArray(file, parsed, options);
  }
  if (
    isPlainObject(parsed) &&
    Array.isArray(parsed.repositories) &&
    !isPlainObject(parsed.summary)
  ) {
    return buildSnapshotReports({
      ...options,
      events: [],
      repoSnapshots: requireRepoSnapshots(file, parsed.repositories),
    });
  }
  if (isTelemetryRecord(parsed)) {
    return buildTelemetryDashboardInput([parsed], options);
  }
  if (isRecognizedDashboardObject(parsed)) {
    return parsed;
  }
  throw new RangeError(
    `${file} holds no known dashboard input. Fix: write a list of repository snapshots, as fixtures/demo-snapshot.json does, a KPI rollup, a telemetry record, or the output of the status or bottlenecks command with --json. Not a fix: an empty file`,
  );
}

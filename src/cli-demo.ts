/**
 * Offline `--demo` fixture loader for `automation-console`.
 * Anchors fixture resolution to `import.meta.dirname` so `--demo` works from any cwd
 * with zero GitHub credentials and guarantees a deterministic `Pending: 0` DoD scorecard.
 */

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import type { KpiRollup } from "./shared/kpi-types.ts";
import type {
  AutomationDashboardSnapshotInput,
  CollectorMetadata,
  RateLimitBudgetState,
  RepoConventionSummary,
  RepoSnapshotInput,
  WorktreeAuditReport,
} from "./shared/types.ts";
import { analyzeBottlenecks } from "./slices/bottlenecks/index.ts";
import {
  computeMainRedBreakdown,
  filterRecordsSince,
  readJsonlRecords,
} from "./slices/daemon/index.ts";
import { computeFleetStatus } from "./slices/status/index.ts";
import { queryTraces } from "./slices/trace/index.ts";

interface DemoFixturePaths {
  readonly fixturesDir: string;
  readonly snapshotPath: string;
  readonly telemetryPath: string;
  readonly metaPath: string;
  readonly eventsPath: string;
  readonly artifactsDir: string;
}

interface DemoMetaFile {
  readonly observedAt?: string;
  readonly budget?: RateLimitBudgetState;
  readonly history?: readonly KpiRollup[];
  readonly worktrees?: WorktreeAuditReport | null;
  readonly collector?: CollectorMetadata | null;
}

interface LoadedDemoDashboard {
  readonly input: AutomationDashboardSnapshotInput;
  readonly observedAt: string;
  readonly paths: DemoFixturePaths;
}

interface LoadDemoDashboardOptions {
  readonly fixturesDir?: string;
  readonly perfBudgetMs?: number;
  readonly sinceCutoffMs?: number | null;
}

const DEFAULT_FIXTURES_DIR = path.resolve(import.meta.dirname, "..", "fixtures");

/** Resolve absolute paths for bundled offline demo fixtures relative to the package root. */
function resolveDemoFixturePaths(fixturesDir = DEFAULT_FIXTURES_DIR): DemoFixturePaths {
  const root = path.resolve(fixturesDir);
  return Object.freeze({
    fixturesDir: root,
    snapshotPath: path.join(root, "demo-snapshot.json"),
    telemetryPath: path.join(root, "demo-telemetry.jsonl"),
    metaPath: path.join(root, "demo-meta.json"),
    eventsPath: path.join(root, "demo-events.jsonl"),
    artifactsDir: path.join(root, "demo-artifacts"),
  });
}

function readJsonFile<T>(filePath: string, label: string): T {
  if (!existsSync(filePath)) {
    throw new Error(`demo ${label} file not found: ${filePath}`);
  }
  return JSON.parse(readFileSync(filePath, "utf8")) as T;
}

/**
 * Load bundled offline demo fixtures into a canonical `AutomationDashboardSnapshotInput`
 * covering all 7 lifecycle stages, PR states, spend/waste, worktrees, and `Pending: 0` DoD KPIs.
 */
export async function loadDemoDashboardInput(
  options: LoadDemoDashboardOptions = {},
): Promise<LoadedDemoDashboard> {
  const paths = resolveDemoFixturePaths(options.fixturesDir);
  const snapshots = readJsonFile<RepoSnapshotInput[]>(paths.snapshotPath, "snapshot");
  if (!Array.isArray(snapshots)) {
    throw new Error(`demo snapshot must be an array: ${paths.snapshotPath}`);
  }
  const meta = readJsonFile<DemoMetaFile>(paths.metaPath, "metadata");
  const observedAt =
    typeof meta.observedAt === "string" && meta.observedAt.trim() !== ""
      ? meta.observedAt.trim()
      : new Date().toISOString();

  if (!existsSync(paths.telemetryPath)) {
    throw new Error(`demo telemetry file not found: ${paths.telemetryPath}`);
  }
  const rawEvents = await readJsonlRecords<Record<string, unknown>>(paths.telemetryPath);
  const events = filterRecordsSince(rawEvents, options.sinceCutoffMs ?? null);
  const mainRed = computeMainRedBreakdown(events, observedAt);

  const repoConventions = snapshots
    .map((repo) => repo.convention)
    .filter((conv): conv is RepoConventionSummary => conv !== undefined);

  const bottlenecks = analyzeBottlenecks({
    events,
    repoSnapshots: snapshots,
    observedAt,
    mainRedDurationMs: mainRed.mainRedDurationMs,
    mainRedByRepo: mainRed.mainRedByRepo,
    ...(options.perfBudgetMs === undefined ? {} : { perfBudgetMs: options.perfBudgetMs }),
  });

  const history =
    Array.isArray(meta.history) && meta.history.length > 0
      ? [...meta.history, bottlenecks.kpiRollup]
      : [bottlenecks.kpiRollup];

  const input: AutomationDashboardSnapshotInput = {
    status: computeFleetStatus(snapshots, { observedAt }),
    bottlenecks,
    traces: queryTraces(events, { observedAt }),
    ...(meta.worktrees === undefined ? {} : { worktrees: meta.worktrees }),
    ...(meta.budget === undefined ? {} : { budget: meta.budget }),
    history,
    repoConventions,
    ...(meta.collector === undefined ? {} : { collector: meta.collector }),
    mainRedDurationMs: mainRed.mainRedDurationMs,
    mainRedByRepo: mainRed.mainRedByRepo,
  };

  return Object.freeze({ input, observedAt, paths });
}

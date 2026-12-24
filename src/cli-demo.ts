import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { buildSnapshotReports, readTelemetrySince } from "./cli-dashboard-input.ts";
import { compactObject, parseJsonFileText } from "./shared/guards.ts";
import type { KpiRollup } from "./shared/kpi-types.ts";
import type {
  AutomationDashboardSnapshotInput,
  CollectorMetadata,
  RateLimitBudgetState,
  RepoSnapshotInput,
  WorktreeAuditReport,
} from "./shared/types.ts";

interface DemoFixturePaths {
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
  readonly perfBudgetMs?: number;
  readonly sinceCutoffMs?: number | null;
}

const FIXTURES_DIR = path.resolve(import.meta.dirname, "..", "fixtures");

const DEMO_FIXTURE_PATHS: DemoFixturePaths = Object.freeze({
  snapshotPath: path.join(FIXTURES_DIR, "demo-snapshot.json"),
  telemetryPath: path.join(FIXTURES_DIR, "demo-telemetry.jsonl"),
  metaPath: path.join(FIXTURES_DIR, "demo-meta.json"),
  eventsPath: path.join(FIXTURES_DIR, "demo-events.jsonl"),
  artifactsDir: path.join(FIXTURES_DIR, "demo-artifacts"),
});

function readJsonFile<T>(filePath: string, label: string): T {
  if (!existsSync(filePath)) {
    throw new Error(`demo ${label} file not found: ${filePath}`);
  }
  return parseJsonFileText(`demo ${label} file ${filePath}`, readFileSync(filePath, "utf8")) as T;
}

export async function loadDemoDashboardInput(
  options: LoadDemoDashboardOptions,
): Promise<LoadedDemoDashboard> {
  const paths = DEMO_FIXTURE_PATHS;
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
  const reports = buildSnapshotReports({
    events: await readTelemetrySince(paths.telemetryPath, options.sinceCutoffMs ?? null),
    repoSnapshots: snapshots,
    observedAt,
    perfBudgetMs: options.perfBudgetMs,
  });
  const { kpiRollup } = reports.bottlenecks;

  const history =
    Array.isArray(meta.history) && meta.history.length > 0
      ? [...meta.history, kpiRollup]
      : [kpiRollup];

  const input: AutomationDashboardSnapshotInput = {
    ...reports,
    ...compactObject({
      worktrees: meta.worktrees,
      budget: meta.budget,
      collector: meta.collector,
    }),
    history,
  };

  return Object.freeze({ input, observedAt, paths });
}

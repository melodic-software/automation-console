/**
 * CLI I/O adapter for `automation-console dashboard` (file input/output, `--demo`, and live loopback server).
 */

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import type { CollectionConfig } from "./cli-args.ts";
import {
  loadDashboardInputPayload,
  parseDashboardPort,
  parseDashboardTheme,
} from "./cli-dashboard-input.ts";
import { loadDemoDashboardInput } from "./cli-demo.ts";
import { buildLiveServerExtensions } from "./cli-live-events.ts";
import { startLiveMonitorServer } from "./cli-serve.ts";
import { escapeTableCell, formatSchemaJson } from "./shared/ndjson-format.ts";
import type {
  AutomationDashboardInput,
  AutomationDashboardOptions,
  MonitoredRepoConfig,
  RepoConventionSummary,
  RepoSnapshotInput,
} from "./shared/types.ts";
import { analyzeBottlenecks } from "./slices/bottlenecks/index.ts";
import {
  computeMainRedBreakdown,
  createMonitorDaemon,
  filterRecordsSince,
  parseSinceCutoff,
  readJsonlRecords,
} from "./slices/daemon/index.ts";
import {
  AUTOMATION_LIFECYCLE_STAGES,
  normalizeDashboardSnapshot,
  renderAutomationDashboardHtml,
} from "./slices/dashboard/index.ts";
import { computeFleetStatus } from "./slices/status/index.ts";
import { queryTraces } from "./slices/trace/index.ts";
import { assertLoopbackHost, startDashboardServer } from "./slices/web-ui/index.ts";

export interface RunDashboardCliOptions {
  readonly demo?: boolean;
  readonly inputPath?: string;
  readonly snapshotPath?: string;
  readonly telemetryPath?: string;
  readonly outputPath?: string;
  readonly serve: boolean;
  readonly host: string;
  readonly portRaw?: string;
  readonly collection: CollectionConfig;
  readonly log: (line: string) => void;
  readonly once: boolean;
  readonly pretty: boolean;
  readonly ndjson: boolean;
  readonly title?: string;
  readonly themeRaw?: string;
  readonly perfBudgetMs?: number;
  readonly observedAt: string;
  readonly org?: string;
  readonly registryRepo?: string;
  readonly since?: string;
  readonly tokenCmd?: string;
  readonly reposRoot?: string;
  readonly staleDays?: number;
  readonly runGit?: (cwd: string, args: readonly string[]) => string;
  readonly configuredRepos: readonly MonitoredRepoConfig[];
  readonly loadSnapshotFile: (snapshotPath: string | undefined) => RepoSnapshotInput[];
  readonly fetchImpl?: typeof fetch;
  readonly token?: string | null;
  readonly cacheFilePath?: string | null;
  readonly lifecycleEventsPath?: string | undefined;
  readonly runArtifactsDir?: string | undefined;
  readonly hilRepos?: readonly string[] | undefined;
}

export interface DashboardCliResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly close?: () => Promise<void>;
}

async function finalizeServeResult(
  once: boolean,
  stdout: string,
  close: () => Promise<void>,
): Promise<DashboardCliResult> {
  if (once) {
    await close();
    return { exitCode: 0, stdout, stderr: "" };
  }
  return { exitCode: 0, stdout, stderr: "", close };
}

/**
 * Execute the `automation-console dashboard` CLI subcommand.
 */
export async function runDashboardCommand(
  opts: RunDashboardCliOptions,
): Promise<DashboardCliResult> {
  const theme = parseDashboardTheme(opts.themeRaw);
  if (opts.serve) assertLoopbackHost(opts.host);
  const sinceCutoffMs = parseSinceCutoff(opts.since)?.ms ?? null;
  const hasLiveTarget = Boolean(opts.org) || opts.configuredRepos.length > 0;
  const isLiveServe =
    opts.serve && !opts.demo && !opts.inputPath && !opts.snapshotPath && hasLiveTarget;

  if (isLiveServe) {
    const port = parseDashboardPort(opts.portRaw);
    return startLiveMonitorServer({
      kind: "dashboard-serve",
      host: opts.host,
      port,
      once: opts.once,
      pretty: opts.pretty,
      ndjson: opts.ndjson,
      collection: opts.collection,
      log: opts.log,
      renderOptions: {
        ...(opts.title ? { title: opts.title } : {}),
        ...(theme ? { theme } : {}),
      },
      configuredRepos: opts.configuredRepos,
      ...(opts.org ? { org: opts.org } : {}),
      ...(opts.registryRepo ? { registryRepo: opts.registryRepo } : {}),
      ...(opts.since ? { since: opts.since } : {}),
      ...(opts.tokenCmd ? { tokenCmd: opts.tokenCmd } : {}),
      ...(opts.telemetryPath ? { telemetryPath: opts.telemetryPath } : {}),
      ...(opts.perfBudgetMs === undefined ? {} : { perfBudgetMs: opts.perfBudgetMs }),
      ...(opts.reposRoot ? { reposRoot: opts.reposRoot } : {}),
      ...(opts.staleDays === undefined ? {} : { staleDays: opts.staleDays }),
      ...(opts.runGit ? { runGit: opts.runGit } : {}),
      ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
      ...(opts.token === undefined ? {} : { token: opts.token }),
      ...(opts.cacheFilePath === undefined ? {} : { cacheFilePath: opts.cacheFilePath }),
      ...(opts.lifecycleEventsPath ? { lifecycleEventsPath: opts.lifecycleEventsPath } : {}),
      ...(opts.runArtifactsDir ? { runArtifactsDir: opts.runArtifactsDir } : {}),
      ...(opts.hilRepos ? { hilRepos: opts.hilRepos } : {}),
    });
  }

  let effectiveObservedAt = opts.observedAt;
  let demoEventsPath: string | undefined;
  let demoArtifactsDir: string | undefined;
  let dashboardInput: AutomationDashboardInput = null;

  if (opts.demo) {
    const demo = await loadDemoDashboardInput({
      ...(opts.perfBudgetMs === undefined ? {} : { perfBudgetMs: opts.perfBudgetMs }),
      sinceCutoffMs,
    });
    dashboardInput = demo.input;
    effectiveObservedAt = demo.observedAt;
    demoEventsPath = demo.paths.eventsPath;
    demoArtifactsDir = demo.paths.artifactsDir;
  } else if (opts.inputPath) {
    dashboardInput = await loadDashboardInputPayload(
      opts.inputPath,
      opts.observedAt,
      opts.perfBudgetMs,
      sinceCutoffMs,
    );
  } else if (opts.snapshotPath) {
    const repoSnapshots = opts.loadSnapshotFile(opts.snapshotPath);
    const events = opts.telemetryPath
      ? filterRecordsSince(
          await readJsonlRecords<Record<string, unknown>>(opts.telemetryPath),
          sinceCutoffMs,
        )
      : [];
    const mainRed = computeMainRedBreakdown(events, opts.observedAt);
    const repoConventions = repoSnapshots
      .map((repo) => repo.convention)
      .filter((conv): conv is RepoConventionSummary => conv !== undefined);
    dashboardInput = {
      status: computeFleetStatus(repoSnapshots, { observedAt: opts.observedAt }),
      bottlenecks: analyzeBottlenecks({
        events,
        repoSnapshots,
        observedAt: opts.observedAt,
        mainRedDurationMs: mainRed.mainRedDurationMs,
        mainRedByRepo: mainRed.mainRedByRepo,
        ...(opts.perfBudgetMs === undefined ? {} : { perfBudgetMs: opts.perfBudgetMs }),
      }),
      traces: queryTraces(events, { observedAt: opts.observedAt }),
      repoConventions,
      mainRedDurationMs: mainRed.mainRedDurationMs,
      mainRedByRepo: mainRed.mainRedByRepo,
    };
  } else if (hasLiveTarget) {
    const parsedObservedAtMs = Date.parse(opts.observedAt);
    const daemon = createMonitorDaemon({
      repos: opts.configuredRepos,
      ...(opts.org ? { org: opts.org } : {}),
      ...(opts.registryRepo ? { registryRepo: opts.registryRepo } : {}),
      ...(opts.since ? { since: opts.since } : {}),
      ...(opts.telemetryPath ? { telemetryFile: opts.telemetryPath } : {}),
      ...(opts.perfBudgetMs === undefined ? {} : { perfBudgetMs: opts.perfBudgetMs }),
      ...(Number.isFinite(parsedObservedAtMs) ? { nowMs: () => parsedObservedAtMs } : {}),
      ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
      ...(opts.token === undefined ? {} : { token: opts.token }),
      ...(opts.tokenCmd ? { tokenCmd: opts.tokenCmd } : {}),
      ...(opts.reposRoot ? { reposRoot: opts.reposRoot } : {}),
      ...(opts.staleDays === undefined ? {} : { staleDays: opts.staleDays }),
      ...(opts.runGit ? { runGit: opts.runGit } : {}),
    });
    const state = await daemon.runCycle();
    daemon.stop();
    dashboardInput = {
      status: state.status,
      bottlenecks: state.bottlenecks,
      traces: state.traces,
      worktrees: state.worktrees,
      budget: state.budget,
      history: state.history,
      repoConventions: state.repoConventions,
      collector: state.collector,
      mainRedDurationMs: state.mainRedDurationMs,
      mainRedByRepo: state.mainRedByRepo,
    };
  } else if (opts.telemetryPath) {
    const events = filterRecordsSince(
      await readJsonlRecords<Record<string, unknown>>(opts.telemetryPath),
      sinceCutoffMs,
    );
    const mainRed = computeMainRedBreakdown(events, opts.observedAt);
    dashboardInput = {
      status: computeFleetStatus([], { observedAt: opts.observedAt }),
      bottlenecks: analyzeBottlenecks({
        events,
        repoSnapshots: [],
        observedAt: opts.observedAt,
        mainRedDurationMs: mainRed.mainRedDurationMs,
        mainRedByRepo: mainRed.mainRedByRepo,
        ...(opts.perfBudgetMs === undefined ? {} : { perfBudgetMs: opts.perfBudgetMs }),
      }),
      traces: queryTraces(events, { observedAt: opts.observedAt }),
      mainRedDurationMs: mainRed.mainRedDurationMs,
      mainRedByRepo: mainRed.mainRedByRepo,
    };
  }

  const renderOptions: AutomationDashboardOptions = {
    ...(opts.title ? { title: opts.title } : {}),
    ...(theme ? { theme } : {}),
    generatedAt: effectiveObservedAt,
  };
  const normalized = normalizeDashboardSnapshot(dashboardInput, renderOptions);

  if (opts.serve) {
    const port = parseDashboardPort(opts.portRaw);
    const server = await startDashboardServer({
      host: opts.host,
      port,
      log: opts.log,
      getSnapshot: () => ({
        status: normalized.status,
        bottlenecks: normalized.bottlenecks,
        traces: normalized.traces,
        worktrees: normalized.worktrees,
        ...(normalized.budget ? { budget: normalized.budget } : {}),
        history: normalized.history,
        repoConventions: normalized.repoConventions,
        collector: normalized.collector,
        mainRedDurationMs: normalized.mainRedDurationMs,
        mainRedByRepo: normalized.mainRedByRepo,
      }),
      renderOptions: {
        ...renderOptions,
        apiStateUrl: "/api/state",
      },
      ...buildLiveServerExtensions({
        lifecycleEventsPath: opts.lifecycleEventsPath ?? demoEventsPath,
        runArtifactsDir: opts.runArtifactsDir ?? demoArtifactsDir,
        hilRepos: opts.hilRepos,
      }),
    });
    const payload = {
      kind: "dashboard-serve",
      live: false,
      ...(opts.demo ? { demo: true } : {}),
      url: server.url,
      host: server.host,
      port: server.port,
      observedAt: normalized.observedAt,
      stageCount: AUTOMATION_LIFECYCLE_STAGES.length,
    };
    const stdout = opts.pretty
      ? `Repository automation dashboard preview at ${escapeTableCell(server.url)}\n`
      : formatSchemaJson(payload, { ndjson: opts.ndjson });
    return finalizeServeResult(opts.once, stdout, () => server.close());
  }

  const html = renderAutomationDashboardHtml(normalized, renderOptions);
  if (opts.outputPath) {
    mkdirSync(path.dirname(path.resolve(opts.outputPath)), { recursive: true });
    writeFileSync(opts.outputPath, html, "utf8");
    const payload = {
      kind: "dashboard",
      outputPath: opts.outputPath,
      bytes: Buffer.byteLength(html, "utf8"),
      observedAt: normalized.observedAt,
      stageCount: AUTOMATION_LIFECYCLE_STAGES.length,
      repoCount: normalized.status.summary.repoCount,
      prCount: normalized.status.summary.totalPrs,
      bottleneckCount: normalized.bottlenecks.bottlenecks.length,
    };
    const stdout = opts.pretty
      ? `Wrote automation dashboard HTML (${payload.bytes} bytes) to ${escapeTableCell(opts.outputPath)}\n`
      : formatSchemaJson(payload, { ndjson: opts.ndjson });
    return { exitCode: 0, stdout, stderr: "" };
  }

  return { exitCode: 0, stdout: html, stderr: "" };
}

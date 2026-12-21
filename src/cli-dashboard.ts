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
import {
  resolveCliCachePath,
  type StartLiveMonitorServerOptions,
  startLiveMonitorServer,
} from "./cli-serve.ts";
import { compactObject } from "./shared/guards.ts";
import { escapeTableCell, formatSchemaJson } from "./shared/ndjson-format.ts";
import type {
  AutomationDashboardInput,
  AutomationDashboardOptions,
  DashboardTheme,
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
  readonly repoDir?: string;
  readonly staleDays?: number;
  readonly runGit?: (cwd: string, args: readonly string[]) => string;
  readonly configuredRepos: readonly MonitoredRepoConfig[];
  readonly loadSnapshotFile: (snapshotPath: string | undefined) => RepoSnapshotInput[];
  readonly fetchImpl?: typeof fetch;
  readonly token?: string | null;
  readonly collectRunnerBilling?: boolean;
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
  readonly triggerCycle?: () => void;
}

interface ResolvedDashboardInput {
  readonly input: AutomationDashboardInput;
  readonly observedAt: string;
  readonly demoEventsPath?: string;
  readonly demoArtifactsDir?: string;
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

function buildLiveDashboardServerOptions(
  opts: RunDashboardCliOptions,
  theme: DashboardTheme | undefined,
): StartLiveMonitorServerOptions {
  const optional = compactObject({
    org: opts.org || undefined,
    registryRepo: opts.registryRepo || undefined,
    since: opts.since || undefined,
    tokenCmd: opts.tokenCmd || undefined,
    telemetryPath: opts.telemetryPath || undefined,
    perfBudgetMs: opts.perfBudgetMs,
    reposRoot: opts.reposRoot || undefined,
    fallbackWorktreeRepoDir: opts.repoDir || undefined,
    staleDays: opts.staleDays,
    runGit: opts.runGit,
    fetchImpl: opts.fetchImpl,
    token: opts.token,
    collectRunnerBilling: opts.collectRunnerBilling,
    cacheFilePath: opts.cacheFilePath,
    lifecycleEventsPath: opts.lifecycleEventsPath || undefined,
    runArtifactsDir: opts.runArtifactsDir || undefined,
    hilRepos: opts.hilRepos,
  });
  return {
    kind: "dashboard-serve",
    host: opts.host,
    port: parseDashboardPort(opts.portRaw),
    once: opts.once,
    pretty: opts.pretty,
    ndjson: opts.ndjson,
    collection: opts.collection,
    log: opts.log,
    renderOptions: compactObject({ title: opts.title || undefined, theme }),
    configuredRepos: opts.configuredRepos,
    ...optional,
  };
}

async function loadSnapshotDashboardInput(
  opts: RunDashboardCliOptions,
  sinceCutoffMs: number | null,
): Promise<AutomationDashboardInput> {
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
  return {
    status: computeFleetStatus(repoSnapshots, { observedAt: opts.observedAt }),
    bottlenecks: analyzeBottlenecks({
      events,
      repoSnapshots,
      observedAt: opts.observedAt,
      mainRedDurationMs: mainRed.mainRedDurationMs,
      mainRedByRepo: mainRed.mainRedByRepo,
      ...compactObject({ perfBudgetMs: opts.perfBudgetMs }),
    }),
    traces: queryTraces(events, { observedAt: opts.observedAt }),
    repoConventions,
    mainRedDurationMs: mainRed.mainRedDurationMs,
    mainRedByRepo: mainRed.mainRedByRepo,
  };
}

async function loadLiveOnceDashboardInput(
  opts: RunDashboardCliOptions,
): Promise<AutomationDashboardInput> {
  const parsedObservedAtMs = Date.parse(opts.observedAt);
  const daemonOpts: Parameters<typeof createMonitorDaemon>[0] = {
    repos: opts.configuredRepos,
    cacheFilePath: resolveCliCachePath(opts),
    ...compactObject({
      org: opts.org || undefined,
      registryRepo: opts.registryRepo || undefined,
      since: opts.since || undefined,
      telemetryFile: opts.telemetryPath || undefined,
      perfBudgetMs: opts.perfBudgetMs,
      nowMs: Number.isFinite(parsedObservedAtMs) ? () => parsedObservedAtMs : undefined,
      fetchImpl: opts.fetchImpl,
      token: opts.token,
      tokenCmd: opts.tokenCmd || undefined,
      reposRoot: opts.reposRoot || undefined,
      staleDays: opts.staleDays,
      runGit: opts.runGit,
      collectRunnerBilling: opts.collectRunnerBilling,
    }),
  };
  const daemon = createMonitorDaemon(daemonOpts);
  const state = await daemon.runCycle();
  daemon.stop();
  return {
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
}

async function loadTelemetryOnlyDashboardInput(
  opts: RunDashboardCliOptions,
  sinceCutoffMs: number | null,
): Promise<AutomationDashboardInput> {
  const events = filterRecordsSince(
    await readJsonlRecords<Record<string, unknown>>(opts.telemetryPath ?? ""),
    sinceCutoffMs,
  );
  const mainRed = computeMainRedBreakdown(events, opts.observedAt);
  return {
    status: computeFleetStatus([], { observedAt: opts.observedAt }),
    bottlenecks: analyzeBottlenecks({
      events,
      repoSnapshots: [],
      observedAt: opts.observedAt,
      mainRedDurationMs: mainRed.mainRedDurationMs,
      mainRedByRepo: mainRed.mainRedByRepo,
      ...compactObject({ perfBudgetMs: opts.perfBudgetMs }),
    }),
    traces: queryTraces(events, { observedAt: opts.observedAt }),
    mainRedDurationMs: mainRed.mainRedDurationMs,
    mainRedByRepo: mainRed.mainRedByRepo,
  };
}

async function resolveDashboardInput(
  opts: RunDashboardCliOptions,
  sinceCutoffMs: number | null,
  hasLiveTarget: boolean,
): Promise<ResolvedDashboardInput> {
  if (opts.demo) {
    const demo = await loadDemoDashboardInput({
      ...compactObject({ perfBudgetMs: opts.perfBudgetMs }),
      sinceCutoffMs,
    });
    return {
      input: demo.input,
      observedAt: demo.observedAt,
      demoEventsPath: demo.paths.eventsPath,
      demoArtifactsDir: demo.paths.artifactsDir,
    };
  }
  if (opts.inputPath) {
    const input = await loadDashboardInputPayload(
      opts.inputPath,
      opts.observedAt,
      opts.perfBudgetMs,
      sinceCutoffMs,
    );
    return { input, observedAt: opts.observedAt };
  }
  if (opts.snapshotPath) {
    return {
      input: await loadSnapshotDashboardInput(opts, sinceCutoffMs),
      observedAt: opts.observedAt,
    };
  }
  if (hasLiveTarget) {
    return { input: await loadLiveOnceDashboardInput(opts), observedAt: opts.observedAt };
  }
  if (opts.telemetryPath) {
    return {
      input: await loadTelemetryOnlyDashboardInput(opts, sinceCutoffMs),
      observedAt: opts.observedAt,
    };
  }
  return { input: null, observedAt: opts.observedAt };
}

async function serveStaticDashboard(
  opts: RunDashboardCliOptions,
  normalized: ReturnType<typeof normalizeDashboardSnapshot>,
  renderOptions: AutomationDashboardOptions,
  resolved: ResolvedDashboardInput,
): Promise<DashboardCliResult> {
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
      ...compactObject({ budget: normalized.budget ?? undefined }),
      history: normalized.history,
      repoConventions: normalized.repoConventions,
      collector: normalized.collector,
      mainRedDurationMs: normalized.mainRedDurationMs,
      mainRedByRepo: normalized.mainRedByRepo,
    }),
    renderOptions: { ...renderOptions, apiStateUrl: "/api/state" },
    ...buildLiveServerExtensions({
      lifecycleEventsPath: opts.lifecycleEventsPath ?? resolved.demoEventsPath,
      runArtifactsDir: opts.runArtifactsDir ?? resolved.demoArtifactsDir,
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

function writeDashboardOutputFile(
  opts: RunDashboardCliOptions,
  normalized: ReturnType<typeof normalizeDashboardSnapshot>,
  html: string,
): DashboardCliResult {
  const outputPath = opts.outputPath ?? "";
  mkdirSync(path.dirname(path.resolve(outputPath)), { recursive: true });
  writeFileSync(outputPath, html, "utf8");
  const payload = {
    kind: "dashboard",
    outputPath,
    bytes: Buffer.byteLength(html, "utf8"),
    observedAt: normalized.observedAt,
    stageCount: AUTOMATION_LIFECYCLE_STAGES.length,
    repoCount: normalized.status.summary.repoCount,
    prCount: normalized.status.summary.totalPrs,
    bottleneckCount: normalized.bottlenecks.bottlenecks.length,
  };
  const stdout = opts.pretty
    ? `Wrote automation dashboard HTML (${payload.bytes} bytes) to ${escapeTableCell(outputPath)}\n`
    : formatSchemaJson(payload, { ndjson: opts.ndjson });
  return { exitCode: 0, stdout, stderr: "" };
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
    return startLiveMonitorServer(buildLiveDashboardServerOptions(opts, theme));
  }

  const resolved = await resolveDashboardInput(opts, sinceCutoffMs, hasLiveTarget);
  const renderOptions: AutomationDashboardOptions = {
    ...compactObject({ title: opts.title || undefined, theme }),
    generatedAt: resolved.observedAt,
  };
  const normalized = normalizeDashboardSnapshot(resolved.input, renderOptions);

  if (opts.serve) {
    return serveStaticDashboard(opts, normalized, renderOptions, resolved);
  }

  const html = renderAutomationDashboardHtml(normalized, renderOptions);
  if (opts.outputPath) {
    return writeDashboardOutputFile(opts, normalized, html);
  }
  return { exitCode: 0, stdout: html, stderr: "" };
}

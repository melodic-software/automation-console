import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { type CollectionConfig, hasAnyLiveScopeTarget } from "./cli-args.ts";
import {
  buildSnapshotReports,
  loadDashboardInputPayload,
  parseDashboardPort,
  parseDashboardTheme,
  readTelemetrySince,
} from "./cli-dashboard-input.ts";
import { loadDemoDashboardInput } from "./cli-demo.ts";
import { buildLiveServerExtensions } from "./cli-live-events.ts";
import {
  buildSharedDaemonOptions,
  type CliCommandResult,
  type LiveDaemonInputs,
  okResult,
  pickDashboardReports,
  type StartLiveMonitorServerOptions,
  startLiveMonitorServer,
} from "./cli-serve.ts";
import { loadSnapshotFile } from "./cli-snapshot-file.ts";
import { compactObject } from "./shared/guards.ts";
import { escapeTableCell, formatSchemaJson } from "./shared/ndjson-format.ts";
import type {
  AutomationDashboardInput,
  AutomationDashboardOptions,
  DashboardTheme,
} from "./shared/types.ts";
import {
  createMonitorDaemon,
  parseSinceCutoff,
  resolveGitHubHostConfig,
} from "./slices/daemon/index.ts";
import {
  AUTOMATION_LIFECYCLE_STAGES,
  normalizeDashboardSnapshot,
  renderAutomationDashboardHtml,
} from "./slices/dashboard/index.ts";
import {
  assertLoopbackHost,
  attachRemoteIngress,
  scrubSecrets,
  startDashboardServer,
} from "./slices/web-ui/index.ts";

export interface RunDashboardCliOptions extends LiveDaemonInputs {
  readonly demo?: boolean;
  readonly inputPath?: string;
  readonly snapshotPath?: string;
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
  readonly observedAt: string;
  readonly repoDir?: string;
  readonly lifecycleEventsPath?: string | undefined;
  readonly runArtifactsDir?: string | undefined;
  readonly hilRepos?: readonly string[] | undefined;
  readonly hilOrgs?: readonly string[] | undefined;
}

interface ResolvedDashboardInput {
  readonly input: AutomationDashboardInput;
  readonly observedAt: string;
  readonly demoEventsPath?: string;
  readonly demoArtifactsDir?: string;
}

function buildLiveDashboardServerOptions(
  opts: RunDashboardCliOptions,
  theme: DashboardTheme | undefined,
): StartLiveMonitorServerOptions {
  return {
    ...opts,
    kind: "dashboard-serve",
    port: parseDashboardPort(opts.portRaw),
    renderOptions: compactObject({ title: opts.title || undefined, theme }),
    ...compactObject({ fallbackWorktreeRepoDir: opts.repoDir || undefined }),
  };
}

async function loadOfflineDashboardInput(
  opts: RunDashboardCliOptions,
  sinceCutoffMs: number | null,
): Promise<AutomationDashboardInput> {
  const repoSnapshots = loadSnapshotFile(opts.snapshotPath);
  return buildSnapshotReports({
    events: await readTelemetrySince(opts.telemetryPath, sinceCutoffMs),
    repoSnapshots,
    observedAt: opts.observedAt,
    perfBudgetMs: opts.perfBudgetMs,
    githubHost: opts.githubHost,
  });
}

async function loadLiveOnceDashboardInput(
  opts: RunDashboardCliOptions,
): Promise<AutomationDashboardInput> {
  const parsedObservedAtMs = Date.parse(opts.observedAt);
  const daemon = createMonitorDaemon({
    ...buildSharedDaemonOptions(opts),
    ...compactObject({
      nowMs: Number.isFinite(parsedObservedAtMs) ? () => parsedObservedAtMs : undefined,
    }),
  });
  const state = await daemon.runCycle();
  daemon.stop();
  return pickDashboardReports(state);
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
    const input = await loadDashboardInputPayload(opts.inputPath, {
      observedAt: opts.observedAt,
      perfBudgetMs: opts.perfBudgetMs,
      githubHost: opts.githubHost,
      sinceCutoffMs,
    });
    return { input, observedAt: opts.observedAt };
  }
  if (opts.snapshotPath) {
    return {
      input: await loadOfflineDashboardInput(opts, sinceCutoffMs),
      observedAt: opts.observedAt,
    };
  }
  if (hasLiveTarget) {
    return { input: await loadLiveOnceDashboardInput(opts), observedAt: opts.observedAt };
  }
  if (opts.telemetryPath) {
    return {
      input: await loadOfflineDashboardInput(opts, sinceCutoffMs),
      observedAt: opts.observedAt,
    };
  }
  return { input: null, observedAt: opts.observedAt };
}

type NormalizedSnapshot = ReturnType<typeof normalizeDashboardSnapshot>;

function withConfiguredHost(
  normalized: NormalizedSnapshot,
  githubHost: string | undefined,
): NormalizedSnapshot {
  if (!githubHost || normalized.collector) return normalized;
  const { webBaseUrl } = resolveGitHubHostConfig({ host: githubHost });
  return { ...normalized, collector: { discoveryMode: "offline", webBaseUrl, errors: [] } };
}

async function serveStaticDashboard(
  opts: RunDashboardCliOptions,
  normalized: NormalizedSnapshot,
  renderOptions: AutomationDashboardOptions,
  resolved: ResolvedDashboardInput,
): Promise<CliCommandResult> {
  const port = parseDashboardPort(opts.portRaw);
  const dashboard = await startDashboardServer({
    host: opts.host,
    port,
    log: opts.log,
    getSnapshot: () => ({
      status: normalized.status,
      bottlenecks: normalized.bottlenecks,
      traces: normalized.traces,
      worktrees: normalized.worktrees,
      ...compactObject({
        budget: normalized.budget ?? undefined,
        recentRuns: normalized.recentRuns,
      }),
      history: normalized.history,
      repoConventions: normalized.repoConventions,
      collector: normalized.collector,
      mainRedDurationMs: normalized.mainRedDurationMs,
      mainRedByRepo: normalized.mainRedByRepo,
      ...(normalized.enterpriseActionsSpend
        ? { enterpriseActionsSpend: normalized.enterpriseActionsSpend }
        : {}),
      ...(normalized.orgVariables ? { orgVariables: normalized.orgVariables } : {}),
      ...(normalized.ccarHealth ? { ccarHealth: normalized.ccarHealth } : {}),
    }),
    renderOptions: { ...renderOptions, apiStateUrl: "/api/state" },
    ...buildLiveServerExtensions({
      lifecycleEventsPath: opts.lifecycleEventsPath ?? resolved.demoEventsPath,
      runArtifactsDir: opts.runArtifactsDir ?? resolved.demoArtifactsDir,
      hilRepos: opts.hilRepos,
      hilOrgs: opts.hilOrgs,
      failoverWorkflow: opts.failoverWorkflow,
      failoverRepository: opts.failoverRepository,
      failoverTargetTiers: opts.failoverTargetTiers,
      failoverRollbackTier: opts.failoverRollbackTier,
    }),
  });
  const server = await attachRemoteIngress(dashboard, opts.remoteIngress);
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
  if (opts.once) {
    await server.close();
    return okResult(stdout);
  }
  return { ...okResult(stdout), close: () => server.close() };
}

function writeDashboardOutputFile(
  opts: RunDashboardCliOptions,
  normalized: NormalizedSnapshot,
  html: string,
): CliCommandResult {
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
  return okResult(stdout);
}

export async function runDashboardCommand(opts: RunDashboardCliOptions): Promise<CliCommandResult> {
  const theme = parseDashboardTheme(opts.themeRaw);
  if (opts.serve) assertLoopbackHost(opts.host);
  const sinceCutoffMs = parseSinceCutoff(opts.since)?.ms ?? null;
  const hasLiveTarget = hasAnyLiveScopeTarget(opts);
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
  const normalized = withConfiguredHost(
    normalizeDashboardSnapshot(resolved.input, renderOptions),
    opts.demo ? undefined : opts.githubHost,
  );

  if (opts.serve) {
    return serveStaticDashboard(opts, normalized, renderOptions, resolved);
  }

  const html = renderAutomationDashboardHtml(scrubSecrets(normalized), renderOptions);
  if (opts.outputPath) {
    return writeDashboardOutputFile(opts, normalized, html);
  }
  return okResult(html);
}

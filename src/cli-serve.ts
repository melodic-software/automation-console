import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

import { type CollectionConfig, extractScopeOptions, type ScopeOptionsInput } from "./cli-args.ts";
import {
  bridgeDaemonEventsToSse,
  buildLiveServerExtensions,
  type LiveServerExtensionInputs,
} from "./cli-live-events.ts";
import { compactObject } from "./shared/guards.ts";
import { escapeTableCell, formatSchemaJson } from "./shared/ndjson-format.ts";
import type { AutomationDashboardOptions, MonitoredRepoConfig } from "./shared/types.ts";
import { createMonitorDaemon, resolveDefaultArtifactCachePath } from "./slices/daemon/index.ts";
import { AUTOMATION_LIFECYCLE_STAGES } from "./slices/dashboard/index.ts";
import {
  assertLoopbackHost,
  attachRemoteIngress,
  createTransportHilMutationClient,
  type DashboardServerHandle,
  type DashboardSnapshot,
  type RemoteIngressOptions,
  startDashboardServer,
} from "./slices/web-ui/index.ts";
import { auditWorktrees } from "./slices/worktree-audit/index.ts";

type MonitorDaemonOptions = Parameters<typeof createMonitorDaemon>[0];
type MonitorDaemonState = ReturnType<ReturnType<typeof createMonitorDaemon>["getState"]>;

export interface LiveDaemonInputs extends ScopeOptionsInput {
  readonly configuredRepos: readonly MonitoredRepoConfig[];
  readonly since?: string;
  readonly tokenCmd?: string;
  readonly eventCmd?: string;
  readonly telemetryPath?: string;
  readonly perfBudgetMs?: number;
  readonly reposRoot?: string;
  readonly staleDays?: number;
  readonly runGit?: (cwd: string, args: readonly string[]) => string;
  readonly fetchImpl?: typeof fetch;
  readonly token?: string | null;
  readonly collectRunnerBilling?: boolean | undefined;
  readonly actionsMonthlyBudgetUsd?: number | undefined;
  readonly orgVariablePrefixes?: readonly string[] | undefined;
  readonly failoverWorkflow?: string | undefined;
  readonly failoverRepository?: string | undefined;
  readonly failoverTargetTiers?: readonly string[] | undefined;
  readonly failoverRollbackTier?: string | undefined;
  readonly ccarUrl?: string | undefined;
  readonly cacheFilePath?: string | null | undefined;
  readonly remoteIngress?: RemoteIngressOptions | undefined;
}

export interface StartLiveMonitorServerOptions extends LiveServerExtensionInputs, LiveDaemonInputs {
  readonly kind: "serve" | "dashboard-serve";
  readonly host: string;
  readonly port: number;
  readonly once: boolean;
  readonly pretty: boolean;
  readonly ndjson: boolean;
  readonly collection: CollectionConfig;
  readonly log: (line: string) => void;
  readonly renderOptions: AutomationDashboardOptions;
  readonly fallbackWorktreeRepoDir?: string;
}

export interface CliCommandResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly close?: () => Promise<void>;
  readonly triggerCycle?: () => void;
}

export function okResult(stdout: string): CliCommandResult {
  return { exitCode: 0, stdout, stderr: "" };
}

export function resolveCliCachePath(opts: {
  readonly cacheFilePath?: string | null | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
}): string | null {
  if (opts.cacheFilePath !== undefined) return opts.cacheFilePath;
  if (opts.fetchImpl || process.env.NODE_TEST_CONTEXT) return null;
  return resolveDefaultArtifactCachePath();
}

export function buildSharedDaemonOptions(opts: LiveDaemonInputs): MonitorDaemonOptions {
  return {
    repos: opts.configuredRepos,
    cacheFilePath: resolveCliCachePath(opts),
    ...extractScopeOptions(opts),
    ...compactObject({
      since: opts.since || undefined,
      telemetryFile: opts.telemetryPath || undefined,
      perfBudgetMs: opts.perfBudgetMs,
      fetchImpl: opts.fetchImpl,
      token: opts.token,
      tokenCmd: opts.tokenCmd || undefined,
      eventCmd: opts.eventCmd || undefined,
      reposRoot: opts.reposRoot || undefined,
      staleDays: opts.staleDays,
      runGit: opts.runGit,
      collectRunnerBilling: opts.collectRunnerBilling,
      actionsMonthlyBudgetUsd: opts.actionsMonthlyBudgetUsd,
      orgVariablePrefixes: opts.orgVariablePrefixes,
      failoverWorkflow: opts.failoverWorkflow,
      failoverRepository: opts.failoverRepository,
      failoverTargetTiers: opts.failoverTargetTiers,
      failoverRollbackTier: opts.failoverRollbackTier,
      ccarUrl: opts.ccarUrl,
    }),
  };
}

const FALLBACK_WORKTREE_CACHE_TTL_MS = 15_000;

function createFallbackWorktreeReader(
  opts: StartLiveMonitorServerOptions,
): (live: MonitorDaemonState) => MonitorDaemonState["worktrees"] {
  let cached: MonitorDaemonState["worktrees"] = null;
  let cachedKey = "";
  let cachedAtMs = 0;

  return (live) => {
    if (live.worktrees || !opts.fallbackWorktreeRepoDir) return live.worktrees;
    const key = `${live.revision ?? ""}|${live.status.observedAt}`;
    const now = Date.now();
    if (cachedKey === key && now - cachedAtMs < FALLBACK_WORKTREE_CACHE_TTL_MS) {
      return cached;
    }
    try {
      cached = auditWorktrees({
        repoDir: opts.fallbackWorktreeRepoDir,
        ...(opts.staleDays === undefined ? {} : { staleDays: opts.staleDays }),
        ...(opts.runGit ? { runGit: opts.runGit } : {}),
      });
    } catch {
      cached = null;
    }
    cachedKey = key;
    cachedAtMs = now;
    return cached;
  };
}

export function pickDashboardReports(live: MonitorDaemonState) {
  return {
    status: live.status,
    bottlenecks: live.bottlenecks,
    traces: live.traces,
    worktrees: live.worktrees,
    budget: live.budget,
    history: live.history,
    repoConventions: live.repoConventions,
    collector: live.collector,
    mainRedDurationMs: live.mainRedDurationMs,
    mainRedByRepo: live.mainRedByRepo,
    ...(live.enterpriseActionsSpend ? { enterpriseActionsSpend: live.enterpriseActionsSpend } : {}),
    ...(live.orgVariables ? { orgVariables: live.orgVariables } : {}),
    ...(live.ccarHealth ? { ccarHealth: live.ccarHealth } : {}),
    ...(live.localCapacity ? { localCapacity: live.localCapacity } : {}),
    ...(live.hostSystemd ? { hostSystemd: live.hostSystemd } : {}),
  };
}

function toDashboardSnapshot(
  live: MonitorDaemonState,
  readWorktrees: (live: MonitorDaemonState) => MonitorDaemonState["worktrees"],
): DashboardSnapshot {
  const base: DashboardSnapshot = {
    ...pickDashboardReports(live),
    ...(live.recentRuns ? { recentRuns: live.recentRuns } : {}),
    ...(live.revision === undefined ? {} : { revision: live.revision }),
  };
  if (live.worktrees) return base;
  return {
    ...base,
    get worktrees() {
      return readWorktrees(live);
    },
  };
}

function formatStartupOutput(
  opts: StartLiveMonitorServerOptions,
  server: DashboardServerHandle,
  initialState: MonitorDaemonState,
): string {
  const initialCycleCount = initialState.collector.cycleCount ?? 0;
  const pollIntervalMs = initialState.collector.pollIntervalMs ?? opts.collection.pollIntervalMs;

  if (opts.kind === "serve") {
    const payload = {
      kind: "serve",
      url: server.url,
      host: server.host,
      port: server.port,
      ...(opts.org ? { org: opts.org } : {}),
      pollIntervalMs,
      status: initialState.status,
      budget: initialState.budget,
    };
    return opts.pretty
      ? `Repository automation serving at ${escapeTableCell(server.url)}\n`
      : formatSchemaJson(payload, { ndjson: opts.ndjson });
  }

  const payload = {
    kind: "dashboard-serve",
    live: true,
    initializing: initialCycleCount === 0,
    cycleCount: initialCycleCount,
    url: server.url,
    host: server.host,
    port: server.port,
    pollIntervalMs,
    collection: initialState.collector.collection?.state ?? "active",
    ...(opts.org ? { org: opts.org } : {}),
    observedAt: initialState.status.observedAt,
    repoCount: initialState.status.summary.repoCount,
    stageCount: AUTOMATION_LIFECYCLE_STAGES.length,
  };
  return opts.pretty
    ? `Repository automation live dashboard at ${escapeTableCell(server.url)} (refresh ${Math.round(pollIntervalMs / 1000)}s)\n`
    : formatSchemaJson(payload, { ndjson: opts.ndjson });
}

function buildTerminalDockOptions(opts: StartLiveMonitorServerOptions) {
  const homeDir = os.homedir();
  const repoRoots: string[] = [];
  if (opts.reposRoot?.trim()) repoRoots.push(opts.reposRoot.trim());
  if (opts.org?.trim()) {
    const orgDir = path.join(homeDir, "repos", "github.com", opts.org.trim());
    if (existsSync(orgDir) && !repoRoots.includes(orgDir)) repoRoots.push(orgDir);
  }
  const envPlugins = process.env.AUTOMATION_CONSOLE_PLUGINS_ROOT?.trim() || "";
  const defaultPlugins = repoRoots
    .map((root) => path.join(root, "plugins"))
    .find((candidate) => existsSync(candidate));
  const pluginsRoot = envPlugins || defaultPlugins;
  return {
    env: process.env,
    ...(opts.reposRoot?.trim() ? { defaultCwd: opts.reposRoot.trim() } : {}),
    workspaceOptions: {
      configDir: path.join(homeDir, ".config", "automation-console"),
      ...(repoRoots.length > 0 ? { repoRoots } : {}),
    },
    ...(pluginsRoot ? { harnessOptions: { pluginsRoot } } : {}),
  };
}

export async function startLiveMonitorServer(
  opts: StartLiveMonitorServerOptions,
): Promise<CliCommandResult> {
  assertLoopbackHost(opts.host);

  const daemon = createMonitorDaemon({
    ...buildSharedDaemonOptions(opts),
    ...opts.collection,
    log: opts.log,
  });
  if (opts.once) {
    await daemon.start();
  }

  const readWorktrees = createFallbackWorktreeReader(opts);
  const hilMutationClient =
    opts.hilMutationClient ?? createTransportHilMutationClient(daemon.transport);
  const webBaseUrl = opts.webBaseUrl ?? daemon.transport.config.webBaseUrl;
  const resolvedCachePath = resolveCliCachePath(opts);
  const defaultOtlpSpoolPath = path.join(
    path.dirname(resolvedCachePath ?? resolveDefaultArtifactCachePath()),
    "otlp-ingest.jsonl",
  );
  let server: DashboardServerHandle;
  try {
    server = await startDashboardServer({
      host: opts.host,
      port: opts.port,
      log: opts.log,
      getSnapshot: () => toDashboardSnapshot(daemon.getState(), readWorktrees),
      renderOptions: {
        ...opts.renderOptions,
        refreshIntervalSec: Math.max(1, Math.round(opts.collection.pollIntervalMs / 1000)),
        apiStateUrl: "/api/state",
        webBaseUrl,
      },
      updateCollection: (change) => {
        daemon.updateSettings(change);
      },
      triggerRefresh: () => {
        daemon.triggerEvent("manual-refresh");
      },
      triggerRepoRefresh: (repository) => {
        daemon.triggerRepoRefresh(repository, "hil-mutation");
      },
      onExternalEvent: (event) => {
        daemon.pushEvent(event);
      },
      fetchRunJobs: daemon.fetchRunJobs,
      fetchRunArtifacts: daemon.fetchRunArtifacts,
      otlpIngest: { env: process.env, spoolPath: defaultOtlpSpoolPath },
      terminal: buildTerminalDockOptions(opts),
      ...buildLiveServerExtensions({ ...opts, hilMutationClient, webBaseUrl }),
    });
    server = await attachRemoteIngress(server, opts.remoteIngress);
  } catch (error) {
    daemon.stop();
    throw error;
  }

  const unbridgeEvents = bridgeDaemonEventsToSse(daemon.events, server.publishEvent, {
    webBaseUrl,
  });
  const onDaemonUpdate = (): void => {
    server.notifySnapshotUpdated();
  };
  daemon.events.on("update", onDaemonUpdate);
  if (!opts.once) {
    void daemon.start().catch((error: unknown) => {
      const message = daemon.recordError(error);
      opts.log(`automation-console daemon startup error: ${message}`);
    });
  }

  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    daemon.events.off("update", onDaemonUpdate);
    unbridgeEvents();
    await server.close();
    daemon.stop();
  };

  const stdout = formatStartupOutput(opts, server, daemon.getState());
  if (opts.once) {
    await close();
    return okResult(stdout);
  }
  return {
    exitCode: 0,
    stdout,
    stderr: "",
    close,
    triggerCycle: () => daemon.triggerEvent("manual-refresh"),
  };
}

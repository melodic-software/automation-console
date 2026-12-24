import { EventEmitter } from "node:events";
import { existsSync, watch } from "node:fs";

import { compactObject } from "../../shared/guards.ts";
import type {
  CollectorErrorEntry,
  CollectorMetadata,
  RepoCapabilities,
  RepoConventionSummary,
  RepoLiveMetadata,
  RepoSnapshotInput,
  WorktreeAuditReport,
} from "../../shared/types.ts";
import { resolveDiscoveryMode } from "./account-discovery.ts";
import { resolveSiblingStatePath } from "./artifact-disk-cache.ts";
import {
  type CollectionSettingsUpdate,
  createCollectionControl,
  formatLogLine,
} from "./collection-control.ts";
import { startCollection } from "./collection-time.ts";
import { buildCycleReports, buildInitialReports } from "./cycle-reports.ts";
import type { MonitorDaemonOptions, MonitorDaemonState } from "./monitor-config.ts";
import {
  buildCollectorMetadata,
  buildDaemonMemoryStats,
  collectDaemonTelemetryRecords,
  createUniqueLimitCollector,
  initializeDaemonDeps,
  publishCycleLogAndEvents,
  resolveCycleLastSuccessAt,
  resolveDaemonDiscoverySources,
} from "./monitor-daemon-helpers.ts";
import { type RefreshTargetsState, refreshMonitoredTargets } from "./org-discovery.ts";
import { describeReserveBreach } from "./rate-limit-tracker.ts";
import { collectRepoSnapshotsBatch, pruneRemovedRepos } from "./repo-snapshot-batch.ts";
import { createGitHubRunJobsFetcher } from "./run-jobs-fetcher.ts";
import { parseSinceCutoff } from "./telemetry-since.ts";
import { scrubToken } from "./token-provider.ts";
import { createWorktreeCycle } from "./worktree-cycle.ts";

export const DEFAULT_BUDGET_RESERVE = 2000;
const DEFAULT_DISCOVERY_INTERVAL_CYCLES = 5;
const DEFAULT_REPO_FETCH_CONCURRENCY = 4;

type CycleReports = ReturnType<typeof buildCycleReports>;
type PublishedReports = Omit<CycleReports, "mainRed"> & {
  readonly mainRed: Pick<CycleReports["mainRed"], "mainRedDurationMs" | "mainRedByRepo">;
};

export function createMonitorDaemon(options: MonitorDaemonOptions) {
  const events = new EventEmitter();
  const nowMs = options.nowMs ?? Date.now;
  const discoveryIntervalCycles = Math.max(
    1,
    options.discoveryIntervalCycles ?? DEFAULT_DISCOVERY_INTERVAL_CYCLES,
  );
  const repoFetchConcurrency = Math.max(
    1,
    options.repoFetchConcurrency ?? DEFAULT_REPO_FETCH_CONCURRENCY,
  );
  const budgetReserve = options.budgetReserve ?? DEFAULT_BUDGET_RESERVE;
  const limitCollector = createUniqueLimitCollector();
  let activeCycleErrors: CollectorErrorEntry[] = [];
  let tokenForScrub: string | null = null;
  const pushWarning = (repository: string, message: string): void => {
    activeCycleErrors.push(
      Object.freeze({ repository, message: scrubToken(message, tokenForScrub) }),
    );
  };
  const deps = initializeDaemonDeps({
    options,
    nowMs,
    budgetReserve,
    onWarning: pushWarning,
    onLimit: (repository, message) => limitCollector.add(repository, message),
  });
  const discoverySources = resolveDaemonDiscoverySources(options);
  const discoveryMode = resolveDiscoveryMode(discoverySources);
  const primaryOrg = options.org ?? options.orgs?.[0];
  tokenForScrub = deps.resolved.token;
  activeCycleErrors = activeCycleErrors.map(({ repository, message }) =>
    Object.freeze({ repository, message: scrubToken(message, tokenForScrub) }),
  );
  const { transport, client, configProvider, enableLiveTelemetry, registryMap } = deps;
  const { metadataProvider, capabilityProvider, resolved, telemetryCollector, obsCollector } = deps;
  const fetchRunJobs = createGitHubRunJobsFetcher(client, nowMs);
  const enableWorktreeAudit = options.enableWorktreeAudit ?? true;
  const auditCycle = enableWorktreeAudit ? createWorktreeCycle(options) : null;
  const snapshotByRepo = new Map<string, RepoSnapshotInput>();
  const conventionByRepo = new Map<string, RepoConventionSummary>();
  const metadataByRepo = new Map<string, RepoLiveMetadata>();
  const capabilitiesByRepo = new Map<string, RepoCapabilities>();
  const discoveryState: RefreshTargetsState = {
    discoveredRepos: Object.freeze([]),
    lastDiscoverySucceeded: false,
  };
  let lastSnapshots: readonly RepoSnapshotInput[] = Object.freeze([]);
  let lastConventions: readonly RepoConventionSummary[] = Object.freeze([]);
  let lastErrors: readonly CollectorErrorEntry[] = Object.freeze([]);
  let lastWorktrees: WorktreeAuditReport | null = null;
  let cycleCount = 0;
  let revision = 0;
  let timing: Partial<CollectorMetadata> = {};

  const sinceCutoffMs = parseSinceCutoff(options.since)?.ms ?? null;
  let reports: PublishedReports = {
    ...buildInitialReports(new Date(nowMs()).toISOString(), options.perfBudgetMs),
    mainRed: { mainRedDurationMs: null, mainRedByRepo: Object.freeze([]) },
    recentRuns: Object.freeze([]),
    history: Object.freeze([]),
  };

  let watcher: ReturnType<typeof watch> | null = null;
  let running = false;
  const control = createCollectionControl({
    enabled: options.enabled,
    pollIntervalMs: options.pollIntervalMs,
    budgetReserve,
    settingsFilePath: resolveSiblingStatePath(
      options.cacheFilePath,
      options.settingsFilePath,
      "settings.json",
    ),
    getReserveBreach: () => client.getReserveBreach?.() ?? null,
    runCycle,
    onError: recordError,
    log: options.log,
    nowMs,
  });

  function commitCycleReports(params: {
    readonly nextCycle: number;
    readonly observedAt: string;
    readonly targets: readonly { readonly owner: string; readonly repo: string }[];
    readonly snapshots: RepoSnapshotInput[];
    readonly telemetryRecords: readonly Record<string, unknown>[];
    readonly cycleErrors: readonly CollectorErrorEntry[];
    readonly finish: ReturnType<typeof startCollection>["finish"];
  }): void {
    cycleCount = params.nextCycle;
    revision += 1;
    lastSnapshots = Object.freeze(params.snapshots);
    lastConventions = Object.freeze(
      params.targets
        .map((t) => conventionByRepo.get(`${t.owner}/${t.repo}`))
        .filter((c): c is RepoConventionSummary => c !== undefined),
    );
    lastErrors = Object.freeze(params.cycleErrors);
    reports = buildCycleReports({
      snapshots: params.snapshots,
      records: params.telemetryRecords,
      observedAt: params.observedAt,
      history: reports.history,
      webBaseUrl: transport.config.webBaseUrl,
      ...(options.perfBudgetMs === undefined ? {} : { perfBudgetMs: options.perfBudgetMs }),
    });
    const completedAt = new Date(nowMs()).toISOString();
    timing = params.finish({
      completedAt,
      lastSuccessAt: resolveCycleLastSuccessAt(
        params.cycleErrors,
        params.snapshots,
        timing.lastSuccessAt,
        completedAt,
      ),
      sinceCutoffMs,
      cacheEntries: telemetryCollector.getArtifactCacheSize(),
      limits: limitCollector.list(),
      records: params.telemetryRecords,
    });
  }

  async function discoverTargets(nextCycle: number, cycleErrors: CollectorErrorEntry[]) {
    return refreshMonitoredTargets({
      client,
      configProvider,
      ...compactObject({
        registryMap,
        org: primaryOrg,
        sources: discoverySources.length > 0 ? discoverySources : undefined,
        host: options.githubHost ? transport.config.host : undefined,
        discoveryConcurrency: options.discoveryConcurrency,
      }),
      ...(metadataProvider ? { metadataProvider, metadataByRepo } : {}),
      ...(capabilityProvider ? { capabilityProvider, capabilitiesByRepo } : {}),
      explicitRepos: options.repos,
      conventionByRepo,
      state: discoveryState,
      cycleCount: nextCycle,
      discoveryIntervalCycles,
      shouldLoadExplicitConfig:
        options.configProvider !== undefined || options.fetchRepo === undefined,
      token: resolved.token,
      cycleErrors,
    });
  }

  const handleMidCycleReserve = (
    nextCycle: number,
    cycleErrors: CollectorErrorEntry[],
    finish: ReturnType<typeof startCollection>["finish"],
  ): boolean => {
    const breach = client.getReserveBreach?.();
    if (!breach || lastSnapshots.length === 0) return false;
    cycleErrors.push(Object.freeze({ repository: "*", message: describeReserveBreach(breach) }));
    cycleCount = nextCycle;
    revision += 1;
    lastErrors = Object.freeze(cycleErrors);
    timing = finish({
      completedAt: new Date(nowMs()).toISOString(),
      lastSuccessAt: timing.lastSuccessAt,
      sinceCutoffMs,
      cacheEntries: telemetryCollector.getArtifactCacheSize(),
      limits: limitCollector.list(),
      records: [],
    });
    return true;
  };

  async function executeCycleBody(
    nextCycle: number,
    observedAt: string,
    cycleErrors: CollectorErrorEntry[],
  ): Promise<void> {
    const { mark, finish } = startCollection(observedAt);
    const targets = await discoverTargets(nextCycle, cycleErrors);
    mark("Discovery");
    pruneRemovedRepos(targets, conventionByRepo);
    if (handleMidCycleReserve(nextCycle, cycleErrors, finish)) return;
    const snapshots = await collectRepoSnapshotsBatch({
      targets,
      client,
      observedAt,
      concurrency: repoFetchConcurrency,
      conventionByRepo,
      snapshotByRepo,
      ...(registryMap ? { registryMap } : {}),
      capabilitiesByRepo,
      token: resolved.token,
      ...(options.fetchRepo ? { fetchRepo: options.fetchRepo } : {}),
      cycleErrors,
    });
    mark("Pull requests and issues");
    const telemetryRecords = await collectDaemonTelemetryRecords({
      ...(options.telemetryFile ? { telemetryFile: options.telemetryFile } : {}),
      sinceCutoffMs,
      enableLiveTelemetry,
      telemetryCollector,
      targets,
      snapshots,
      conventionByRepo,
      ...(registryMap ? { registryMap } : {}),
      metadataByRepo,
      capabilitiesByRepo,
      observedAt,
    });
    mark("History");
    lastWorktrees = auditCycle
      ? await auditCycle({ targets, cycleCount: nextCycle, observedAt }, cycleErrors)
      : null;
    mark("Worktrees");
    await obsCollector.collect({ observedAt, targets, capabilitiesByRepo });
    mark("Observability");
    client.persistEtagCache?.();
    commitCycleReports({
      nextCycle,
      observedAt,
      targets,
      snapshots,
      telemetryRecords,
      cycleErrors,
      finish,
    });
  }

  async function runCycle(): Promise<MonitorDaemonState> {
    if (running) return getState();
    running = true;
    try {
      const budgetBefore = client.getBudgetState();
      const observedAt = new Date(nowMs()).toISOString();
      const cycleErrors = activeCycleErrors;
      limitCollector.reset();
      await executeCycleBody(cycleCount + 1, observedAt, cycleErrors);
      return publishCycleLogAndEvents({
        log: options.log,
        events,
        client,
        cycle: cycleCount,
        durationMs: timing.durationsMs?.Total ?? null,
        pollIntervalMs: control.settings().pollIntervalMs,
        budgetBefore,
        cycleErrors,
        lastErrors,
        observedAt,
        state: getState(),
      });
    } finally {
      activeCycleErrors = [];
      running = false;
    }
  }

  function recordError(error: unknown): string {
    const message = scrubToken(
      error instanceof Error ? error.message : String(error),
      resolved.token,
    );
    revision += 1;
    lastErrors = Object.freeze([Object.freeze({ repository: "*", message, fatal: true })]);
    options.log?.(formatLogLine("cycle", { outcome: "failed", error: JSON.stringify(message) }));
    events.emit("cycle-error", {
      message,
      errors: lastErrors,
      observedAt: new Date(nowMs()).toISOString(),
    });
    return message;
  }

  function getState(): MonitorDaemonState {
    const collector = buildCollectorMetadata({
      discoveryMode,
      primaryOrg,
      webBaseUrl: transport.config.webBaseUrl,
      collection: control.describe(),
      tokenSource: resolved.source,
      cycleCount,
      errors: lastErrors,
      timing,
    });
    return Object.freeze({
      snapshots: lastSnapshots,
      status: reports.status,
      bottlenecks: reports.bottlenecks,
      traces: reports.traces,
      worktrees: lastWorktrees,
      budget: client.getBudgetState(),
      repoConventions: lastConventions,
      history: reports.history,
      collector,
      mainRedDurationMs: reports.mainRed.mainRedDurationMs,
      mainRedByRepo: reports.mainRed.mainRedByRepo,
      recentRuns: reports.recentRuns,
      ...obsCollector.getState(),
      revision,
      tokenSource: resolved.source,
      errors: lastErrors,
      lastError: lastErrors[0]?.message ?? null,
    });
  }

  async function start(): Promise<MonitorDaemonState> {
    await control.start();
    if (!control.isStarted()) return getState();
    if (options.telemetryFile && existsSync(options.telemetryFile)) {
      watcher = watch(options.telemetryFile, control.wake);
    }
    events.on("wake", control.wake);
    return getState();
  }
  const triggerEvent = (reason = "external-event"): void => void events.emit("wake", reason);
  const updateSettings = (change: CollectionSettingsUpdate): MonitorDaemonState => {
    control.update(change);
    revision += 1;
    return getState();
  };
  const stop = (): void => {
    control.stop();
    watcher?.close();
    watcher = null;
    client.persistEtagCache?.();
    events.removeAllListeners();
  };
  const getMemoryStats = () =>
    buildDaemonMemoryStats({
      client,
      telemetryCollector,
      snapshotCount: snapshotByRepo.size,
      conventionCount: conventionByRepo.size,
      historyLength: reports.history.length,
    });
  return Object.freeze({
    events,
    transport,
    runCycle,
    triggerEvent,
    updateSettings,
    recordError,
    start,
    stop,
    getState,
    fetchRunJobs,
    getMemoryStats,
  });
}

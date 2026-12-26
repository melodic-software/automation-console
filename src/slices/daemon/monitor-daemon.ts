import { EventEmitter } from "node:events";

import type {
  CollectorErrorEntry,
  CollectorMetadata,
  MonitoredRepoConfig,
  RepoConventionSummary,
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
import {
  buildDaemonCycleConventions,
  buildInitialPublishedReports,
  buildMonitorDaemonState,
  collectTieredSnapshots,
  createCollectionTierScheduler,
  createDaemonRuntimeStores,
  createDaemonTargetDiscoverer,
  type PublishedCycleReports,
  resolveDaemonCyclePlan,
} from "./collection-tiers.ts";
import { startCollection } from "./collection-time.ts";
import { buildCycleReports } from "./cycle-reports.ts";
import type { MonitorDaemonOptions, MonitorDaemonState } from "./monitor-config.ts";
import {
  buildDaemonMemoryStats,
  collectDaemonTelemetryRecords,
  createUniqueLimitCollector,
  initializeDaemonDeps,
  publishCycleLogAndEvents,
  resolveCycleLastSuccessAt,
  resolveDaemonDiscoverySources,
  watchTelemetryFile,
} from "./monitor-daemon-helpers.ts";
import { attachDaemonEventSource } from "./ndjson-event-source.ts";
import { describeReserveBreach } from "./rate-limit-tracker.ts";
import { createGitHubRunArtifactsFetcher } from "./run-artifacts-fetcher.ts";
import { createGitHubRunJobsFetcher } from "./run-jobs-fetcher.ts";
import { parseSinceCutoff } from "./telemetry-since.ts";
import { scrubToken } from "./token-provider.ts";
import { createWorktreeCycle } from "./worktree-cycle.ts";

export const DEFAULT_BUDGET_RESERVE = 2000;

export function createMonitorDaemon(options: MonitorDaemonOptions) {
  const events = new EventEmitter();
  const nowMs = options.nowMs ?? Date.now;
  const discoveryIntervalCycles = Math.max(1, options.discoveryIntervalCycles ?? 5);
  const repoFetchConcurrency = Math.max(1, options.repoFetchConcurrency ?? 4);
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
  const { transport, client, enableLiveTelemetry, registryMap } = deps;
  const { resolved, telemetryCollector, obsCollector } = deps;
  const fetchRunJobs = createGitHubRunJobsFetcher(client, nowMs);
  const fetchRunArtifacts = createGitHubRunArtifactsFetcher(client);
  const auditCycle = (options.enableWorktreeAudit ?? true) ? createWorktreeCycle(options) : null;
  const stores = createDaemonRuntimeStores();
  const { snapshotByRepo, conventionByRepo, metadataByRepo, capabilitiesByRepo, discoveryState } =
    stores;
  const tierScheduler = createCollectionTierScheduler({
    slowAnalyticsIntervalMs: options.slowAnalyticsIntervalMs,
    nowMs,
  });
  let lastTargets: readonly MonitoredRepoConfig[] = Object.freeze([]);
  let lastSnapshots: readonly RepoSnapshotInput[] = Object.freeze([]);
  let lastConventions: readonly RepoConventionSummary[] = Object.freeze([]);
  let lastErrors: readonly CollectorErrorEntry[] = Object.freeze([]);
  let lastWorktrees: WorktreeAuditReport | null = null;
  let cycleCount = 0;
  let revision = 0;
  let timing: Partial<CollectorMetadata> = {};

  const sinceCutoffMs = parseSinceCutoff(options.since)?.ms ?? null;
  let reports: PublishedCycleReports = buildInitialPublishedReports(
    new Date(nowMs()).toISOString(),
    options.perfBudgetMs,
  );

  let watcher: ReturnType<typeof watchTelemetryFile> = null;
  let running = false;
  const control = createCollectionControl({
    enabled: options.enabled,
    pollIntervalMs: options.pollIntervalMs,
    reconcileIntervalMs: options.reconcileIntervalMs,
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
    lastConventions = buildDaemonCycleConventions(params.targets, conventionByRepo);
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
    timing = finishTiming(
      params.finish,
      resolveCycleLastSuccessAt(
        params.cycleErrors,
        params.snapshots,
        timing.lastSuccessAt,
        completedAt,
      ),
      params.telemetryRecords,
    );
  }

  const discoverTargets = createDaemonTargetDiscoverer({
    options,
    deps,
    primaryOrg,
    discoverySources,
    discoveryIntervalCycles,
    discoveryState,
    conventionByRepo,
    metadataByRepo,
    capabilitiesByRepo,
  });

  const finishTiming = (
    finish: ReturnType<typeof startCollection>["finish"],
    lastSuccessAt: string | undefined,
    records: readonly Record<string, unknown>[],
  ) =>
    finish({
      completedAt: new Date(nowMs()).toISOString(),
      lastSuccessAt,
      sinceCutoffMs,
      cacheEntries: telemetryCollector.getArtifactCacheSize(),
      limits: limitCollector.list(),
      records,
    });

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
    timing = finishTiming(finish, timing.lastSuccessAt, []);
    return true;
  };

  async function executeCycleBody(
    nextCycle: number,
    observedAt: string,
    cycleErrors: CollectorErrorEntry[],
  ): Promise<void> {
    const { mark, finish } = startCollection(observedAt);
    const { targets, plan } = await resolveDaemonCyclePlan({
      nextCycle,
      cycleErrors,
      lastTargets,
      tierScheduler,
      snapshotByRepo,
      conventionByRepo,
      telemetryCollector,
      discoverTargets,
      mark,
    });
    if (!plan.isTargeted) {
      lastTargets = targets;
      if (handleMidCycleReserve(nextCycle, cycleErrors, finish)) return;
    }
    const snapshots = await collectTieredSnapshots({
      targets,
      fetchTargets: plan.fetchTargets,
      isTargeted: plan.isTargeted,
      deps,
      options,
      observedAt,
      concurrency: repoFetchConcurrency,
      conventionByRepo,
      snapshotByRepo,
      capabilitiesByRepo,
      cycleErrors,
    });
    mark("Pull requests and issues");
    const runSlowAnalytics = !plan.isTargeted && tierScheduler.isSlowAnalyticsDue();
    const telemetryRecords = await collectDaemonTelemetryRecords({
      ...(options.telemetryFile ? { telemetryFile: options.telemetryFile } : {}),
      ...(registryMap ? { registryMap } : {}),
      sinceCutoffMs,
      enableLiveTelemetry,
      telemetryCollector,
      targets,
      snapshots,
      conventionByRepo,
      metadataByRepo,
      capabilitiesByRepo,
      observedAt,
      cycleErrors,
      skipGitHubFetch: !runSlowAnalytics,
    });
    mark("History");
    lastWorktrees =
      auditCycle && !plan.isTargeted
        ? await auditCycle({ targets, cycleCount: nextCycle, observedAt }, cycleErrors)
        : lastWorktrees;
    mark("Worktrees");
    await obsCollector.collect({
      observedAt,
      targets,
      capabilitiesByRepo,
      includeGitHub: runSlowAnalytics,
    });
    if (runSlowAnalytics) tierScheduler.markSlowAnalyticsRun();
    mark("Observability");
    client.persistEtagCache?.({ force: false });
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
    return buildMonitorDaemonState({
      discoveryMode,
      primaryOrg,
      webBaseUrl: transport.config.webBaseUrl,
      collection: control.describe(),
      tokenSource: resolved.source,
      cycleCount,
      revision,
      errors: lastErrors,
      timing,
      snapshots: lastSnapshots,
      repoConventions: lastConventions,
      worktrees: lastWorktrees,
      reports,
      client,
      obsCollector,
    });
  }

  const triggerEvent = (reason = "external-event"): void => void events.emit("wake", reason);
  const triggerRepoRefresh = (repository: string, reason = "hil-mutation"): void => {
    tierScheduler.enqueueRepoRefresh(repository);
    events.emit("wake", reason);
  };
  const isMonitoredRepo = (repo: string): boolean => {
    const key = repo.toLowerCase();
    return lastTargets.some((t) => `${t.owner}/${t.repo}`.toLowerCase() === key);
  };
  const eventBridge = attachDaemonEventSource({
    ...options,
    token: resolved.token,
    onActiveChange: control.setEventSourceActive,
    enqueueRepoRefresh: tierScheduler.enqueueRepoRefresh,
    isMonitoredRepo,
    events,
  });
  async function start(): Promise<MonitorDaemonState> {
    await control.start();
    if (!control.isStarted()) return getState();
    if (options.telemetryFile) watcher = watchTelemetryFile(options.telemetryFile, control.wake);
    events.on("wake", control.wake);
    await eventBridge.start();
    return getState();
  }
  const updateSettings = (change: CollectionSettingsUpdate): MonitorDaemonState => {
    control.update(change);
    revision += 1;
    return getState();
  };
  const stop = (): void => {
    eventBridge.stop();
    control.stop();
    watcher?.close();
    watcher = null;
    client.persistEtagCache?.({ force: true });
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
    triggerRepoRefresh,
    pushEvent: eventBridge.pushEvent,
    updateSettings,
    recordError,
    start,
    stop,
    getState,
    fetchRunJobs,
    fetchRunArtifacts,
    getMemoryStats,
  });
}

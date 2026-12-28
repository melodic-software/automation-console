import { compactObject } from "../../shared/guards.ts";
import type {
  CollectionStatus,
  CollectorErrorEntry,
  CollectorMetadata,
  MonitoredRepoConfig,
  RepoCapabilities,
  RepoConventionSummary,
  RepoLiveMetadata,
  RepoSnapshotInput,
  WorktreeAuditReport,
} from "../../shared/types.ts";
import type { DiscoverySource } from "./account-discovery.ts";
import { type buildCycleReports, buildInitialReports } from "./cycle-reports.ts";
import type { DaemonObservabilityCollector } from "./daemon-observability.ts";
import type { GitHubEtagClient } from "./github-etag-client.ts";
import type { MonitorDaemonOptions, MonitorDaemonState } from "./monitor-config.ts";
import { buildCollectorMetadata, type InitializedDaemonDeps } from "./monitor-daemon-helpers.ts";
import { type RefreshTargetsState, refreshMonitoredTargets } from "./org-discovery.ts";
import { collectRepoSnapshotsBatch, pruneRemovedRepos } from "./repo-snapshot-batch.ts";
import type { TelemetryCollector } from "./telemetry-collector.ts";

export type PublishedCycleReports = Omit<ReturnType<typeof buildCycleReports>, "mainRed"> & {
  readonly mainRed: Pick<
    ReturnType<typeof buildCycleReports>["mainRed"],
    "mainRedDurationMs" | "mainRedByRepo"
  >;
};

export function buildInitialPublishedReports(
  observedAt: string,
  perfBudgetMs?: number,
): PublishedCycleReports {
  return {
    ...buildInitialReports(observedAt, perfBudgetMs),
    mainRed: { mainRedDurationMs: null, mainRedByRepo: Object.freeze([]) },
    recentRuns: Object.freeze([]),
    history: Object.freeze([]),
  };
}

export function buildMonitorDaemonState(params: {
  readonly discoveryMode: CollectorMetadata["discoveryMode"];
  readonly primaryOrg?: string | undefined;
  readonly webBaseUrl: string;
  readonly eventSource: NonNullable<CollectorMetadata["eventSource"]>;
  readonly collection: CollectionStatus;
  readonly tokenSource: string;
  readonly cycleCount: number;
  readonly revision: number;
  readonly errors: readonly CollectorErrorEntry[];
  readonly timing: Partial<CollectorMetadata>;
  readonly snapshots: readonly RepoSnapshotInput[];
  readonly repoConventions: readonly RepoConventionSummary[];
  readonly worktrees: WorktreeAuditReport | null;
  readonly reports: PublishedCycleReports;
  readonly client: GitHubEtagClient;
  readonly obsCollector: DaemonObservabilityCollector;
}): MonitorDaemonState {
  const collector = buildCollectorMetadata({
    discoveryMode: params.discoveryMode,
    primaryOrg: params.primaryOrg,
    webBaseUrl: params.webBaseUrl,
    collection: params.collection,
    eventSource: params.eventSource,
    tokenSource: params.tokenSource,
    cycleCount: params.cycleCount,
    errors: params.errors,
    timing: params.timing,
  });
  return Object.freeze({
    snapshots: params.snapshots,
    status: params.reports.status,
    bottlenecks: params.reports.bottlenecks,
    traces: params.reports.traces,
    worktrees: params.worktrees,
    budget: params.client.getBudgetState(),
    repoConventions: params.repoConventions,
    history: params.reports.history,
    collector,
    mainRedDurationMs: params.reports.mainRed.mainRedDurationMs,
    mainRedByRepo: params.reports.mainRed.mainRedByRepo,
    recentRuns: params.reports.recentRuns,
    ...params.obsCollector.getState(),
    revision: params.revision,
    tokenSource: params.tokenSource,
    errors: params.errors,
    lastError: params.errors[0]?.message ?? null,
  });
}

const DEFAULT_SLOW_ANALYTICS_INTERVAL_MS = 30 * 60 * 1000;

export interface CollectionTierSchedulerOptions {
  readonly slowAnalyticsIntervalMs?: number | undefined;
  readonly nowMs: () => number;
}

export interface CollectionTierScheduler {
  readonly isSlowAnalyticsDue: () => boolean;
  readonly markSlowAnalyticsRun: () => void;
  readonly enqueueRepoRefresh: (repository: string) => void;
  readonly requestFullRefresh: () => void;
  readonly consumePendingRepoRefreshes: () => readonly string[];
}

function normalizeRepoKey(repository: string): string {
  return repository.trim().toLowerCase();
}

export function createCollectionTierScheduler(
  options: CollectionTierSchedulerOptions,
): CollectionTierScheduler {
  const intervalMs =
    typeof options.slowAnalyticsIntervalMs === "number" &&
    Number.isFinite(options.slowAnalyticsIntervalMs) &&
    options.slowAnalyticsIntervalMs >= 0
      ? Math.trunc(options.slowAnalyticsIntervalMs)
      : DEFAULT_SLOW_ANALYTICS_INTERVAL_MS;
  const pendingRepos = new Set<string>();
  let fullRefreshRequested = false;
  let lastSlowRunAtMs: number | null = null;

  return Object.freeze({
    isSlowAnalyticsDue(): boolean {
      if (lastSlowRunAtMs === null || intervalMs === 0) return true;
      return options.nowMs() - lastSlowRunAtMs >= intervalMs;
    },
    markSlowAnalyticsRun(): void {
      lastSlowRunAtMs = options.nowMs();
    },
    enqueueRepoRefresh(repository: string): void {
      if (fullRefreshRequested) return;
      const normalized = normalizeRepoKey(repository);
      if (normalized) pendingRepos.add(normalized);
    },
    requestFullRefresh(): void {
      fullRefreshRequested = true;
      pendingRepos.clear();
    },
    consumePendingRepoRefreshes(): readonly string[] {
      if (fullRefreshRequested) {
        fullRefreshRequested = false;
        pendingRepos.clear();
        return Object.freeze([]);
      }
      if (pendingRepos.size === 0) return Object.freeze([]);
      const batch = Object.freeze([...pendingRepos]);
      pendingRepos.clear();
      return batch;
    },
  });
}

function selectSnapshotRefreshPlan(
  allTargets: readonly MonitoredRepoConfig[],
  pendingRepos: readonly string[],
  snapshotByRepo: ReadonlyMap<string, RepoSnapshotInput>,
): {
  readonly fetchTargets: readonly MonitoredRepoConfig[];
  readonly isTargeted: boolean;
} {
  if (pendingRepos.length === 0 || snapshotByRepo.size === 0) {
    return { fetchTargets: allTargets, isTargeted: false };
  }
  const pendingSet = new Set(pendingRepos.map(normalizeRepoKey));
  const matched = allTargets.filter((target) =>
    pendingSet.has(normalizeRepoKey(`${target.owner}/${target.repo}`)),
  );
  if (matched.length === 0) {
    return { fetchTargets: allTargets, isTargeted: false };
  }
  return { fetchTargets: Object.freeze(matched), isTargeted: true };
}

function mergeTargetedSnapshots(
  allTargets: readonly MonitoredRepoConfig[],
  refreshedSnapshots: readonly RepoSnapshotInput[],
  snapshotByRepo: ReadonlyMap<string, RepoSnapshotInput>,
): RepoSnapshotInput[] {
  const refreshedByKey = new Map(
    refreshedSnapshots.map((snap) => [`${snap.owner}/${snap.repo}`, snap]),
  );
  const merged: RepoSnapshotInput[] = [];
  for (const target of allTargets) {
    const key = `${target.owner}/${target.repo}`;
    const snap = refreshedByKey.get(key) ?? snapshotByRepo.get(key);
    if (snap) merged.push(snap);
  }
  return merged;
}

function pruneRemovedTargetsState(
  targets: readonly MonitoredRepoConfig[],
  conventionByRepo: Map<string, unknown>,
  telemetryCollector: TelemetryCollector,
): void {
  pruneRemovedRepos(targets, conventionByRepo);
  if (targets.length === 0) return;
  const activeKeys = new Set(targets.map((target) => `${target.owner}/${target.repo}`));
  telemetryCollector.pruneRepos(activeKeys);
}

export async function collectTieredSnapshots(params: {
  readonly targets: readonly MonitoredRepoConfig[];
  readonly fetchTargets: readonly MonitoredRepoConfig[];
  readonly isTargeted: boolean;
  readonly deps: InitializedDaemonDeps;
  readonly options: MonitorDaemonOptions;
  readonly observedAt: string;
  readonly concurrency: number;
  readonly conventionByRepo: ReadonlyMap<string, RepoConventionSummary>;
  readonly snapshotByRepo: Map<string, RepoSnapshotInput>;
  readonly capabilitiesByRepo: ReadonlyMap<string, RepoCapabilities>;
  readonly cycleErrors: CollectorErrorEntry[];
}): Promise<RepoSnapshotInput[]> {
  const batchSnapshots = await collectRepoSnapshotsBatch({
    targets: params.isTargeted ? params.fetchTargets : params.targets,
    activeTargets: params.targets,
    client: params.deps.client,
    observedAt: params.observedAt,
    concurrency: params.concurrency,
    conventionByRepo: params.conventionByRepo,
    snapshotByRepo: params.snapshotByRepo,
    ...(params.deps.registryMap ? { registryMap: params.deps.registryMap } : {}),
    capabilitiesByRepo: params.capabilitiesByRepo,
    token: params.deps.resolved.token,
    ...(params.options.fetchRepo ? { fetchRepo: params.options.fetchRepo } : {}),
    cycleErrors: params.cycleErrors,
  });
  return params.isTargeted
    ? mergeTargetedSnapshots(params.targets, batchSnapshots, params.snapshotByRepo)
    : batchSnapshots;
}

export async function resolveDaemonCyclePlan(params: {
  readonly nextCycle: number;
  readonly cycleErrors: CollectorErrorEntry[];
  readonly lastTargets: readonly MonitoredRepoConfig[];
  readonly tierScheduler: CollectionTierScheduler;
  readonly snapshotByRepo: ReadonlyMap<string, RepoSnapshotInput>;
  readonly conventionByRepo: Map<string, unknown>;
  readonly telemetryCollector: TelemetryCollector;
  readonly discoverTargets: (
    nextCycle: number,
    cycleErrors: CollectorErrorEntry[],
  ) => Promise<readonly MonitoredRepoConfig[]>;
  readonly mark: (label: string) => void;
}) {
  const pendingRepos = params.tierScheduler.consumePendingRepoRefreshes();
  const plan = selectSnapshotRefreshPlan(params.lastTargets, pendingRepos, params.snapshotByRepo);
  if (plan.isTargeted) {
    params.mark("Discovery");
    return { targets: params.lastTargets, plan };
  }
  const targets = await params.discoverTargets(params.nextCycle, params.cycleErrors);
  params.mark("Discovery");
  pruneRemovedTargetsState(targets, params.conventionByRepo, params.telemetryCollector);
  return { targets, plan };
}

export function createDaemonRuntimeStores() {
  return {
    snapshotByRepo: new Map<string, RepoSnapshotInput>(),
    conventionByRepo: new Map<string, RepoConventionSummary>(),
    metadataByRepo: new Map<string, RepoLiveMetadata>(),
    capabilitiesByRepo: new Map<string, RepoCapabilities>(),
    discoveryState: {
      discoveredRepos: Object.freeze([]),
      lastDiscoverySucceeded: false,
    } as RefreshTargetsState,
  };
}

export function buildDaemonCycleConventions(
  targets: readonly { readonly owner: string; readonly repo: string }[],
  conventionByRepo: ReadonlyMap<string, RepoConventionSummary>,
): readonly RepoConventionSummary[] {
  return Object.freeze(
    targets
      .map((target) => conventionByRepo.get(`${target.owner}/${target.repo}`))
      .filter((conv): conv is RepoConventionSummary => conv !== undefined),
  );
}

export function createDaemonTargetDiscoverer(params: {
  readonly options: MonitorDaemonOptions;
  readonly deps: InitializedDaemonDeps;
  readonly primaryOrg?: string | undefined;
  readonly discoverySources: readonly DiscoverySource[];
  readonly discoveryIntervalCycles: number;
  readonly discoveryState: RefreshTargetsState;
  readonly conventionByRepo: Map<string, RepoConventionSummary>;
  readonly metadataByRepo: Map<string, RepoLiveMetadata>;
  readonly capabilitiesByRepo: Map<string, RepoCapabilities>;
}) {
  const { options, deps } = params;
  return (nextCycle: number, cycleErrors: CollectorErrorEntry[]) =>
    refreshMonitoredTargets({
      client: deps.client,
      configProvider: deps.configProvider,
      ...compactObject({
        registryMap: deps.registryMap,
        org: params.primaryOrg,
        sources: params.discoverySources.length > 0 ? params.discoverySources : undefined,
        host: options.githubHost ? deps.transport.config.host : undefined,
        discoveryConcurrency: options.discoveryConcurrency,
      }),
      ...(deps.metadataProvider
        ? { metadataProvider: deps.metadataProvider, metadataByRepo: params.metadataByRepo }
        : {}),
      ...(deps.capabilityProvider
        ? {
            capabilityProvider: deps.capabilityProvider,
            capabilitiesByRepo: params.capabilitiesByRepo,
          }
        : {}),
      explicitRepos: options.repos,
      conventionByRepo: params.conventionByRepo,
      state: params.discoveryState,
      cycleCount: nextCycle,
      discoveryIntervalCycles: params.discoveryIntervalCycles,
      shouldLoadExplicitConfig:
        options.configProvider !== undefined || options.fetchRepo === undefined,
      token: deps.resolved.token,
      cycleErrors,
    });
}

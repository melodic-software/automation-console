import { compactObject } from "../../shared/guards.ts";
import { DEFAULT_ORG_REGISTRY } from "../../shared/registry-defaults.ts";
import type {
  MonitoredRepoConfig,
  OrgRegistrySnapshot,
  RepoCapabilities,
  RepoConventionSummary,
  RepoLiveMetadata,
  RepoSnapshotInput,
} from "../../shared/types.ts";
import {
  type CachedArtifactEntry,
  createArtifactEvictionFloorStore,
  hydrateArtifactCacheFromDisk,
  resolveSiblingStatePath,
  saveArtifactDiskCache,
} from "./artifact-disk-cache.ts";
import { normalizeArtifactRecord } from "./artifact-normalizer.ts";
import { collectRepoArtifactsBatch, resolveCollectorSettings } from "./artifact-pagination.ts";
import { collectCoveredCiHoldKeys, enrichArtifactRecordsWithRunTiming } from "./artifact-timing.ts";
import { enrichResourceSpansRepo } from "./artifact-zip-telemetry.ts";
import { runWithConcurrency } from "./concurrency.ts";
import { createConcurrencyWindowTracker } from "./concurrency-window.ts";
import {
  collectPaginatedClosedPrs,
  enrichPrEventsWithDevExSignals,
} from "./devex-event-mappers.ts";
import type { GitHubEtagClient } from "./github-etag-client.ts";
import {
  collectDurableAndLocalProblemEvents,
  createDurableProblemLedger,
  resolveDefaultLocalSidecarProblemsPath,
  resolveDefaultProblemLedgerPath,
} from "./harness-problem-store.ts";
import { createJobTimingFetcher } from "./job-timing-fetcher.ts";
import { estimateJsonBytes } from "./lru-cache.ts";
import type { OwnerRegistryProviderMap } from "./org-registry-provider.ts";
import { dedupeAndMergeOutcomeRecords } from "./outcome-dedupe.ts";
import { buildSnapshotPrCiHoldEvents } from "./pr-event-mappers.ts";
import { enrichPrLifecycles, type RepositoryHealthContext } from "./pr-lifecycle-evidence.ts";
import { createRepoPartitionedCache } from "./repo-partitioned-cache.ts";
import { createRunBillingFetcher } from "./run-billing-fetcher.ts";
import {
  backfillCachedArtifactEntries,
  collectFailedSpanRunIds,
  createRepoTelemetryCarryForward,
  indexCachedArtifactsByRepo,
  rotateTargets,
} from "./telemetry-carry-forward.ts";
import { filterRecordsSince, parseSinceCutoff } from "./telemetry-since.ts";
import { collectRepoWorkflowRunsWithTiming } from "./telemetry-workflow-runs.ts";

export interface TelemetryCollectorOptions {
  readonly client: GitHubEtagClient;
  readonly maxArtifactCacheSize?: number;
  readonly maxArtifactCacheEntriesPerRepo?: number;
  readonly maxArtifactCacheBytes?: number;
  readonly repoConcurrency?: number;
  readonly artifactConcurrency?: number;
  readonly maxColdArtifactsPerRepo?: number;
  readonly maxColdArtifactsPerCycle?: number;
  readonly maxArtifactPages?: number;
  readonly collectRunnerBilling?: boolean;
  readonly maxColdBillingFetchesPerCycle?: number;
  readonly cacheFilePath?: string | null;
  readonly problemLedgerPath?: string | null;
  readonly localProblemsPath?: string | null;
  readonly artifactCacheTtlMs?: number;
  readonly nowMs?: () => number;
  readonly since?: string;
  readonly onLimit?: (repository: string, message: string) => void;
  readonly onWarning?: (repository: string, message: string) => void;
}

interface CollectCycleInput {
  readonly targets: readonly MonitoredRepoConfig[];
  readonly snapshots: readonly RepoSnapshotInput[];
  readonly conventions?: ReadonlyMap<string, RepoConventionSummary>;
  readonly registry?: OrgRegistrySnapshot;
  readonly registryMap?: OwnerRegistryProviderMap;
  readonly repoMetadata?: ReadonlyMap<string, RepoLiveMetadata>;
  readonly capabilitiesByRepo?: ReadonlyMap<string, RepoCapabilities>;
  readonly mainHealthByRepo?: ReadonlyMap<string, RepositoryHealthContext>;
  readonly fileEvents?: readonly Record<string, unknown>[];
  readonly observedAt: string;
  readonly since?: string;
  readonly skipGitHubFetch?: boolean;
}

export interface TelemetryCollector {
  readonly collectCycle: (input: CollectCycleInput) => Promise<readonly Record<string, unknown>[]>;
  readonly pruneRepos: (activeRepoKeys: ReadonlySet<string>) => number;
  readonly getArtifactCacheSize: () => number;
  readonly getArtifactCacheBytes: () => number;
}

export function createTelemetryCollector(options: TelemetryCollectorOptions): TelemetryCollector {
  const { client, onWarning, onLimit } = options;
  const cfg = resolveCollectorSettings(options);
  const problemLedgerPath =
    options.problemLedgerPath === undefined
      ? resolveDefaultProblemLedgerPath(cfg.cacheFilePath)
      : options.problemLedgerPath;
  const localProblemsPath =
    options.localProblemsPath === undefined
      ? cfg.cacheFilePath === null
        ? null
        : resolveDefaultLocalSidecarProblemsPath()
      : options.localProblemsPath;
  const problemLedger = createDurableProblemLedger({
    ledgerPath: problemLedgerPath,
    onWarning,
  });
  const evictionFloors = createArtifactEvictionFloorStore(cfg.cacheFilePath, cfg.nowMs, onWarning);
  const artifactCache = createRepoPartitionedCache<number, CachedArtifactEntry>({
    maxEntries: cfg.maxCacheSize,
    maxEntriesPerRepo: cfg.maxEntriesPerRepo,
    maxBytes: cfg.maxCacheBytes,
    onEvict: (id, entry) => evictionFloors.recordEviction(entry.repository, id),
  });
  const concurrencyWindow = createConcurrencyWindowTracker();
  const carryForward = createRepoTelemetryCarryForward();
  const jobTimingFetcher = createJobTimingFetcher(client, compactObject({ onLimit }));
  const runBillingFetcher = options.collectRunnerBilling
    ? createRunBillingFetcher(client, {
        ...compactObject({
          maxColdFetchesPerCycle: options.maxColdBillingFetchesPerCycle,
          onWarning,
        }),
        cacheFilePath: resolveSiblingStatePath(
          cfg.cacheFilePath,
          undefined,
          "runner-billing-cache.json",
        ),
      })
    : undefined;
  let cacheDirty = false;
  let targetRotationOffset = 0;
  let lastGitHubRecords: readonly Record<string, unknown>[] = [];

  hydrateArtifactCacheFromDisk(artifactCache, estimateJsonBytes, {
    filePath: cfg.cacheFilePath,
    maxEntries: cfg.maxCacheSize,
    ttlMs: cfg.cacheTtlMs,
    nowMs: cfg.nowMs,
    ...compactObject({ onWarning }),
  });

  function purgeExpiredArtifacts(): void {
    const now = cfg.nowMs();
    for (const [id, entry] of [...artifactCache.entries()]) {
      if (now - entry.cachedAtMs > cfg.cacheTtlMs) {
        artifactCache.delete(id);
        cacheDirty = true;
      }
    }
  }
  function getCachedArtifact(id: number): CachedArtifactEntry | undefined {
    const hit = artifactCache.get(id);
    if (!hit) return undefined;
    if (cfg.nowMs() - hit.cachedAtMs > cfg.cacheTtlMs) {
      artifactCache.delete(id);
      cacheDirty = true;
      return undefined;
    }
    return hit;
  }
  function setCachedArtifact(id: number, entry: CachedArtifactEntry): void {
    const stored = artifactCache.set(id, entry, estimateJsonBytes(entry));
    if (stored && entry.records.length > 0) cacheDirty = true;
  }

  async function collectSingleRepo(
    target: MonitoredRepoConfig,
    ctx: {
      readonly input: CollectCycleInput;
      readonly snapshotByRepo: ReadonlyMap<string, RepoSnapshotInput>;
      readonly cachedByRepo: ReadonlyMap<string, CachedArtifactEntry[]>;
      readonly cutoff: ReturnType<typeof parseSinceCutoff>;
      readonly coldBudget: { remaining: number };
      readonly billingColdBudget?: { remaining: number } | undefined;
      readonly registry: OrgRegistrySnapshot;
    },
  ): Promise<Record<string, unknown>[]> {
    const repoKey = `${target.owner}/${target.repo}`;
    const snapshot = ctx.snapshotByRepo.get(repoKey);
    const convention = ctx.input.conventions?.get(repoKey) ?? snapshot?.convention;
    const repoMetadata = ctx.input.repoMetadata?.get(repoKey);
    const capabilities = ctx.input.capabilitiesByRepo?.get(repoKey);
    const cutoffMs = ctx.cutoff?.ms ?? null;

    let closedPrsFailed = false;
    const [artifactData, rawPrEvents] = await Promise.all([
      collectRepoArtifactsBatch({
        client,
        owner: target.owner,
        repo: target.repo,
        repoKey,
        cutoffMs,
        maxColdArtifactsPerRepo: cfg.maxColdArtifactsPerRepo,
        maxArtifactPages: cfg.maxArtifactPages,
        maxEligibleArtifacts: cfg.maxEntriesPerRepo,
        coldBudget: ctx.coldBudget,
        evictedFloorId: evictionFloors.get(repoKey),
        artifactConcurrency: cfg.artifactConcurrency,
        getCachedArtifact,
        setCachedArtifact,
        allCachedEntries: () => ctx.cachedByRepo.get(repoKey) ?? [],
        diskCacheEnabled: cfg.cacheFilePath !== null,
        cacheTtlMs: cfg.cacheTtlMs,
        nowMs: cfg.nowMs,
        ...compactObject({ onWarning, onLimit }),
      }),
      collectPaginatedClosedPrs({
        client,
        owner: target.owner,
        repo: target.repo,
        repoKey,
        cutoffMs,
        prOptions: {
          investigationBranchPrefix: convention?.investigationBranchPrefix,
          trustedBotLogins: ctx.registry.trustedBotLogins,
        },
        onWarning: (r, msg) => {
          closedPrsFailed = true;
          onWarning?.(r, msg);
        },
        ...compactObject({ onLimit }),
      }),
    ]);
    const prEvents = carryForward.resolveClosedPrs(repoKey, rawPrEvents, closedPrsFailed);

    const freshRuns = await collectRepoWorkflowRunsWithTiming({
      client,
      owner: target.owner,
      repo: target.repo,
      repoKey,
      registry: ctx.registry,
      artifactSpanRunIds: artifactData.spanRunIds,
      artifactLaneOutcomeRunIds: artifactData.laneOutcomeRunIds,
      artifactFailedSpanRunIds: collectFailedSpanRunIds(artifactData.records),
      observedAt: ctx.input.observedAt,
      jobTimingFetcher,
      ...compactObject({
        onWarning,
        defaultBranch: target.defaultBranch || undefined,
        snapshot,
        convention,
        repoMetadata,
        capabilities,
        visibility: target.visibility,
        runBillingFetcher,
        billingColdBudget: ctx.billingColdBudget,
        since: ctx.cutoff?.iso,
        onLimit,
      }),
    });
    const resolvedRuns = carryForward.resolveRuns(
      repoKey,
      {
        runEvents: freshRuns.events,
        runTimingById: freshRuns.runTimingById,
        rawRuns: freshRuns.rawRuns,
        releaseWindowStartMs: freshRuns.releaseWindowStartMs,
      },
      freshRuns.generalFailed,
    );
    const mainEvents = carryForward.resolveMainEvents(
      repoKey,
      freshRuns.mainEvents,
      freshRuns.mainFailed,
      freshRuns.generalFailed,
    );
    const { runEvents, runTimingById, rawRuns, releaseWindowStartMs } = resolvedRuns;
    backfillCachedArtifactEntries(
      ctx.cachedByRepo.get(repoKey) ?? [],
      runTimingById,
      setCachedArtifact,
    );
    const attributed = artifactData.records.map((rec) => enrichResourceSpansRepo(rec, repoKey));
    const enriched = enrichArtifactRecordsWithRunTiming(attributed, runTimingById);
    const devexPrEvents = enrichPrEventsWithDevExSignals({
      prEvents,
      rawRuns,
      artifactRecords: enriched,
      snapshot,
      repoKey,
      defaultBranch: target.defaultBranch,
      releaseWindowStartMs,
      observedAt: ctx.input.observedAt,
    });
    const landings = enrichPrLifecycles({
      repoKey,
      rawRuns,
      mainEvents,
      prEvents: devexPrEvents,
      artifactRecords: enriched,
      primaryWorkflowFile: freshRuns.primaryWorkflowFile,
      context: ctx.input.mainHealthByRepo?.get(repoKey),
      defaultBranch: target.defaultBranch,
      observedAt: ctx.input.observedAt,
    });
    return [...enriched, ...runEvents, ...mainEvents, ...landings];
  }

  async function collectCycle(
    input: CollectCycleInput,
  ): Promise<readonly Record<string, unknown>[]> {
    const cutoff = input.since === undefined ? cfg.defaultCutoff : parseSinceCutoff(input.since);
    const combined: Record<string, unknown>[] = filterRecordsSince(
      input.fileEvents ?? [],
      cutoff?.ms ?? null,
    ).map(normalizeArtifactRecord);

    if (input.skipGitHubFetch) {
      combined.push(...filterRecordsSince(lastGitHubRecords, cutoff?.ms ?? null));
    } else {
      purgeExpiredArtifacts();
      const cachedByRepo = indexCachedArtifactsByRepo(artifactCache.entries());
      const snapshotByRepo = new Map(input.snapshots.map((s) => [`${s.owner}/${s.repo}`, s]));
      const coldBudget = { remaining: cfg.maxColdArtifactsPerCycle };
      const billingColdBudget = runBillingFetcher?.createCycleBudget();
      const activeTargets = input.targets.filter((target) => !target.archived);
      const orderedTargets = rotateTargets(activeTargets, targetRotationOffset);
      targetRotationOffset += 1;
      const defaultRegistry = input.registry ?? DEFAULT_ORG_REGISTRY;
      const perRepoRecords = await runWithConcurrency(
        orderedTargets,
        cfg.repoConcurrency,
        (target) =>
          collectSingleRepo(target, {
            input,
            snapshotByRepo,
            cachedByRepo,
            cutoff,
            coldBudget,
            billingColdBudget,
            registry: input.registryMap?.getForOwner(target.owner) ?? defaultRegistry,
          }),
      );
      lastGitHubRecords = perRepoRecords.flat();
      combined.push(...lastGitHubRecords);
      if (cfg.cacheFilePath !== null && cacheDirty) {
        cacheDirty = !saveArtifactDiskCache({
          filePath: cfg.cacheFilePath,
          entries: [...artifactCache.entries()].map(([, entry]) => entry),
          maxEntries: cfg.maxCacheSize,
          ttlMs: cfg.cacheTtlMs,
          nowMs: cfg.nowMs,
          ...compactObject({ onWarning }),
        });
      }
      evictionFloors.flush();
      runBillingFetcher?.flush();
    }
    if (input.snapshots.length > 0) {
      const coveredCiHoldKeys = collectCoveredCiHoldKeys(combined);
      combined.push(
        ...buildSnapshotPrCiHoldEvents(input.snapshots, input.observedAt, coveredCiHoldKeys),
        ...concurrencyWindow.record(input.snapshots, input.observedAt),
      );
    }
    combined.push(
      ...collectDurableAndLocalProblemEvents({
        combined,
        ledger: problemLedger,
        localProblemsPath,
        cutoffMs: cutoff?.ms ?? null,
        onWarning,
      }),
    );
    return Object.freeze(dedupeAndMergeOutcomeRecords(combined));
  }

  function pruneRepos(activeRepoKeys: ReadonlySet<string>): number {
    let removed = 0;
    const cachedRepos = new Set([...artifactCache.entries()].map(([, entry]) => entry.repository));
    for (const repo of cachedRepos) {
      if (!activeRepoKeys.has(repo)) removed += artifactCache.deleteRepository(repo);
    }
    if (removed > 0) cacheDirty = true;
    evictionFloors.prune(activeRepoKeys);
    return removed;
  }

  return Object.freeze({
    collectCycle,
    pruneRepos,
    getArtifactCacheSize: () => artifactCache.size(),
    getArtifactCacheBytes: () => artifactCache.bytes(),
  });
}

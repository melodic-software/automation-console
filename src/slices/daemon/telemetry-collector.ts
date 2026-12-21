/** Live GitHub Actions, OTel artifact, PR lead-time, CI-hold, and WIP collector. */

import { compactObject } from "../../shared/guards.ts";
import { extractOtlpSpanOutcomes } from "../../shared/otlp-span-outcomes.ts";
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
  ARTIFACT_CACHE_TTL_MS,
  type CachedArtifactEntry,
  loadArtifactDiskCache,
  MAX_ARTIFACT_CACHE_ENTRIES_PER_REPO,
  MAX_ARTIFACT_CACHE_SIZE,
  resolveSiblingStatePath,
  saveArtifactDiskCache,
} from "./artifact-disk-cache.ts";
import { normalizeArtifactRecord } from "./artifact-normalizer.ts";
import {
  collectRepoArtifactsBatch,
  DEFAULT_MAX_ARTIFACT_PAGES,
  DEFAULT_MAX_COLD_ARTIFACTS_PER_CYCLE,
  DEFAULT_MAX_COLD_ARTIFACTS_PER_REPO,
} from "./artifact-pagination.ts";
import { collectCoveredCiHoldKeys, enrichArtifactRecordsWithRunTiming } from "./artifact-timing.ts";
import { runWithConcurrency } from "./concurrency.ts";
import { createConcurrencyWindowTracker } from "./concurrency-window.ts";
import type { GitHubEtagClient } from "./github-etag-client.ts";
import { slimClosedPulls } from "./github-payload-slim.ts";
import { createJobTimingFetcher } from "./job-timing-fetcher.ts";
import { estimateJsonBytes } from "./lru-cache.ts";
import type { OwnerRegistryProviderMap } from "./org-registry-provider.ts";
import { dedupeAndMergeOutcomeRecords } from "./outcome-dedupe.ts";
import { createRepoPartitionedCache } from "./repo-partitioned-cache.ts";
import { createRunBillingFetcher } from "./run-billing-fetcher.ts";
import {
  buildSnapshotPrCiHoldEvents,
  mapClosedPrsToEvents,
  mapWorkflowRunsToEvents,
} from "./telemetry-mappers.ts";
import { filterMergedPrsSince, filterRecordsSince, parseSinceCutoff } from "./telemetry-since.ts";
import { collectRepoWorkflowRunsWithTiming } from "./telemetry-workflow-runs.ts";

const DEFAULT_REPO_CONCURRENCY = 4;
const DEFAULT_ARTIFACT_CONCURRENCY = 4;
const DEFAULT_MAX_ARTIFACT_CACHE_BYTES = 16 * 1024 * 1024;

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
  readonly fileEvents?: readonly Record<string, unknown>[];
  readonly observedAt: string;
  readonly since?: string;
}

export interface TelemetryCollector {
  readonly collectCycle: (input: CollectCycleInput) => Promise<readonly Record<string, unknown>[]>;
  readonly getArtifactCacheSize: () => number;
  readonly getArtifactCacheBytes: () => number;
}

export { buildSnapshotPrCiHoldEvents, mapClosedPrsToEvents, mapWorkflowRunsToEvents };

function resolveCollectorSettings(options: TelemetryCollectorOptions) {
  const maxCacheSize = Math.max(1, options.maxArtifactCacheSize ?? MAX_ARTIFACT_CACHE_SIZE);
  const rawMaxBytes = options.maxArtifactCacheBytes;
  const maxCacheBytes =
    typeof rawMaxBytes === "number" && Number.isFinite(rawMaxBytes)
      ? Math.max(1024, Math.trunc(rawMaxBytes))
      : DEFAULT_MAX_ARTIFACT_CACHE_BYTES;
  const maxColdArtifactsPerRepo = Math.max(
    1,
    options.maxColdArtifactsPerRepo ?? DEFAULT_MAX_COLD_ARTIFACTS_PER_REPO,
  );
  const cacheFilePath =
    typeof options.cacheFilePath === "string" && options.cacheFilePath.trim() !== ""
      ? options.cacheFilePath.trim()
      : null;
  return {
    nowMs: options.nowMs ?? Date.now,
    defaultCutoff: parseSinceCutoff(options.since),
    maxCacheSize,
    maxCacheBytes,
    cacheTtlMs: Math.max(1, options.artifactCacheTtlMs ?? ARTIFACT_CACHE_TTL_MS),
    cacheFilePath,
    repoConcurrency: Math.max(1, options.repoConcurrency ?? DEFAULT_REPO_CONCURRENCY),
    artifactConcurrency: Math.max(1, options.artifactConcurrency ?? DEFAULT_ARTIFACT_CONCURRENCY),
    maxColdArtifactsPerRepo,
    maxColdArtifactsPerCycle: Math.max(
      1,
      options.maxColdArtifactsPerCycle ??
        Math.max(DEFAULT_MAX_COLD_ARTIFACTS_PER_CYCLE, maxColdArtifactsPerRepo),
    ),
    maxArtifactPages: Math.max(1, options.maxArtifactPages ?? DEFAULT_MAX_ARTIFACT_PAGES),
    maxEntriesPerRepo: Math.max(
      maxColdArtifactsPerRepo,
      options.maxArtifactCacheEntriesPerRepo ?? MAX_ARTIFACT_CACHE_ENTRIES_PER_REPO,
    ),
  };
}

function collectFailedSpanRunIds(records: readonly Record<string, unknown>[]): Set<string> {
  const failed = new Set<string>();
  const addRecord = (rec: Record<string, unknown>) => {
    const outcome = typeof rec.outcome === "string" ? rec.outcome.toLowerCase() : "";
    if (outcome !== "failure" && outcome !== "timeout" && outcome !== "error") return;
    const runId = rec.runId === undefined || rec.runId === null ? "" : String(rec.runId).trim();
    if (!runId) return;
    const attempt =
      typeof rec.runAttempt === "number" && rec.runAttempt >= 1 ? Math.floor(rec.runAttempt) : 1;
    failed.add(`${runId}:${attempt}`);
  };
  for (const rec of records) {
    if (Array.isArray(rec.resourceSpans)) {
      for (const candidate of extractOtlpSpanOutcomes(rec)) {
        if (!candidate.isSyntheticFallback) addRecord(candidate.record);
      }
    } else if (rec.kind === "lane-outcome") {
      addRecord(rec);
    }
  }
  return failed;
}

function indexCachedArtifactsByRepo(
  entries: Iterable<readonly [number, CachedArtifactEntry]>,
): Map<string, CachedArtifactEntry[]> {
  const map = new Map<string, CachedArtifactEntry[]>();
  for (const [, entry] of entries) {
    const bucket = map.get(entry.repository) ?? [];
    bucket.push(entry);
    map.set(entry.repository, bucket);
  }
  return map;
}

function rotateTargets(
  targets: readonly MonitoredRepoConfig[],
  offset: number,
): readonly MonitoredRepoConfig[] {
  if (targets.length <= 1) return targets;
  const idx = offset % targets.length;
  return [...targets.slice(idx), ...targets.slice(0, idx)];
}

/** Create a live GitHub telemetry collector with bounded caches and `since` filtering. */
export function createTelemetryCollector(options: TelemetryCollectorOptions): TelemetryCollector {
  const { client, onWarning, onLimit } = options;
  const cfg = resolveCollectorSettings(options);
  const artifactCache = createRepoPartitionedCache<number, CachedArtifactEntry>({
    maxEntries: cfg.maxCacheSize,
    maxEntriesPerRepo: cfg.maxEntriesPerRepo,
    maxBytes: cfg.maxCacheBytes,
  });
  const concurrencyWindow = createConcurrencyWindowTracker();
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

  if (cfg.cacheFilePath !== null) {
    const hydrated = loadArtifactDiskCache({
      filePath: cfg.cacheFilePath,
      maxEntries: cfg.maxCacheSize,
      ttlMs: cfg.cacheTtlMs,
      nowMs: cfg.nowMs,
      ...compactObject({ onWarning }),
    });
    for (const entry of hydrated) {
      artifactCache.set(entry.id, entry, estimateJsonBytes(entry));
    }
  }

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

  async function collectRepoClosedPrs(
    owner: string,
    repo: string,
    repoKey: string,
    cutoffMs: number | null,
    prOptions?: {
      readonly investigationBranchPrefix?: string | undefined;
      readonly trustedBotLogins?: ReadonlySet<string> | undefined;
    },
  ): Promise<Record<string, unknown>[]> {
    try {
      const url = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls?state=closed&sort=updated&direction=desc&per_page=30`;
      const res = await client.getJson<Record<string, unknown>[]>(url, {
        project: slimClosedPulls,
      });
      const rawPulls = Array.isArray(res.data) ? res.data : [];
      if (res.hasNextPage || (res.hasNextPage === undefined && rawPulls.length >= 30)) {
        onLimit?.(repoKey, `Closed PRs · ${rawPulls.length} latest updates`);
      }
      return mapClosedPrsToEvents(filterMergedPrsSince(rawPulls, cutoffMs), repoKey, prOptions);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (!msg.includes("HTTP 404")) onWarning?.(repoKey, `closed PRs fetch failed: ${msg}`);
      return [];
    }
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

    const [artifactData, prEvents] = await Promise.all([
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
        artifactConcurrency: cfg.artifactConcurrency,
        getCachedArtifact,
        setCachedArtifact,
        allCachedEntries: () => ctx.cachedByRepo.get(repoKey) ?? [],
        diskCacheEnabled: cfg.cacheFilePath !== null,
        cacheTtlMs: cfg.cacheTtlMs,
        nowMs: cfg.nowMs,
        ...compactObject({ onWarning, onLimit }),
      }),
      collectRepoClosedPrs(target.owner, target.repo, repoKey, cutoffMs, {
        investigationBranchPrefix: convention?.investigationBranchPrefix,
        trustedBotLogins: ctx.registry.trustedBotLogins,
      }),
    ]);

    const { events: runEvents, runTimingById } = await collectRepoWorkflowRunsWithTiming({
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
        defaultBranch: target.defaultBranch || undefined,
        snapshot,
        convention,
        repoMetadata,
        capabilities,
        runBillingFetcher,
        billingColdBudget: ctx.billingColdBudget,
        since: ctx.cutoff?.iso,
        onWarning,
        onLimit,
      }),
    });
    const enriched = enrichArtifactRecordsWithRunTiming(artifactData.records, runTimingById);
    return [...enriched, ...runEvents, ...prEvents];
  }

  async function collectCycle(
    input: CollectCycleInput,
  ): Promise<readonly Record<string, unknown>[]> {
    purgeExpiredArtifacts();
    const cachedByRepo =
      cfg.cacheFilePath === null ? new Map() : indexCachedArtifactsByRepo(artifactCache.entries());
    const cutoff = input.since === undefined ? cfg.defaultCutoff : parseSinceCutoff(input.since);
    const combined: Record<string, unknown>[] = filterRecordsSince(
      input.fileEvents ?? [],
      cutoff?.ms ?? null,
    ).map(normalizeArtifactRecord);
    const snapshotByRepo = new Map(input.snapshots.map((s) => [`${s.owner}/${s.repo}`, s]));
    const coldBudget = { remaining: cfg.maxColdArtifactsPerCycle };
    const billingColdBudget = runBillingFetcher?.createCycleBudget();
    const orderedTargets = rotateTargets(input.targets, targetRotationOffset);
    targetRotationOffset += 1;
    const defaultRegistry = input.registry ?? DEFAULT_ORG_REGISTRY;

    const perRepoRecords = await runWithConcurrency(orderedTargets, cfg.repoConcurrency, (target) =>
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
    for (const batch of perRepoRecords) combined.push(...batch);

    if (cfg.cacheFilePath !== null && cacheDirty) {
      cacheDirty = false;
      saveArtifactDiskCache({
        filePath: cfg.cacheFilePath,
        entries: [...artifactCache.entries()].map(([, entry]) => entry),
        maxEntries: cfg.maxCacheSize,
        ttlMs: cfg.cacheTtlMs,
        nowMs: cfg.nowMs,
        ...compactObject({ onWarning }),
      });
    }

    runBillingFetcher?.flush();
    if (input.snapshots.length > 0) {
      const coveredCiHoldKeys = collectCoveredCiHoldKeys(combined);
      combined.push(
        ...buildSnapshotPrCiHoldEvents(input.snapshots, input.observedAt, coveredCiHoldKeys),
        ...concurrencyWindow.record(input.snapshots, input.observedAt),
      );
    }
    return Object.freeze(dedupeAndMergeOutcomeRecords(combined));
  }

  return Object.freeze({
    collectCycle,
    getArtifactCacheSize: () => artifactCache.size(),
    getArtifactCacheBytes: () => artifactCache.bytes(),
  });
}

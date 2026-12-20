/**
 * Live GitHub Actions workflow runs, paginated OTel artifact ZIPs, bounded on-disk
 * artifact cache, merged PR lead times, open PR CI-hold churn, and WIP concurrency
 * collector for `slices/daemon`.
 */

import { extractOtlpSpanOutcomes } from "../../shared/otlp-span-outcomes.ts";
import { DEFAULT_ORG_REGISTRY } from "../../shared/registry-defaults.ts";
import { DEFAULT_MAX_CONCURRENT } from "../../shared/thresholds.ts";
import type {
  MonitoredRepoConfig,
  OrgRegistrySnapshot,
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
import type { GitHubEtagClient } from "./github-etag-client.ts";
import { slimClosedPulls } from "./github-payload-slim.ts";
import { createJobTimingFetcher } from "./job-timing-fetcher.ts";
import { estimateJsonBytes } from "./lru-cache.ts";
import { dedupeAndMergeOutcomeRecords } from "./outcome-dedupe.ts";
import { createRepoPartitionedCache } from "./repo-partitioned-cache.ts";
import {
  buildSnapshotPrCiHoldEvents,
  mapClosedPrsToEvents,
  mapWorkflowRunsToEvents,
} from "./telemetry-mappers.ts";
import { filterMergedPrsSince, filterRecordsSince, parseSinceCutoff } from "./telemetry-since.ts";
import { collectRepoWorkflowRunsWithTiming } from "./telemetry-workflow-runs.ts";

const MAX_CONCURRENCY_HISTORY = 24;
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
  readonly cacheFilePath?: string | null;
  readonly artifactCacheTtlMs?: number;
  readonly nowMs?: () => number;
  readonly since?: string;
  readonly onLimit?: (repository: string, message: string) => void;
  readonly onWarning?: (repository: string, message: string) => void;
}

export interface CollectCycleInput {
  readonly targets: readonly MonitoredRepoConfig[];
  readonly snapshots: readonly RepoSnapshotInput[];
  readonly conventions?: ReadonlyMap<string, RepoConventionSummary>;
  readonly registry?: OrgRegistrySnapshot;
  readonly repoMetadata?: ReadonlyMap<string, RepoLiveMetadata>;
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

function distinctOutcomes(records: Record<string, unknown>[]) {
  return dedupeAndMergeOutcomeRecords(records);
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

/**
 * Create a live GitHub telemetry collector with ETag caching, bounded concurrency,
 * paginated artifact discovery, optional on-disk JSONL persistence, `since` cutover
 * filtering, and dedicated Intake/Dossier workflow stage coverage.
 */
export function createTelemetryCollector(options: TelemetryCollectorOptions): TelemetryCollector {
  const { client, onWarning, onLimit } = options;
  const nowMs = options.nowMs ?? Date.now;
  const defaultCutoff = parseSinceCutoff(options.since);
  const maxCacheSize = Math.max(1, options.maxArtifactCacheSize ?? MAX_ARTIFACT_CACHE_SIZE);
  const rawMaxCacheBytes = options.maxArtifactCacheBytes;
  const maxCacheBytes =
    typeof rawMaxCacheBytes === "number" && Number.isFinite(rawMaxCacheBytes)
      ? Math.max(1024, Math.trunc(rawMaxCacheBytes))
      : DEFAULT_MAX_ARTIFACT_CACHE_BYTES;
  const cacheTtlMs = Math.max(1, options.artifactCacheTtlMs ?? ARTIFACT_CACHE_TTL_MS);
  const cacheFilePath =
    typeof options.cacheFilePath === "string" && options.cacheFilePath.trim() !== ""
      ? options.cacheFilePath.trim()
      : null;
  const repoConcurrency = Math.max(1, options.repoConcurrency ?? DEFAULT_REPO_CONCURRENCY);
  const artifactConcurrency = Math.max(
    1,
    options.artifactConcurrency ?? DEFAULT_ARTIFACT_CONCURRENCY,
  );
  const maxColdArtifactsPerRepo = Math.max(
    1,
    options.maxColdArtifactsPerRepo ?? DEFAULT_MAX_COLD_ARTIFACTS_PER_REPO,
  );
  const maxColdArtifactsPerCycle = Math.max(
    1,
    options.maxColdArtifactsPerCycle ??
      Math.max(DEFAULT_MAX_COLD_ARTIFACTS_PER_CYCLE, maxColdArtifactsPerRepo),
  );
  const maxArtifactPages = Math.max(1, options.maxArtifactPages ?? DEFAULT_MAX_ARTIFACT_PAGES);
  const maxEntriesPerRepo = Math.max(
    maxColdArtifactsPerRepo,
    options.maxArtifactCacheEntriesPerRepo ?? MAX_ARTIFACT_CACHE_ENTRIES_PER_REPO,
  );
  const artifactCache = createRepoPartitionedCache<number, CachedArtifactEntry>({
    maxEntries: maxCacheSize,
    maxEntriesPerRepo,
    maxBytes: maxCacheBytes,
  });
  const concurrencyHistory: Record<string, unknown>[] = [];
  const jobTimingFetcher = createJobTimingFetcher(client, {
    ...(onLimit ? { onLimit } : {}),
  });
  let cacheDirty = false;
  let targetRotationOffset = 0;

  if (cacheFilePath !== null) {
    const hydrated = loadArtifactDiskCache({
      filePath: cacheFilePath,
      maxEntries: maxCacheSize,
      ttlMs: cacheTtlMs,
      nowMs,
      ...(onWarning ? { onWarning } : {}),
    });
    for (const entry of hydrated) {
      artifactCache.set(entry.id, entry, estimateJsonBytes(entry));
    }
  }

  function purgeExpiredArtifacts(): void {
    const now = nowMs();
    const expiredIds: number[] = [];
    for (const [id, entry] of artifactCache.entries()) {
      if (now - entry.cachedAtMs > cacheTtlMs) {
        expiredIds.push(id);
      }
    }
    for (const id of expiredIds) {
      artifactCache.delete(id);
      cacheDirty = true;
    }
  }

  function getCachedArtifact(id: number): CachedArtifactEntry | undefined {
    const hit = artifactCache.get(id);
    if (!hit) return undefined;
    if (nowMs() - hit.cachedAtMs > cacheTtlMs) {
      artifactCache.delete(id);
      cacheDirty = true;
      return undefined;
    }
    return hit;
  }

  function setCachedArtifact(id: number, entry: CachedArtifactEntry): void {
    const stored = artifactCache.set(id, entry, estimateJsonBytes(entry));
    if (stored && entry.records.length > 0) {
      cacheDirty = true;
    }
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
      const res = await client.getJson<Record<string, unknown>[]>(
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls?state=closed&sort=updated&direction=desc&per_page=30`,
        { project: slimClosedPulls },
      );
      const rawPulls = Array.isArray(res.data) ? res.data : [];
      if (res.hasNextPage || (res.hasNextPage === undefined && rawPulls.length >= 30))
        onLimit?.(repoKey, `Closed PRs · ${rawPulls.length} latest updates`);
      return mapClosedPrsToEvents(filterMergedPrsSince(rawPulls, cutoffMs), repoKey, prOptions);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (!msg.includes("HTTP 404")) {
        onWarning?.(repoKey, `closed PRs fetch failed: ${msg}`);
      }
      return [];
    }
  }

  async function collectCycle(
    input: CollectCycleInput,
  ): Promise<readonly Record<string, unknown>[]> {
    purgeExpiredArtifacts();
    const cachedByRepo = new Map<string, CachedArtifactEntry[]>();
    if (cacheFilePath !== null) {
      for (const [, entry] of artifactCache.entries()) {
        let bucket = cachedByRepo.get(entry.repository);
        if (!bucket) {
          bucket = [];
          cachedByRepo.set(entry.repository, bucket);
        }
        bucket.push(entry);
      }
    }
    const cutoff = input.since === undefined ? defaultCutoff : parseSinceCutoff(input.since);
    const cutoffMs = cutoff?.ms ?? null;
    const combined: Record<string, unknown>[] = filterRecordsSince(
      input.fileEvents ?? [],
      cutoffMs,
    ).map(normalizeArtifactRecord);
    const snapshotByRepo = new Map<string, RepoSnapshotInput>();
    for (const snap of input.snapshots) {
      snapshotByRepo.set(`${snap.owner}/${snap.repo}`, snap);
    }
    const coldBudget = { remaining: maxColdArtifactsPerCycle };
    const orderedTargets =
      input.targets.length > 1
        ? [
            ...input.targets.slice(targetRotationOffset % input.targets.length),
            ...input.targets.slice(0, targetRotationOffset % input.targets.length),
          ]
        : input.targets;
    targetRotationOffset += 1;

    const registry = input.registry ?? DEFAULT_ORG_REGISTRY;
    const perRepoRecords = await runWithConcurrency(
      orderedTargets,
      repoConcurrency,
      async (target) => {
        const repoKey = `${target.owner}/${target.repo}`;
        const snapshot = snapshotByRepo.get(repoKey);
        const convention = input.conventions?.get(repoKey) ?? snapshot?.convention;
        const repoMetadata = input.repoMetadata?.get(repoKey);

        const [artifactData, prEvents] = await Promise.all([
          collectRepoArtifactsBatch({
            client,
            owner: target.owner,
            repo: target.repo,
            repoKey,
            cutoffMs,
            maxColdArtifactsPerRepo,
            maxArtifactPages,
            maxEligibleArtifacts: maxEntriesPerRepo,
            coldBudget,
            artifactConcurrency,
            getCachedArtifact,
            setCachedArtifact,
            allCachedEntries: () => cachedByRepo.get(repoKey) ?? [],
            diskCacheEnabled: cacheFilePath !== null,
            cacheTtlMs,
            nowMs,
            ...(onWarning ? { onWarning } : {}),
            ...(onLimit ? { onLimit } : {}),
          }),
          collectRepoClosedPrs(target.owner, target.repo, repoKey, cutoffMs, {
            investigationBranchPrefix: convention?.investigationBranchPrefix,
            trustedBotLogins: registry.trustedBotLogins,
          }),
        ]);

        const artifactFailedSpanRunIds = collectFailedSpanRunIds(artifactData.records);
        const { events: runEvents, runTimingById } = await collectRepoWorkflowRunsWithTiming({
          client,
          owner: target.owner,
          repo: target.repo,
          repoKey,
          ...(target.defaultBranch ? { defaultBranch: target.defaultBranch } : {}),
          ...(snapshot ? { snapshot } : {}),
          ...(convention ? { convention } : {}),
          registry,
          ...(repoMetadata ? { repoMetadata } : {}),
          artifactSpanRunIds: artifactData.spanRunIds,
          artifactLaneOutcomeRunIds: artifactData.laneOutcomeRunIds,
          artifactFailedSpanRunIds,
          observedAt: input.observedAt,
          jobTimingFetcher,
          ...(cutoff ? { since: cutoff.iso } : {}),
          ...(onWarning ? { onWarning } : {}),
          ...(onLimit ? { onLimit } : {}),
        });

        const enrichedArtifacts = enrichArtifactRecordsWithRunTiming(
          artifactData.records,
          runTimingById,
        );
        return [...enrichedArtifacts, ...runEvents, ...prEvents];
      },
    );

    for (const batch of perRepoRecords) {
      combined.push(...batch);
    }

    if (cacheFilePath !== null && cacheDirty) {
      cacheDirty = false;
      saveArtifactDiskCache({
        filePath: cacheFilePath,
        entries: [...artifactCache.entries()].map(([, entry]) => entry),
        maxEntries: maxCacheSize,
        ttlMs: cacheTtlMs,
        nowMs,
        ...(onWarning ? { onWarning } : {}),
      });
    }

    const coveredCiHoldKeys = collectCoveredCiHoldKeys(combined);
    if (input.snapshots.length > 0) {
      combined.push(
        ...buildSnapshotPrCiHoldEvents(input.snapshots, input.observedAt, coveredCiHoldKeys),
      );

      const activeSlots = input.snapshots.reduce(
        (sum, s) => sum + (s.activeWipSlots ?? s.prs.filter((p) => !p.isDraft).length),
        0,
      );
      const maxConcurrent = input.snapshots.reduce(
        (sum, s) => sum + (s.maxConcurrent ?? DEFAULT_MAX_CONCURRENT),
        0,
      );
      concurrencyHistory.push(
        Object.freeze({
          kind: "concurrency-sample",
          activeSlots,
          maxConcurrent: Math.max(1, maxConcurrent),
          recordedAt: input.observedAt,
        }),
      );
      if (concurrencyHistory.length > MAX_CONCURRENCY_HISTORY) {
        concurrencyHistory.shift();
      }
      combined.push(...concurrencyHistory);
      for (const snap of input.snapshots) {
        const snapMax = snap.maxConcurrent ?? DEFAULT_MAX_CONCURRENT;
        const snapActive = snap.activeWipSlots ?? snap.prs.filter((p) => !p.isDraft).length;
        combined.push(
          Object.freeze({
            kind: "concurrency-sample",
            scope: "repo",
            repository: `${snap.owner}/${snap.repo}`,
            activeSlots: snapActive,
            maxConcurrent: Math.max(1, snapMax),
            recordedAt: input.observedAt,
          }),
        );
      }
    }

    return Object.freeze(distinctOutcomes(combined));
  }

  return Object.freeze({
    collectCycle,
    getArtifactCacheSize: () => artifactCache.size(),
    getArtifactCacheBytes: () => artifactCache.bytes(),
  });
}

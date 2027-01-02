import { readTrimmedStr } from "../../shared/telemetry-usage.ts";
import {
  ARTIFACT_CACHE_TTL_MS,
  type CachedArtifactEntry,
  MAX_ARTIFACT_CACHE_ENTRIES_PER_REPO,
  MAX_ARTIFACT_CACHE_SIZE,
} from "./artifact-disk-cache.ts";
import {
  type ArtifactPageScanState,
  type CycleColdArtifactBudget,
  type EligibleArtifactItem,
  type PageScanSummary,
  scanArtifactPage,
} from "./artifact-page-scan.ts";
import { parseTelemetryArtifactZip } from "./artifact-zip-telemetry.ts";
import { runWithConcurrency } from "./concurrency.ts";
import type { GitHubEtagClient } from "./github-etag-client.ts";
import { slimArtifactsResponse } from "./github-payload-slim.ts";
import { filterRecordsSince, parseSinceCutoff } from "./telemetry-since.ts";

export const ARTIFACTS_PER_PAGE = 100;
export const DEFAULT_MAX_ARTIFACT_PAGES = 10;
export const DEFAULT_MAX_COLD_ARTIFACTS_PER_REPO = 200;
export const DEFAULT_MAX_COLD_ARTIFACTS_PER_CYCLE = 25;
const DEFAULT_REPO_CONCURRENCY = 4;
const DEFAULT_ARTIFACT_CONCURRENCY = 4;
const DEFAULT_MAX_ARTIFACT_CACHE_BYTES = 64 * 1024 * 1024;

export interface CollectorSettingsInput {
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
}

export function resolveCollectorSettings(options: CollectorSettingsInput) {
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
  const cacheFilePath = readTrimmedStr(options.cacheFilePath) ?? null;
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
        (options.maxColdArtifactsPerRepo === undefined
          ? DEFAULT_MAX_COLD_ARTIFACTS_PER_CYCLE
          : Math.max(DEFAULT_MAX_COLD_ARTIFACTS_PER_CYCLE, maxColdArtifactsPerRepo)),
    ),
    maxArtifactPages: Math.max(1, options.maxArtifactPages ?? DEFAULT_MAX_ARTIFACT_PAGES),
    maxEntriesPerRepo: Math.max(
      maxColdArtifactsPerRepo,
      options.maxArtifactCacheEntriesPerRepo ?? MAX_ARTIFACT_CACHE_ENTRIES_PER_REPO,
    ),
  };
}

interface CommonArtifactParams {
  readonly client: GitHubEtagClient;
  readonly owner: string;
  readonly repo: string;
  readonly repoKey: string;
  readonly cutoffMs: number | null;
  readonly maxColdArtifactsPerRepo: number;
  readonly maxArtifactPages: number;
  readonly maxEligibleArtifacts?: number;
  readonly coldBudget?: CycleColdArtifactBudget;
  readonly evictedFloorId?: number | null;
  readonly onLimit?: (repository: string, message: string) => void;
  readonly onWarning?: (repository: string, message: string) => void;
}

interface FetchPaginatedArtifactsParams extends CommonArtifactParams {
  readonly isArtifactCached: (id: number) => boolean;
  readonly canStopOnAllCachedPage: boolean;
}

export interface CollectRepoArtifactsParams extends CommonArtifactParams {
  readonly artifactConcurrency: number;
  readonly getCachedArtifact: (id: number) => CachedArtifactEntry | undefined;
  readonly setCachedArtifact: (id: number, entry: CachedArtifactEntry) => void;
  readonly allCachedEntries: () => Iterable<CachedArtifactEntry>;
  readonly diskCacheEnabled: boolean;
  readonly cacheTtlMs: number;
  readonly nowMs: () => number;
}

const drainedCutoffByClient = new WeakMap<GitHubEtagClient, Map<string, number | null>>();

function isRepoBacklogDrained(client: GitHubEtagClient, repoKey: string, cutoffMs: number | null) {
  const map = drainedCutoffByClient.get(client);
  if (!map?.has(repoKey)) return false;
  const drained = map.get(repoKey);
  return drained === null || (cutoffMs !== null && drained !== undefined && drained <= cutoffMs);
}

function markRepoBacklogDrained(
  client: GitHubEtagClient,
  repoKey: string,
  cutoffMs: number | null,
): void {
  const map = drainedCutoffByClient.get(client) ?? new Map<string, number | null>();
  drainedCutoffByClient.set(client, map);
  const prev = map.get(repoKey);
  if (!map.has(repoKey) || cutoffMs === null || (prev != null && cutoffMs < prev)) {
    map.set(repoKey, cutoffMs);
  }
}

async function fetchArtifactPage(
  params: FetchPaginatedArtifactsParams,
  basePath: string,
  page: number,
) {
  try {
    const res = await params.client.getJson<{
      total_count?: number;
      artifacts?: Record<string, unknown>[];
    }>(`${basePath}?per_page=${ARTIFACTS_PER_PAGE}&page=${page}`, {
      project: slimArtifactsResponse,
    });
    const artifacts = Array.isArray(res.data?.artifacts) ? res.data.artifacts : [];
    const totalCount =
      typeof res.data?.total_count === "number" && Number.isFinite(res.data.total_count)
        ? res.data.total_count
        : null;
    return { artifacts, totalCount };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (!msg.includes("HTTP 404") && !msg.includes("HTTP 403")) {
      params.onWarning?.(params.repoKey, `actions artifacts fetch failed: ${msg}`);
    }
    return null;
  }
}

function shouldStopAfterArtifactPage(
  params: FetchPaginatedArtifactsParams,
  scan: PageScanSummary,
  page: number,
  pageLen: number,
  totalCount: number | null,
): "complete" | "limit" | "continue" {
  const allCachedStop =
    params.canStopOnAllCachedPage &&
    scan.pageEligibleCount > 0 &&
    scan.pageColdCount === 0 &&
    !scan.hitCycleBudget;
  const reachedEnd =
    !scan.hasFreshNonExpiredOnPage ||
    allCachedStop ||
    pageLen < ARTIFACTS_PER_PAGE ||
    (totalCount !== null && page * ARTIFACTS_PER_PAGE >= totalCount);
  if (reachedEnd) return "complete";
  return page === params.maxArtifactPages ? "limit" : "continue";
}

interface EligibleArtifactScan {
  readonly items: readonly EligibleArtifactItem[];
  readonly completedFullScan: boolean;
  readonly stoppedByCycleBudget: boolean;
  readonly hitEvictedFloor: boolean;
}

async function fetchPaginatedEligibleArtifacts(
  params: FetchPaginatedArtifactsParams,
): Promise<EligibleArtifactScan> {
  const state: ArtifactPageScanState = {
    eligible: [],
    seenIds: new Set<number>(),
    coldEligibleCount: 0,
  };
  const basePath = `/repos/${encodeURIComponent(params.owner)}/${encodeURIComponent(params.repo)}/actions/artifacts`;

  const finish = (
    completedFullScan: boolean,
    stoppedByCycleBudget = false,
    hitEvictedFloor = false,
  ) => ({ items: state.eligible, completedFullScan, stoppedByCycleBudget, hitEvictedFloor });
  for (let page = 1; page <= params.maxArtifactPages; page += 1) {
    const fetched = await fetchArtifactPage(params, basePath, page);
    if (!fetched) return finish(false);
    if (fetched.artifacts.length === 0) return finish(true);
    const scan = scanArtifactPage(fetched.artifacts, params, state);
    if (scan.hitColdLimit || scan.hitCycleBudget) return finish(false, scan.hitCycleBudget);
    if (scan.hitCacheCapacity || scan.hitEvictedFloor)
      return finish(true, false, scan.hitEvictedFloor);
    const decision = shouldStopAfterArtifactPage(
      params,
      scan,
      page,
      fetched.artifacts.length,
      fetched.totalCount,
    );
    if (decision === "complete") return finish(true);
    if (decision === "limit") {
      params.onLimit?.(params.repoKey, `Artifacts · ${page} pages searched`);
      return finish(false);
    }
  }
  return finish(true);
}

async function downloadSingleArtifact(
  params: CollectRepoArtifactsParams,
  art: Record<string, unknown>,
  id: number,
): Promise<CachedArtifactEntry | null> {
  const { client, owner, repo, repoKey, nowMs, setCachedArtifact, onWarning } = params;
  try {
    const zipBytes = await client.downloadBinary?.(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/artifacts/${id}/zip`,
    );
    if (!zipBytes) return null;
    const parsed = parseTelemetryArtifactZip(zipBytes, art, repoKey);
    if (parsed.brokenLineCount > 0) {
      onWarning?.(
        repoKey,
        `artifact ${id} is incomplete: broken JSONL lines skipped: ${parsed.brokenLineCount}`,
      );
    }
    const entry: CachedArtifactEntry = Object.freeze({
      id,
      repository: repoKey,
      cachedAtMs: nowMs(),
      records: parsed.records,
      spanRunIds: parsed.spanRunIds,
      laneOutcomeRunIds: parsed.laneOutcomeRunIds,
    });
    setCachedArtifact(id, entry);
    return entry;
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (msg.includes("HTTP 404") || msg.includes("HTTP 410")) {
      const empty = Object.freeze([]);
      setCachedArtifact(
        id,
        Object.freeze({
          id,
          repository: repoKey,
          cachedAtMs: nowMs(),
          records: empty,
          spanRunIds: empty,
          laneOutcomeRunIds: empty,
        }),
      );
    } else if (!msg.includes("HTTP 403")) {
      onWarning?.(repoKey, `artifact ${id} download failed: ${msg}`);
    }
    return null;
  }
}

interface ArtifactBatchOut {
  readonly records: Record<string, unknown>[];
  readonly spanRunIds: Set<string>;
  readonly laneOutcomeRunIds: Set<string>;
}

function appendFilteredEntry(
  entry: CachedArtifactEntry,
  cutoffMs: number | null,
  out: ArtifactBatchOut,
): void {
  const filteredRecords = filterRecordsSince(entry.records, cutoffMs);
  out.records.push(...filteredRecords);
  if (filteredRecords.length > 0 || cutoffMs === null) {
    for (const rid of entry.spanRunIds) out.spanRunIds.add(rid);
    for (const rid of entry.laneOutcomeRunIds) out.laneOutcomeRunIds.add(rid);
  }
}

function appendRemainingCachedEntries(
  params: CollectRepoArtifactsParams,
  emittedIds: Set<number>,
  out: ArtifactBatchOut,
  includeInMemory: boolean,
): void {
  if (!params.diskCacheEnabled && !includeInMemory) return;
  const now = params.nowMs();
  for (const entry of params.allCachedEntries()) {
    if (entry.repository !== params.repoKey || emittedIds.has(entry.id)) continue;
    if (now - entry.cachedAtMs > params.cacheTtlMs || entry.records.length === 0) continue;
    emittedIds.add(entry.id);
    appendFilteredEntry(entry, params.cutoffMs, out);
  }
}

async function resolveArtifactEntries(
  params: CollectRepoArtifactsParams,
  eligible: readonly EligibleArtifactItem[],
) {
  const { client, artifactConcurrency, getCachedArtifact } = params;
  const resolvedById = new Map<number, CachedArtifactEntry>();
  const unseen: EligibleArtifactItem[] = [];
  const canDownload = client.hasToken && typeof client.downloadBinary === "function";
  let allDownloadsCached = true;
  for (const item of eligible) {
    const cached = getCachedArtifact(item.id);
    if (cached) resolvedById.set(item.id, cached);
    else if (canDownload) unseen.push(item);
    else allDownloadsCached = false;
  }
  const downloaded = unseen.length
    ? await runWithConcurrency(unseen, artifactConcurrency, async (item) => ({
        id: item.id,
        entry: await downloadSingleArtifact(params, item.art, item.id),
      }))
    : [];
  for (const item of downloaded) {
    if (item.entry) resolvedById.set(item.id, item.entry);
    else if (getCachedArtifact(item.id) === undefined) allDownloadsCached = false;
  }
  return { resolvedById, allDownloadsCached };
}

export async function collectRepoArtifactsBatch(
  params: CollectRepoArtifactsParams,
): Promise<ArtifactBatchOut> {
  const { client, repoKey, cutoffMs, getCachedArtifact } = params;
  const out = {
    records: [] as Record<string, unknown>[],
    spanRunIds: new Set<string>(),
    laneOutcomeRunIds: new Set<string>(),
  };
  const {
    items: eligible,
    completedFullScan,
    stoppedByCycleBudget,
    hitEvictedFloor,
  } = await fetchPaginatedEligibleArtifacts({
    ...params,
    canStopOnAllCachedPage: isRepoBacklogDrained(client, repoKey, cutoffMs),
    isArtifactCached: (id) => getCachedArtifact(id) !== undefined,
  });
  const { resolvedById, allDownloadsCached } = await resolveArtifactEntries(params, eligible);
  if (!completedFullScan) drainedCutoffByClient.get(client)?.delete(repoKey);
  else if (allDownloadsCached) markRepoBacklogDrained(client, repoKey, cutoffMs);
  const emittedIds = new Set<number>();
  for (const item of eligible) {
    const entry = resolvedById.get(item.id);
    if (!entry) continue;
    emittedIds.add(item.id);
    appendFilteredEntry(entry, cutoffMs, out);
  }
  appendRemainingCachedEntries(params, emittedIds, out, stoppedByCycleBudget || hitEvictedFloor);
  return out;
}

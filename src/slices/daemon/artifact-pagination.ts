/**
 * Paginated GitHub Actions telemetry artifact listing with bounded page depth,
 * ETag caching, and early stop on expired or pre-cutoff pages.
 */

import type { CachedArtifactEntry } from "./artifact-disk-cache.ts";
import { parseTelemetryArtifactZip } from "./artifact-zip-telemetry.ts";
import { runWithConcurrency } from "./concurrency.ts";
import type { GitHubEtagClient } from "./github-etag-client.ts";
import { slimArtifactsResponse } from "./github-payload-slim.ts";
import { filterRecordsSince, isIsoAtOrAfterCutoff } from "./telemetry-since.ts";

export const ARTIFACTS_PER_PAGE = 100;
export const DEFAULT_MAX_ARTIFACT_PAGES = 10;
export const DEFAULT_MAX_COLD_ARTIFACTS_PER_REPO = 200;

interface EligibleArtifactItem {
  readonly id: number;
  readonly art: Record<string, unknown>;
}

interface FetchPaginatedArtifactsParams {
  readonly client: GitHubEtagClient;
  readonly owner: string;
  readonly repo: string;
  readonly repoKey: string;
  readonly cutoffMs: number | null;
  readonly maxColdArtifactsPerRepo: number;
  readonly maxArtifactPages: number;
  readonly isArtifactCached?: (id: number) => boolean;
  readonly canStopOnAllCachedPage?: boolean;
  readonly onLimit?: (repository: string, message: string) => void;
  readonly onWarning?: (repository: string, message: string) => void;
}

export interface CollectRepoArtifactsParams extends FetchPaginatedArtifactsParams {
  readonly artifactConcurrency: number;
  readonly getCachedArtifact: (id: number) => CachedArtifactEntry | undefined;
  readonly setCachedArtifact: (id: number, entry: CachedArtifactEntry) => void;
  readonly allCachedEntries: () => Iterable<CachedArtifactEntry>;
  readonly diskCacheEnabled: boolean;
  readonly cacheTtlMs: number;
  readonly nowMs: () => number;
}

const drainedCutoffByClient = new WeakMap<GitHubEtagClient, Map<string, number | null>>();

function getDrainedCutoffMap(client: GitHubEtagClient): Map<string, number | null> {
  let map = drainedCutoffByClient.get(client);
  if (!map) {
    map = new Map<string, number | null>();
    drainedCutoffByClient.set(client, map);
  }
  return map;
}

function isRepoBacklogDrained(
  client: GitHubEtagClient,
  repoKey: string,
  cutoffMs: number | null,
): boolean {
  const map = drainedCutoffByClient.get(client);
  if (!map?.has(repoKey)) return false;
  const drainedCutoff = map.get(repoKey);
  if (drainedCutoff === null) return true;
  return cutoffMs !== null && drainedCutoff !== undefined && drainedCutoff <= cutoffMs;
}

function markRepoBacklogDrained(
  client: GitHubEtagClient,
  repoKey: string,
  cutoffMs: number | null,
): void {
  const map = getDrainedCutoffMap(client);
  if (!map.has(repoKey) || cutoffMs === null) {
    map.set(repoKey, cutoffMs);
    return;
  }
  const prev = map.get(repoKey);
  if (prev !== null && (prev === undefined || cutoffMs < prev)) {
    map.set(repoKey, cutoffMs);
  }
}

function clearRepoBacklogDrained(client: GitHubEtagClient, repoKey: string): void {
  drainedCutoffByClient.get(client)?.delete(repoKey);
}

interface ArtifactPageScanState {
  readonly eligible: EligibleArtifactItem[];
  readonly seenIds: Set<number>;
  coldEligibleCount: number;
}

function isEligibleTelemetryArtifactName(name: string): boolean {
  return name.startsWith("automation-telemetry-") || name.startsWith("automation-otel-");
}

function isFreshNonExpiredArtifact(art: Record<string, unknown>, cutoffMs: number | null): boolean {
  if (typeof art?.expired === "boolean" && art.expired) return false;
  if (cutoffMs === null) return true;
  return isIsoAtOrAfterCutoff(art?.updated_at || art?.created_at || "", cutoffMs);
}

function scanArtifactPage(
  pageArtifacts: readonly Record<string, unknown>[],
  params: FetchPaginatedArtifactsParams,
  state: ArtifactPageScanState,
): {
  readonly hasFreshNonExpiredOnPage: boolean;
  readonly pageEligibleCount: number;
  readonly pageColdCount: number;
  readonly hitColdLimit: boolean;
} {
  let hasFreshNonExpiredOnPage = false;
  let pageEligibleCount = 0;
  let pageColdCount = 0;

  for (const art of pageArtifacts) {
    if (!isFreshNonExpiredArtifact(art, params.cutoffMs)) continue;
    hasFreshNonExpiredOnPage = true;
    const id = typeof art?.id === "number" ? art.id : null;
    const name = typeof art?.name === "string" ? art.name : "";
    if (id === null || state.seenIds.has(id) || !isEligibleTelemetryArtifactName(name)) continue;
    state.seenIds.add(id);
    state.eligible.push({ id, art });
    pageEligibleCount += 1;
    if (params.isArtifactCached?.(id)) continue;
    pageColdCount += 1;
    state.coldEligibleCount += 1;
    if (state.coldEligibleCount >= params.maxColdArtifactsPerRepo) {
      params.onLimit?.(
        params.repoKey,
        `Artifacts · ${state.coldEligibleCount} uncached entries reached the download limit`,
      );
      return { hasFreshNonExpiredOnPage, pageEligibleCount, pageColdCount, hitColdLimit: true };
    }
  }
  return { hasFreshNonExpiredOnPage, pageEligibleCount, pageColdCount, hitColdLimit: false };
}

async function fetchArtifactPage(
  params: FetchPaginatedArtifactsParams,
  basePath: string,
  page: number,
): Promise<{
  readonly artifacts: Record<string, unknown>[];
  readonly totalCount: number | null;
} | null> {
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
  scan: ReturnType<typeof scanArtifactPage>,
  page: number,
  pageLen: number,
  totalCount: number | null,
): "complete" | "limit" | "continue" {
  const allCachedStop =
    params.canStopOnAllCachedPage &&
    Boolean(params.isArtifactCached) &&
    scan.pageEligibleCount > 0 &&
    scan.pageColdCount === 0;
  const reachedEnd =
    !scan.hasFreshNonExpiredOnPage ||
    allCachedStop ||
    pageLen < ARTIFACTS_PER_PAGE ||
    (totalCount !== null && page * ARTIFACTS_PER_PAGE >= totalCount);
  if (reachedEnd) return "complete";
  return page === params.maxArtifactPages ? "limit" : "continue";
}

async function fetchPaginatedEligibleArtifacts(params: FetchPaginatedArtifactsParams): Promise<{
  readonly items: readonly EligibleArtifactItem[];
  readonly completedFullScan: boolean;
}> {
  const state: ArtifactPageScanState = {
    eligible: [],
    seenIds: new Set<number>(),
    coldEligibleCount: 0,
  };
  const basePath = `/repos/${encodeURIComponent(params.owner)}/${encodeURIComponent(params.repo)}/actions/artifacts`;

  for (let page = 1; page <= params.maxArtifactPages; page += 1) {
    const fetched = await fetchArtifactPage(params, basePath, page);
    if (!fetched) return { items: state.eligible, completedFullScan: false };
    if (fetched.artifacts.length === 0) return { items: state.eligible, completedFullScan: true };

    const scan = scanArtifactPage(fetched.artifacts, params, state);
    if (scan.hitColdLimit) return { items: state.eligible, completedFullScan: false };

    const decision = shouldStopAfterArtifactPage(
      params,
      scan,
      page,
      fetched.artifacts.length,
      fetched.totalCount,
    );
    if (decision === "complete") return { items: state.eligible, completedFullScan: true };
    if (decision === "limit") {
      params.onLimit?.(params.repoKey, `Artifacts · ${page} pages searched`);
      return { items: state.eligible, completedFullScan: false };
    }
  }
  return { items: state.eligible, completedFullScan: true };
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
      setCachedArtifact(
        id,
        Object.freeze({
          id,
          repository: repoKey,
          cachedAtMs: nowMs(),
          records: Object.freeze([]),
          spanRunIds: Object.freeze([]),
          laneOutcomeRunIds: Object.freeze([]),
        }),
      );
    } else if (!msg.includes("HTTP 403")) {
      onWarning?.(repoKey, `artifact ${id} download failed: ${msg}`);
    }
    return null;
  }
}

function appendFilteredEntry(
  entry: CachedArtifactEntry,
  cutoffMs: number | null,
  out: {
    readonly records: Record<string, unknown>[];
    readonly spanRunIds: Set<string>;
    readonly laneOutcomeRunIds: Set<string>;
  },
): void {
  const filteredRecords = filterRecordsSince(entry.records, cutoffMs);
  out.records.push(...filteredRecords);
  if (filteredRecords.length > 0 || cutoffMs === null) {
    for (const rid of entry.spanRunIds) out.spanRunIds.add(rid);
    for (const rid of entry.laneOutcomeRunIds) out.laneOutcomeRunIds.add(rid);
  }
}

function appendDiskCachedEntries(
  params: CollectRepoArtifactsParams,
  emittedIds: Set<number>,
  out: {
    readonly records: Record<string, unknown>[];
    readonly spanRunIds: Set<string>;
    readonly laneOutcomeRunIds: Set<string>;
  },
): void {
  if (!params.diskCacheEnabled) return;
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
): Promise<{
  readonly resolvedById: Map<number, CachedArtifactEntry>;
  readonly allDownloadsCached: boolean;
}> {
  const { client, artifactConcurrency, getCachedArtifact } = params;
  const resolvedById = new Map<number, CachedArtifactEntry>();
  const unseen: EligibleArtifactItem[] = [];
  let allDownloadsCached = true;
  for (const item of eligible) {
    const cached = getCachedArtifact(item.id);
    if (cached) resolvedById.set(item.id, cached);
    else if (client.hasToken && typeof client.downloadBinary === "function") unseen.push(item);
    else allDownloadsCached = false;
  }
  if (unseen.length > 0) {
    const downloaded = await runWithConcurrency(unseen, artifactConcurrency, async (item) => ({
      id: item.id,
      entry: await downloadSingleArtifact(params, item.art, item.id),
    }));
    for (const item of downloaded) {
      if (item.entry) resolvedById.set(item.id, item.entry);
      else if (getCachedArtifact(item.id) === undefined) allDownloadsCached = false;
    }
  }
  return { resolvedById, allDownloadsCached };
}

/**
 * Collect, download, cache, and filter telemetry artifact records for one repository,
 * preserving rolling-window disk-cached records across restarts.
 */
export async function collectRepoArtifactsBatch(params: CollectRepoArtifactsParams): Promise<{
  readonly records: Record<string, unknown>[];
  readonly spanRunIds: Set<string>;
  readonly laneOutcomeRunIds: Set<string>;
}> {
  const { client, repoKey, cutoffMs, getCachedArtifact } = params;
  const out = {
    records: [] as Record<string, unknown>[],
    spanRunIds: new Set<string>(),
    laneOutcomeRunIds: new Set<string>(),
  };

  const { items: eligible, completedFullScan } = await fetchPaginatedEligibleArtifacts({
    ...params,
    canStopOnAllCachedPage: isRepoBacklogDrained(client, repoKey, cutoffMs),
    isArtifactCached: (id) => getCachedArtifact(id) !== undefined,
  });

  const { resolvedById, allDownloadsCached } = await resolveArtifactEntries(params, eligible);
  if (completedFullScan && allDownloadsCached) {
    markRepoBacklogDrained(client, repoKey, cutoffMs);
  } else if (!completedFullScan) {
    clearRepoBacklogDrained(client, repoKey);
  }

  const emittedIds = new Set<number>();
  for (const item of eligible) {
    const entry = resolvedById.get(item.id);
    if (!entry) continue;
    emittedIds.add(item.id);
    appendFilteredEntry(entry, cutoffMs, out);
  }
  appendDiskCachedEntries(params, emittedIds, out);
  return out;
}

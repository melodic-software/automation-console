/**
 * Revision- and value-comparing render cache for `dashboard-server.ts` so unchanged snapshots
 * reuse scrubbed snapshots, `DashboardViewModel`, and rendered HTML/JSON without repeated
 * `JSON.stringify(snap.collector)` or recursive secret scrubbing.
 */

import type { CollectorMetadata } from "../../shared/types.ts";
import type { buildDashboardViewModel, DashboardRenderData } from "./html-renderer.ts";
import { scrubSecrets } from "./secret-scrub.ts";

type CachedViewModel = ReturnType<typeof buildDashboardViewModel>;

export interface DashboardSnapshot extends DashboardRenderData {
  readonly revision?: number;
}

type CollectionSnapshot = CollectorMetadata["collection"];
type BudgetSnapshot = DashboardSnapshot["budget"];

interface CachedRenderState {
  readonly source: DashboardSnapshot;
  readonly collection: CollectionSnapshot | undefined;
  readonly collectorKey: string | undefined;
  scrubbedSnap?: DashboardSnapshot;
  viewModel?: CachedViewModel;
  html?: string;
  stateJson?: string;
  bottlenecksJson?: string;
}

function isSameCollectionState(
  a: CollectionSnapshot | undefined,
  b: CollectionSnapshot | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const aResume = "resumeAt" in a ? a.resumeAt : undefined;
  const bResume = "resumeAt" in b ? b.resumeAt : undefined;
  return (
    a.state === b.state &&
    a.enabled === b.enabled &&
    a.pollIntervalMs === b.pollIntervalMs &&
    aResume === bResume &&
    a.message === b.message &&
    a.budgetReserve === b.budgetReserve &&
    a.source === b.source
  );
}

function isSameBudget(a: BudgetSnapshot, b: BudgetSnapshot): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.requestsSent === b.requestsSent &&
    a.notModifiedHits === b.notModifiedHits &&
    a.remaining === b.remaining &&
    a.limit === b.limit &&
    a.resetAtIso === b.resetAtIso &&
    a.peakUtilizationRatio === b.peakUtilizationRatio
  );
}

function isSameHistory(a: DashboardSnapshot["history"], b: DashboardSnapshot["history"]): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function hasMatchingReferences(source: DashboardSnapshot, snap: DashboardSnapshot): boolean {
  return (
    source.status === snap.status &&
    source.bottlenecks === snap.bottlenecks &&
    source.traces === snap.traces &&
    source.worktrees === snap.worktrees &&
    source.repoConventions === snap.repoConventions &&
    source.mainRedDurationMs === snap.mainRedDurationMs &&
    source.mainRedByRepo === snap.mainRedByRepo &&
    source.recentRuns === snap.recentRuns &&
    isSameBudget(source.budget, snap.budget) &&
    isSameHistory(source.history, snap.history)
  );
}

function isSameCollector(cached: CachedRenderState, snap: DashboardSnapshot): boolean {
  if (!isSameCollectionState(cached.collection, snap.collector?.collection)) return false;
  if (snap.revision !== undefined && cached.source.revision === snap.revision) return true;
  if (cached.source.collector === snap.collector) return true;
  const nextKey = JSON.stringify(snap.collector);
  return cached.collectorKey === nextKey;
}

/** Return or lazily compute the recursively scrubbed snapshot for a cached revision. */
export function getScrubbedSnapshot(
  cache: CachedRenderState,
  snap: DashboardSnapshot,
): DashboardSnapshot {
  if (cache.scrubbedSnap === undefined) {
    cache.scrubbedSnap = scrubSecrets(snap) as DashboardSnapshot;
  }
  return cache.scrubbedSnap;
}

export function createSnapshotRenderCache() {
  let renderCache: CachedRenderState | null = null;
  return (snap: DashboardSnapshot): CachedRenderState => {
    if (
      renderCache &&
      hasMatchingReferences(renderCache.source, snap) &&
      isSameCollector(renderCache, snap)
    ) {
      return renderCache;
    }
    const collectorKey = snap.revision === undefined ? JSON.stringify(snap.collector) : undefined;
    renderCache = {
      source: { ...snap },
      collection: snap.collector?.collection ? { ...snap.collector.collection } : undefined,
      collectorKey,
    };
    return renderCache;
  };
}

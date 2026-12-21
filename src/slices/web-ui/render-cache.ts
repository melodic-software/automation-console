/**
 * Revision- and value-comparing render cache for `dashboard-server.ts` so unchanged snapshots
 * reuse scrubbed snapshots, `DashboardViewModel`, and rendered HTML/JSON without repeated
 * `JSON.stringify(snap.collector)` or recursive secret scrubbing.
 */

import type { KpiRollup } from "../../shared/kpi-types.ts";
import type {
  BottlenecksReport,
  CollectorMetadata,
  FleetStatusReport,
  RateLimitBudgetState,
  RepoConventionSummary,
  RepoMainRedBreakdown,
  SnapshotRunRecord,
  TraceQueryReport,
  WorktreeAuditReport,
} from "../../shared/types.ts";
import type { buildDashboardViewModel } from "./html-renderer.ts";
import { scrubSecrets } from "./secret-scrub.ts";

type CachedViewModel = ReturnType<typeof buildDashboardViewModel>;

export interface DashboardSnapshot {
  readonly status: FleetStatusReport;
  readonly bottlenecks: BottlenecksReport;
  readonly traces: TraceQueryReport;
  readonly worktrees?: WorktreeAuditReport | null;
  readonly budget?: RateLimitBudgetState | null;
  readonly history?: readonly KpiRollup[];
  readonly repoConventions?: readonly RepoConventionSummary[];
  readonly collector?: CollectorMetadata | null;
  readonly mainRedDurationMs?: number | null;
  readonly mainRedByRepo?: readonly RepoMainRedBreakdown[];
  readonly recentRuns?: readonly SnapshotRunRecord[];
  readonly revision?: number;
}

type CollectionSnapshot = CollectorMetadata["collection"];

interface CachedRenderState {
  readonly revision: number | undefined;
  readonly status: FleetStatusReport;
  readonly bottlenecks: BottlenecksReport;
  readonly traces: TraceQueryReport;
  readonly worktrees: WorktreeAuditReport | null | undefined;
  readonly budget: RateLimitBudgetState | null | undefined;
  readonly repoConventions: readonly RepoConventionSummary[] | undefined;
  readonly collectorRef: CollectorMetadata | null | undefined;
  readonly collection: CollectionSnapshot | undefined;
  readonly collectorKey: string | undefined;
  readonly history: DashboardSnapshot["history"];
  readonly mainRedDurationMs: number | null | undefined;
  readonly mainRedByRepo: readonly RepoMainRedBreakdown[] | undefined;
  readonly recentRuns: readonly SnapshotRunRecord[] | undefined;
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

function isSameBudget(
  a: RateLimitBudgetState | null | undefined,
  b: RateLimitBudgetState | null | undefined,
): boolean {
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

function hasMatchingReferences(
  cached: CachedRenderState,
  snap: DashboardSnapshot,
  history: DashboardSnapshot["history"],
): boolean {
  return (
    cached.status === snap.status &&
    cached.bottlenecks === snap.bottlenecks &&
    cached.traces === snap.traces &&
    cached.worktrees === snap.worktrees &&
    cached.repoConventions === snap.repoConventions &&
    cached.mainRedDurationMs === snap.mainRedDurationMs &&
    cached.mainRedByRepo === snap.mainRedByRepo &&
    cached.recentRuns === snap.recentRuns &&
    isSameBudget(cached.budget, snap.budget) &&
    isSameHistory(cached.history, history)
  );
}

function isSameCollector(cached: CachedRenderState, snap: DashboardSnapshot): boolean {
  if (!isSameCollectionState(cached.collection, snap.collector?.collection)) return false;
  if (snap.revision !== undefined && cached.revision === snap.revision) return true;
  if (cached.collectorRef === snap.collector) return true;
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
    const history: DashboardSnapshot["history"] = snap.history;
    if (
      renderCache &&
      hasMatchingReferences(renderCache, snap, history) &&
      isSameCollector(renderCache, snap)
    ) {
      return renderCache;
    }
    const collectorKey = snap.revision === undefined ? JSON.stringify(snap.collector) : undefined;
    renderCache = {
      revision: snap.revision,
      status: snap.status,
      bottlenecks: snap.bottlenecks,
      traces: snap.traces,
      worktrees: snap.worktrees,
      budget: snap.budget,
      repoConventions: snap.repoConventions,
      collectorRef: snap.collector,
      collection: snap.collector?.collection ? { ...snap.collector.collection } : undefined,
      collectorKey,
      history,
      mainRedDurationMs: snap.mainRedDurationMs,
      mainRedByRepo: snap.mainRedByRepo,
      recentRuns: snap.recentRuns,
    };
    return renderCache;
  };
}

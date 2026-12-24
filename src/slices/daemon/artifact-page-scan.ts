import { isIsoAtOrAfterCutoff } from "./telemetry-since.ts";

export interface CycleColdArtifactBudget {
  remaining: number;
}

export interface EligibleArtifactItem {
  readonly id: number;
  readonly art: Record<string, unknown>;
}

export interface ArtifactPageScanParams {
  readonly repoKey: string;
  readonly cutoffMs: number | null;
  readonly maxColdArtifactsPerRepo: number;
  readonly maxEligibleArtifacts?: number;
  readonly coldBudget?: CycleColdArtifactBudget;
  readonly isArtifactCached: (id: number) => boolean;
  readonly onLimit?: (repository: string, message: string) => void;
}

export interface ArtifactPageScanState {
  readonly eligible: EligibleArtifactItem[];
  readonly seenIds: Set<number>;
  coldEligibleCount: number;
}

export interface PageScanSummary {
  hasFreshNonExpiredOnPage: boolean;
  pageEligibleCount: number;
  pageColdCount: number;
  hitColdLimit: boolean;
  hitCycleBudget: boolean;
  hitCacheCapacity: boolean;
}

function isEligibleFreshArtifact(art: Record<string, unknown>, cutoffMs: number | null): boolean {
  if (typeof art?.expired === "boolean" && art.expired) return false;
  return (
    cutoffMs === null || isIsoAtOrAfterCutoff(art?.updated_at || art?.created_at || "", cutoffMs)
  );
}

function getTelemetryArtifactId(
  art: Record<string, unknown>,
  seenIds: ReadonlySet<number>,
): number | null {
  const id = typeof art?.id === "number" ? art.id : null;
  const name = typeof art?.name === "string" ? art.name : "";
  const isTelemetry =
    name.startsWith("automation-telemetry-") ||
    name.startsWith("automation-otel-") ||
    name.startsWith("automation-evals-");
  return id === null || seenIds.has(id) || !isTelemetry ? null : id;
}

function consumeColdArtifactSlot(
  params: ArtifactPageScanParams,
  state: ArtifactPageScanState,
  reachedCacheCap: boolean,
): boolean {
  state.coldEligibleCount += 1;
  if (params.coldBudget) params.coldBudget.remaining -= 1;
  if (reachedCacheCap || state.coldEligibleCount < params.maxColdArtifactsPerRepo) return false;
  params.onLimit?.(
    params.repoKey,
    `Artifacts · ${state.coldEligibleCount} uncached entries reached the download limit`,
  );
  return true;
}

function hasRemainingCachedTelemetry(
  rest: readonly Record<string, unknown>[],
  params: ArtifactPageScanParams,
  seenIds: ReadonlySet<number>,
): boolean {
  return rest.some((art) => {
    if (!isEligibleFreshArtifact(art, params.cutoffMs)) return false;
    const id = getTelemetryArtifactId(art, seenIds);
    return id !== null && params.isArtifactCached(id);
  });
}

function handleExhaustedColdBudget(
  rest: readonly Record<string, unknown>[],
  params: ArtifactPageScanParams,
  seenIds: ReadonlySet<number>,
  summary: PageScanSummary,
): "break" | "continue" {
  if (!summary.hitCycleBudget) {
    params.onLimit?.(params.repoKey, "Artifacts · per-cycle cold download budget reached");
    summary.hitCycleBudget = true;
  }
  return hasRemainingCachedTelemetry(rest, params, seenIds) ? "continue" : "break";
}

function recordEligibleArtifact(
  art: Record<string, unknown>,
  id: number,
  cached: boolean,
  params: ArtifactPageScanParams,
  state: ArtifactPageScanState,
) {
  state.seenIds.add(id);
  state.eligible.push({ id, art });
  const hitCacheCapacity =
    state.eligible.length >= (params.maxEligibleArtifacts ?? Number.POSITIVE_INFINITY);
  const hitColdLimit = cached ? false : consumeColdArtifactSlot(params, state, hitCacheCapacity);
  return { hitColdLimit, hitCacheCapacity };
}

function stepArtifactPageItem(
  pageArtifacts: readonly Record<string, unknown>[],
  idx: number,
  params: ArtifactPageScanParams,
  state: ArtifactPageScanState,
  summary: PageScanSummary,
): "break" | "continue" {
  const art = pageArtifacts[idx] as Record<string, unknown>;
  if (!isEligibleFreshArtifact(art, params.cutoffMs)) return "continue";
  summary.hasFreshNonExpiredOnPage = true;
  const id = getTelemetryArtifactId(art, state.seenIds);
  if (id === null) return "continue";
  const cached = params.isArtifactCached(id);
  if (!cached && (params.coldBudget?.remaining ?? 1) <= 0) {
    return handleExhaustedColdBudget(pageArtifacts.slice(idx + 1), params, state.seenIds, summary);
  }
  summary.pageEligibleCount += 1;
  if (!cached) summary.pageColdCount += 1;
  Object.assign(summary, recordEligibleArtifact(art, id, cached, params, state));
  return summary.hitColdLimit || summary.hitCacheCapacity ? "break" : "continue";
}

export function scanArtifactPage(
  pageArtifacts: readonly Record<string, unknown>[],
  params: ArtifactPageScanParams,
  state: ArtifactPageScanState,
): PageScanSummary {
  const summary: PageScanSummary = {
    hasFreshNonExpiredOnPage: false,
    pageEligibleCount: 0,
    pageColdCount: 0,
    hitColdLimit: false,
    hitCycleBudget: false,
    hitCacheCapacity: false,
  };
  for (let idx = 0; idx < pageArtifacts.length; idx += 1) {
    if (stepArtifactPageItem(pageArtifacts, idx, params, state, summary) === "break") break;
  }
  return summary;
}

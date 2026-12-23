/**
 * Paginated closed-PR GitHub REST collector for `slices/daemon`, extending collection
 * beyond the legacy 30-PR cap (up to `maxPages * perPage`, default 3 x 100 = 300).
 */

import { DEFAULT_ORG_REGISTRY } from "../../shared/registry-defaults.ts";
import type { GitHubEtagClient } from "./github-etag-client.ts";
import { slimClosedPulls } from "./github-payload-slim.ts";
import { type MapClosedPrsOptions, mapClosedPrsToEvents } from "./pr-event-mappers.ts";
import { filterMergedPrsSince, isIsoAtOrAfterCutoff } from "./telemetry-since.ts";

const DEFAULT_CLOSED_PR_PER_PAGE = 100;
const DEFAULT_MAX_CLOSED_PR_PAGES = 3;

export function readPrNum(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) return Math.trunc(raw);
  if (typeof raw === "string" && /^\d+$/u.test(raw.trim())) {
    const parsed = Number(raw.trim());
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

export interface CollectClosedPrsParams {
  readonly client: GitHubEtagClient;
  readonly owner: string;
  readonly repo: string;
  readonly repoKey: string;
  readonly cutoffMs: number | null;
  readonly perPage?: number | undefined;
  readonly maxPages?: number | undefined;
  readonly prOptions?: MapClosedPrsOptions | undefined;
  readonly onLimit?: ((repository: string, message: string) => void) | undefined;
  readonly onWarning?: ((repository: string, message: string) => void) | undefined;
}

interface ClosedPrPageState {
  readonly collected: Record<string, unknown>[];
  readonly seenPrNumbers: Set<number>;
}

function appendClosedPrPage(
  pagePulls: readonly Record<string, unknown>[],
  cutoffMs: number | null,
  state: ClosedPrPageState,
): boolean {
  let anyFresh = false;
  for (const pr of pagePulls) {
    const num = readPrNum(pr?.number);
    if (num !== null) {
      if (state.seenPrNumbers.has(num)) continue;
      state.seenPrNumbers.add(num);
    }
    state.collected.push(pr);
    const ts = pr?.updated_at || pr?.merged_at || pr?.created_at || "";
    if (cutoffMs === null || isIsoAtOrAfterCutoff(ts, cutoffMs)) anyFresh = true;
  }
  return anyFresh;
}

async function fetchClosedPrPage(
  params: CollectClosedPrsParams,
  baseRoute: string,
  perPage: number,
  page: number,
): Promise<{ readonly pulls: Record<string, unknown>[]; readonly hasNext: boolean } | null> {
  try {
    const res = await params.client.getJson<Record<string, unknown>[]>(
      `${baseRoute}&per_page=${perPage}&page=${page}`,
      { project: slimClosedPulls },
    );
    const pulls = Array.isArray(res.data) ? res.data : [];
    const explicitlyDone = typeof res.hasNextPage === "boolean" && !res.hasNextPage;
    return { pulls, hasNext: !explicitlyDone && pulls.length >= perPage };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (!msg.includes("HTTP 404")) {
      params.onWarning?.(params.repoKey, `closed PRs fetch failed: ${msg}`);
    }
    return null;
  }
}

/**
 * Paginate recently updated closed PRs beyond the legacy 30-PR cap (up to `maxPages * perPage`),
 * stopping early on short pages or once updates fall before `cutoffMs`.
 */
export async function collectPaginatedClosedPrs(
  params: CollectClosedPrsParams,
): Promise<Record<string, unknown>[]> {
  const perPage = Math.max(1, Math.min(100, params.perPage ?? DEFAULT_CLOSED_PR_PER_PAGE));
  const maxPages = Math.max(1, params.maxPages ?? DEFAULT_MAX_CLOSED_PR_PAGES);
  const baseRoute = `/repos/${encodeURIComponent(params.owner)}/${encodeURIComponent(params.repo)}/pulls?state=closed&sort=updated&direction=desc`;
  const state: ClosedPrPageState = { collected: [], seenPrNumbers: new Set<number>() };
  let truncated = false;

  for (let page = 1; page <= maxPages; page += 1) {
    const fetched = await fetchClosedPrPage(params, baseRoute, perPage, page);
    if (!fetched) break;
    const anyFresh = appendClosedPrPage(fetched.pulls, params.cutoffMs, state);
    if (!fetched.hasNext || (params.cutoffMs !== null && !anyFresh)) break;
    if (page === maxPages) truncated = true;
  }

  if (truncated) {
    params.onLimit?.(params.repoKey, `Closed PRs · ${state.collected.length} latest updates`);
  }
  return mapClosedPrsToEvents(
    filterMergedPrsSince(state.collected, params.cutoffMs),
    params.repoKey,
    params.prOptions ?? { trustedBotLogins: DEFAULT_ORG_REGISTRY.trustedBotLogins },
  );
}

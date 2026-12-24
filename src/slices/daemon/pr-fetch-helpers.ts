import { extractPrSignalMetadata } from "../../shared/needs-you-extractors.ts";
import type { CoverageGap } from "../../shared/types.ts";
import type { GitHubEtagClient } from "./github-etag-client.ts";
import { slimCheckRunsResponse, slimOpenPulls } from "./github-payload-slim.ts";

export { extractPrSignalMetadata };

const OPEN_PRS_PER_PAGE = 50;
const MAX_OPEN_PR_PAGES = 4;
const CHECK_RUNS_PER_PAGE = 100;
const MAX_CHECK_RUN_PAGES = 3;
const MAX_CYCLES_REUSING_REVIEW_STATE = 6;
const BUDGET_RESERVE_RE = /GitHub API budget reserve:/iu;

const GRAPHQL_OPEN_PRS_QUERY = `
query MonitorOpenPrs($owner: String!, $repo: String!, $endCursor: String) {
  repository(owner: $owner, name: $repo) {
    pullRequests(states: OPEN, first: 50, after: $endCursor, orderBy: { field: UPDATED_AT, direction: DESC }) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number headRefOid mergeable reviewDecision
        labels(first: 20) { nodes { name description } }
        reviewRequests(first: 20) {
          nodes { requestedReviewer { __typename ... on User { login } ... on Team { slug name } } }
        }
        commits(last: 20) {
          nodes {
            commit {
              oid
              statusCheckRollup {
                state
                contexts(first: 100) {
                  pageInfo { hasNextPage }
                  nodes { __typename ... on StatusContext { context state targetUrl } ... on CheckRun { name status conclusion detailsUrl startedAt completedAt checkSuite { app { databaseId slug name } } } }
                }
              }
            }
          }
        }
        reviewThreads(first: 100) {
          pageInfo { hasNextPage }
          nodes { id isResolved isOutdated path }
        }
      }
    }
  }
}`;

interface CachedPrGraphqlEntry {
  readonly byNumber: ReadonlyMap<number, Record<string, unknown>>;
  readonly truncated: boolean;
  readonly duplicateNumbers: readonly number[];
  cyclesSinceRefresh: number;
}

const prGraphqlCacheByClient = new WeakMap<GitHubEtagClient, Map<string, CachedPrGraphqlEntry>>();

function getClientPrCache(client: GitHubEtagClient): Map<string, CachedPrGraphqlEntry> {
  let map = prGraphqlCacheByClient.get(client);
  if (!map) {
    map = new Map<string, CachedPrGraphqlEntry>();
    prGraphqlCacheByClient.set(client, map);
  }
  return map;
}

export async function fetchPaginatedOpenPulls(
  client: GitHubEtagClient,
  owner: string,
  repo: string,
  gaps: CoverageGap[],
): Promise<{
  readonly pulls: Record<string, unknown>[];
  readonly allFromCache: boolean;
}> {
  const basePath = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls?state=open&sort=updated&direction=desc&per_page=${OPEN_PRS_PER_PAGE}`;
  const pulls: Record<string, unknown>[] = [];
  let allFromCache = true;

  for (let page = 1; page <= MAX_OPEN_PR_PAGES; page += 1) {
    const route = page === 1 ? basePath : `${basePath}&page=${page}`;
    const res = await client.getJson<Record<string, unknown>[]>(route, { project: slimOpenPulls });
    if (!res.fromCache) allFromCache = false;
    const pagePulls = Array.isArray(res.data) ? res.data : [];
    pulls.push(...pagePulls);

    const hasMore =
      Boolean(res.hasNextPage) ||
      (res.hasNextPage === undefined && pagePulls.length >= OPEN_PRS_PER_PAGE);
    if (!hasMore) break;
    if (page === MAX_OPEN_PR_PAGES || res.hasNextPage === undefined) {
      gaps.push({
        source: "Pull requests",
        reason: `Only the first ${pulls.length} updated PRs were read`,
      });
      break;
    }
  }

  return { pulls, allFromCache };
}

interface OpenPrsGraphqlPage {
  readonly repository?: {
    readonly pullRequests?: {
      readonly nodes?: Record<string, unknown>[];
      readonly pageInfo?: { readonly hasNextPage?: boolean; readonly endCursor?: string | null };
    };
  };
}

function matchCachedPrNode(
  cached: CachedPrGraphqlEntry,
  pr: Record<string, unknown>,
): Record<string, unknown> | null {
  if (typeof pr?.number !== "number") return null;
  const node = cached.byNumber.get(pr.number);
  if (!node) return null;
  const head = pr.head as { sha?: unknown } | undefined;
  if (
    typeof head?.sha === "string" &&
    typeof node.headRefOid === "string" &&
    head.sha !== node.headRefOid
  ) {
    return null;
  }
  return node;
}

function cachedGraphqlMatchesRawPulls(
  cached: CachedPrGraphqlEntry,
  rawPulls: readonly Record<string, unknown>[],
): boolean {
  return rawPulls.every(
    (pr) => typeof pr?.number !== "number" || matchCachedPrNode(cached, pr) !== null,
  );
}

function applyCachedGraphqlEntry(
  cached: CachedPrGraphqlEntry,
  gaps: CoverageGap[],
  graphqlByNumber: Map<number, Record<string, unknown>>,
): void {
  cached.cyclesSinceRefresh += 1;
  if (cached.truncated && !gaps.length) {
    gaps.push({ source: "Pull requests", reason: "More PRs than this page contains" });
  }
  for (const dup of cached.duplicateNumbers) {
    gaps.push({ source: "Pull requests", pr: dup, reason: "Duplicate PR in review data" });
  }
  for (const [num, node] of cached.byNumber) {
    graphqlByNumber.set(num, node);
  }
}

function collectGraphqlPageNodes(
  nodes: readonly Record<string, unknown>[],
  allNodes: Record<string, unknown>[],
  duplicateNumbers: number[],
  gaps: CoverageGap[],
  graphqlByNumber: Map<number, Record<string, unknown>>,
): void {
  allNodes.push(...nodes);
  for (const node of nodes) {
    if (typeof node?.number !== "number") continue;
    if (graphqlByNumber.has(node.number)) {
      duplicateNumbers.push(node.number);
      gaps.push({
        source: "Pull requests",
        pr: node.number,
        reason: "Duplicate PR in review data",
      });
    }
    graphqlByNumber.set(node.number, node);
  }
}

async function fetchAllGraphqlOpenPrPages(params: {
  readonly client: GitHubEtagClient;
  readonly owner: string;
  readonly repo: string;
  readonly gaps: CoverageGap[];
  readonly graphqlByNumber: Map<number, Record<string, unknown>>;
}): Promise<{
  readonly allNodes: Record<string, unknown>[];
  readonly duplicateNumbers: number[];
  readonly truncated: boolean;
}> {
  const { client, owner, repo, gaps, graphqlByNumber } = params;
  const duplicateNumbers: number[] = [];
  const seenCursors = new Set<string>();
  const allNodes: Record<string, unknown>[] = [];
  let truncated = false;
  let endCursor: string | null = null;

  for (let page = 0; page < MAX_OPEN_PR_PAGES; page += 1) {
    const gql: OpenPrsGraphqlPage = await client.postGraphql<OpenPrsGraphqlPage>(
      GRAPHQL_OPEN_PRS_QUERY,
      { owner, repo, ...(endCursor ? { endCursor } : {}) },
    );
    const prPage = gql?.repository?.pullRequests;
    collectGraphqlPageNodes(prPage?.nodes ?? [], allNodes, duplicateNumbers, gaps, graphqlByNumber);

    if (!prPage?.pageInfo?.hasNextPage) break;
    const rawCursor = prPage.pageInfo.endCursor;
    const nextCursor = typeof rawCursor === "string" && rawCursor !== "" ? rawCursor : null;
    if (!nextCursor || seenCursors.has(nextCursor) || page + 1 === MAX_OPEN_PR_PAGES) {
      truncated = true;
      if (!gaps.length) {
        gaps.push({ source: "Pull requests", reason: "More PRs than this page contains" });
      }
      break;
    }
    seenCursors.add(nextCursor);
    endCursor = nextCursor;
  }
  return { allNodes, duplicateNumbers, truncated };
}

function carryForwardMatchingPrsOnReserve(
  cached: CachedPrGraphqlEntry,
  rawPulls: readonly Record<string, unknown>[],
  gaps: CoverageGap[],
  graphqlByNumber: Map<number, Record<string, unknown>>,
): boolean {
  let matched = 0;
  const localGaps: CoverageGap[] = [];
  for (const pr of rawPulls) {
    if (typeof pr?.number !== "number") continue;
    const node = matchCachedPrNode(cached, pr);
    if (node) {
      graphqlByNumber.set(pr.number, node);
      matched += 1;
      localGaps.push({
        source: "Pull requests",
        pr: pr.number,
        reason: "Review state carried forward during GitHub API budget reserve",
      });
    } else {
      localGaps.push({
        source: "Pull requests",
        pr: pr.number,
        reason: "Review state deferred during GitHub API budget reserve",
      });
    }
  }
  gaps.push(...localGaps);
  if (matched === 0) return false;
  cached.cyclesSinceRefresh = MAX_CYCLES_REUSING_REVIEW_STATE;
  return true;
}

function tryReusePrGraphqlCache(params: {
  readonly cached: CachedPrGraphqlEntry | undefined;
  readonly rawPulls: readonly Record<string, unknown>[];
  readonly allPullsFromCache: boolean;
  readonly reserveBreached: boolean;
  readonly gaps: CoverageGap[];
  readonly graphqlByNumber: Map<number, Record<string, unknown>>;
}): boolean {
  const { cached, rawPulls, allPullsFromCache, reserveBreached, gaps, graphqlByNumber } = params;
  if (!cached) return false;
  if (
    allPullsFromCache &&
    cached.cyclesSinceRefresh < MAX_CYCLES_REUSING_REVIEW_STATE &&
    cachedGraphqlMatchesRawPulls(cached, rawPulls)
  ) {
    applyCachedGraphqlEntry(cached, gaps, graphqlByNumber);
    return true;
  }
  if (!reserveBreached) return false;
  carryForwardMatchingPrsOnReserve(cached, rawPulls, gaps, graphqlByNumber);
  return true;
}

export async function fetchGatedOpenPrsGraphql(params: {
  readonly client: GitHubEtagClient;
  readonly owner: string;
  readonly repo: string;
  readonly rawPulls: readonly Record<string, unknown>[];
  readonly allPullsFromCache: boolean;
  readonly gaps: CoverageGap[];
}): Promise<Map<number, Record<string, unknown>>> {
  const { client, owner, repo, rawPulls, allPullsFromCache, gaps } = params;
  const graphqlByNumber = new Map<number, Record<string, unknown>>();
  if (rawPulls.length === 0 || !client.hasToken || typeof client.postGraphql !== "function") {
    return graphqlByNumber;
  }

  const repoKey = `${owner}/${repo}`;
  const cache = getClientPrCache(client);
  const cached = cache.get(repoKey);
  if (
    tryReusePrGraphqlCache({
      cached,
      rawPulls,
      allPullsFromCache,
      reserveBreached: client.getReserveBreach?.()?.pool === "graphql",
      gaps,
      graphqlByNumber,
    })
  ) {
    return graphqlByNumber;
  }

  try {
    const { allNodes, duplicateNumbers, truncated } = await fetchAllGraphqlOpenPrPages({
      client,
      owner,
      repo,
      gaps,
      graphqlByNumber,
    });
    if (allNodes.some((n) => !rawPulls.some((pr) => pr.number === n?.number))) {
      cache.delete(repoKey);
      gaps.push({ source: "Pull requests", reason: "PR lists changed during collection" });
    } else {
      cache.set(repoKey, {
        byNumber: new Map(graphqlByNumber),
        truncated,
        duplicateNumbers,
        cyclesSinceRefresh: 0,
      });
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    graphqlByNumber.clear();
    if (
      BUDGET_RESERVE_RE.test(msg) &&
      cached &&
      carryForwardMatchingPrsOnReserve(cached, rawPulls, gaps, graphqlByNumber)
    ) {
      return graphqlByNumber;
    }
    cache.delete(repoKey);
  }

  return graphqlByNumber;
}

function isCheckRunsPageIncomplete(
  total: number | undefined,
  totalObserved: number,
  pageCount: number,
  hasNextPage: boolean | undefined,
): boolean {
  if (typeof total === "number") return total > totalObserved;
  return hasNextPage === undefined && pageCount >= CHECK_RUNS_PER_PAGE;
}

export async function fetchPaginatedCheckRuns(
  client: GitHubEtagClient,
  owner: string,
  repo: string,
  sha: string,
  onIncomplete: (reason: string) => void,
): Promise<Record<string, unknown>[]> {
  const basePath = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/${encodeURIComponent(sha)}/check-runs?per_page=${CHECK_RUNS_PER_PAGE}`;
  const runs: Record<string, unknown>[] = [];

  for (let page = 1; page <= MAX_CHECK_RUN_PAGES; page += 1) {
    const route = page === 1 ? basePath : `${basePath}&page=${page}`;
    const res = await client.getJson<{
      total_count?: number;
      check_runs?: Record<string, unknown>[];
    }>(route, { project: slimCheckRunsResponse });
    if (!Array.isArray(res.data?.check_runs)) {
      onIncomplete(`Only ${runs.length} check runs observed`);
      break;
    }
    const pageRuns = res.data.check_runs;
    runs.push(...pageRuns);
    if (res.hasNextPage) {
      if (page === MAX_CHECK_RUN_PAGES) {
        onIncomplete(`Only ${runs.length} check runs observed`);
        break;
      }
      continue;
    }
    if (
      isCheckRunsPageIncomplete(res.data.total_count, runs.length, pageRuns.length, res.hasNextPage)
    ) {
      onIncomplete(`Only ${runs.length} check runs observed`);
    }
    break;
  }

  return runs;
}

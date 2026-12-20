/**
 * Paginated REST + ETag-gated GraphQL helpers for `repo-snapshot-fetcher.ts`.
 * Keeps open PRs (>50) and check-runs (>100) complete while skipping unchanged GraphQL calls.
 */

import type { CoverageGap } from "../../shared/types.ts";
import type { GitHubEtagClient } from "./github-etag-client.ts";
import { slimCheckRunsResponse, slimOpenPulls } from "./github-payload-slim.ts";

const OPEN_PRS_PER_PAGE = 50;
const MAX_OPEN_PR_PAGES = 4;
const CHECK_RUNS_PER_PAGE = 100;
const MAX_CHECK_RUN_PAGES = 3;
const GRAPHQL_REFRESH_MAX_CYCLES = 6;

const GRAPHQL_OPEN_PRS_QUERY = `
query MonitorOpenPrs($owner: String!, $repo: String!, $endCursor: String) {
  repository(owner: $owner, name: $repo) {
    pullRequests(states: OPEN, first: 50, after: $endCursor, orderBy: { field: UPDATED_AT, direction: DESC }) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number
        headRefOid
        mergeable
        reviewDecision
        commits(last: 20) {
          nodes {
            commit {
              oid
              statusCheckRollup {
                state
                contexts(first: 100) {
                  pageInfo { hasNextPage }
                  nodes {
                    __typename
                    ... on StatusContext {
                      context
                      state
                      targetUrl
                    }
                  }
                }
              }
            }
          }
        }
        reviewThreads(first: 100) {
          pageInfo { hasNextPage }
          nodes {
            id
            isResolved
            isOutdated
            path
          }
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

/**
 * Fetch open PRs across up to 4 pages (200 PRs) via conditional ETag REST calls.
 */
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
      res.hasNextPage === true ||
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

/**
 * Fetch paginated GraphQL open PR metadata (`MonitorOpenPrs`), skipping the uncached
 * GraphQL POST when REST `/pulls` returned `304 Not Modified` and cached state is fresh.
 */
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
  if (allPullsFromCache && cached && cached.cyclesSinceRefresh < GRAPHQL_REFRESH_MAX_CYCLES) {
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
    return graphqlByNumber;
  }

  const duplicateNumbers: number[] = [];
  let truncated = false;
  let endCursor: string | null = null;
  const seenCursors = new Set<string>();
  const allNodes: Record<string, unknown>[] = [];

  interface OpenPrsGraphqlPage {
    readonly repository?: {
      readonly pullRequests?: {
        readonly nodes?: Record<string, unknown>[];
        readonly pageInfo?: { readonly hasNextPage?: boolean; readonly endCursor?: string | null };
      };
    };
  }

  try {
    for (let page = 0; page < MAX_OPEN_PR_PAGES; page += 1) {
      const gql: OpenPrsGraphqlPage = await client.postGraphql<OpenPrsGraphqlPage>(
        GRAPHQL_OPEN_PRS_QUERY,
        { owner, repo, ...(endCursor ? { endCursor } : {}) },
      );
      const prPage = gql?.repository?.pullRequests;
      const nodes = prPage?.nodes ?? [];
      allNodes.push(...nodes);

      for (const node of nodes) {
        if (typeof node?.number === "number") {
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

      const hasNext = Boolean(prPage?.pageInfo?.hasNextPage);
      const nextCursor =
        typeof prPage?.pageInfo?.endCursor === "string" && prPage.pageInfo.endCursor !== ""
          ? prPage.pageInfo.endCursor
          : null;
      if (!hasNext) break;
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

    if (allNodes.some((n) => !rawPulls.some((pr) => pr.number === n?.number))) {
      gaps.push({
        source: "Pull requests",
        reason: "PR lists changed during collection",
      });
    } else {
      cache.set(repoKey, {
        byNumber: new Map(graphqlByNumber),
        truncated,
        duplicateNumbers,
        cyclesSinceRefresh: 0,
      });
    }
  } catch {
    graphqlByNumber.clear();
  }

  return graphqlByNumber;
}

/**
 * Fetch commit check-runs across up to 3 pages (300 check runs) via conditional ETag REST calls.
 */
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
    const isArray = Array.isArray(res.data?.check_runs);
    const pageRuns = isArray ? (res.data.check_runs as Record<string, unknown>[]) : [];
    runs.push(...pageRuns);
    const total = res.data?.total_count;

    if (!isArray) {
      onIncomplete(`Only ${runs.length} check runs observed`);
      break;
    }
    if (res.hasNextPage === true) {
      if (page === MAX_CHECK_RUN_PAGES) {
        onIncomplete(`Only ${runs.length} check runs observed`);
        break;
      }
      continue;
    }
    if (
      typeof total === "number"
        ? total > runs.length
        : res.hasNextPage === undefined && pageRuns.length >= CHECK_RUNS_PER_PAGE
    ) {
      onIncomplete(`Only ${runs.length} check runs observed`);
    }
    break;
  }

  return runs;
}

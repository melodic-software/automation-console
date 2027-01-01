import { errorMessage, isPlainObject } from "../../shared/guards.ts";
import {
  extractRawItemLabels,
  projectWorkStatusIssueSignal,
  type RawGraphqlIssueNode,
} from "../../shared/needs-you-extractors.ts";
import { IMPLEMENT_LABEL, type WorkStatusIssueSignal } from "../../shared/needs-you-signals.ts";
import type { CoverageGap, UnattendedMergeDemotion } from "../../shared/types.ts";
import type { GitHubEtagClient } from "./github-etag-client.ts";
import {
  extractUnattendedMergeDemotion,
  type TrustedDemotionActors,
} from "./github-payload-slim.ts";

const MAX_ISSUE_PAGES = 5;
const MAX_ISSUE_LABELS = 100;
const MAX_CYCLES_REUSING_ISSUE_SIGNALS = 12;
const BUDGET_RESERVE_RE = /GitHub API budget reserve:/iu;

interface CachedIssueSignals {
  readonly openReadyIssues: number;
  readonly unattendedMergeDemotions: readonly UnattendedMergeDemotion[];
  readonly workStatusIssues: readonly WorkStatusIssueSignal[];
  readonly gaps: readonly CoverageGap[];
  readonly settingsKey: string;
  cyclesSinceRefresh: number;
}

const issueSignalsCacheByClient = new WeakMap<GitHubEtagClient, Map<string, CachedIssueSignals>>();

function getIssueCache(client: GitHubEtagClient): Map<string, CachedIssueSignals> {
  let map = issueSignalsCacheByClient.get(client);
  if (!map) {
    map = new Map<string, CachedIssueSignals>();
    issueSignalsCacheByClient.set(client, map);
  }
  return map;
}

function buildSettingsKey({
  trustedActors,
  humanGateTokens = [],
}: FetchOpenIssueSignalsOptions): string {
  const actors = [trustedActors?.bots, trustedActors?.humans].map(
    (logins) => logins && [...logins].sort((a, b) => a.localeCompare(b)),
  );
  return JSON.stringify([humanGateTokens, actors]);
}

const GRAPHQL_OPEN_ISSUES_QUERY = `
query MonitorOpenIssues($owner: String!, $repo: String!, $endCursor: String) {
  repository(owner: $owner, name: $repo) {
    issues(states: OPEN, first: 100, after: $endCursor, orderBy: { field: UPDATED_AT, direction: DESC }) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number
        title
        url
        createdAt
        updatedAt
        body
        author { __typename login }
        labels(first: ${MAX_ISSUE_LABELS}) {
          pageInfo { hasNextPage }
          nodes {
            name
            description
          }
        }
        assignees(first: 10) { nodes { login } }
      }
    }
  }
}`;

interface GraphqlPageInfo {
  readonly hasNextPage?: unknown;
  readonly endCursor?: unknown;
}

interface GraphqlIssuesPageResponse {
  readonly repository?: {
    readonly issues?: {
      readonly pageInfo?: GraphqlPageInfo | null;
      readonly nodes?: readonly (RawGraphqlIssueNode | null)[];
    } | null;
  } | null;
}

export interface FetchOpenIssueSignalsOptions {
  readonly trustedActors?: TrustedDemotionActors | undefined;
  readonly humanGateTokens?: readonly string[] | undefined;
  readonly onWarning?: ((message: string) => void) | undefined;
}

export interface OpenIssueSignalsResult {
  readonly openReadyIssues: number;
  readonly unattendedMergeDemotions: readonly UnattendedMergeDemotion[];
  readonly workStatusIssues: readonly WorkStatusIssueSignal[];
}

interface PageWalkState {
  readonly seen: Set<number>;
  readonly reasons: Set<string>;
  readonly demotions: UnattendedMergeDemotion[];
  readonly workStatusIssues: WorkStatusIssueSignal[];
  readonly trustedActors?: TrustedDemotionActors | undefined;
  readonly humanGateTokens: readonly string[];
  readyCount: number;
}

function hasUnreadLabels(node: RawGraphqlIssueNode | null): boolean {
  const pageInfo = isPlainObject(node?.labels) ? node.labels.pageInfo : null;
  return isPlainObject(pageInfo) && pageInfo.hasNextPage === true;
}

function isOrdered(node: RawGraphqlIssueNode | null): boolean {
  return extractRawItemLabels(node?.labels).some(
    (label) => label.name.toLowerCase() === IMPLEMENT_LABEL,
  );
}

function processIssueNodes(
  nodes: readonly (RawGraphqlIssueNode | null)[],
  state: PageWalkState,
): void {
  for (const node of nodes) {
    if (typeof node?.number === "number") {
      if (state.seen.has(node.number)) {
        state.reasons.add("Duplicate issue across pages");
        continue;
      }
      state.seen.add(node.number);
    } else {
      state.reasons.add("Missing issue identity");
    }
    if (hasUnreadLabels(node)) state.reasons.add(`Issue label limit reached (${MAX_ISSUE_LABELS})`);
    if (isOrdered(node)) state.readyCount += 1;
    const projected = projectWorkStatusIssueSignal(node, {
      extraHumanGateTokens: state.humanGateTokens,
      trustedActors: state.trustedActors,
    });
    if (projected) state.workStatusIssues.push(projected);
    const demotion = extractUnattendedMergeDemotion(node, state.trustedActors);
    if (demotion) state.demotions.push(demotion);
  }
}

interface ReuseCachedIssuesInput {
  readonly client: GitHubEtagClient;
  readonly owner: string;
  readonly repo: string;
  readonly cached: CachedIssueSignals | undefined;
  readonly settingsKey: string;
  readonly gaps: CoverageGap[];
}

async function tryReuseCachedIssues(
  input: ReuseCachedIssuesInput,
): Promise<OpenIssueSignalsResult | null> {
  const { client, owner, repo, cached, settingsKey, gaps } = input;
  try {
    const probe = await client.getJson<null>(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues?state=all&sort=updated&direction=desc&per_page=1`,
      { project: () => null },
    );
    if (
      probe.fromCache &&
      cached?.settingsKey === settingsKey &&
      cached.cyclesSinceRefresh < MAX_CYCLES_REUSING_ISSUE_SIGNALS
    ) {
      cached.cyclesSinceRefresh += 1;
      for (const gap of cached.gaps) gaps.push(gap);
      return {
        openReadyIssues: cached.openReadyIssues,
        unattendedMergeDemotions: cached.unattendedMergeDemotions,
        workStatusIssues: cached.workStatusIssues,
      };
    }
  } catch {
    void 0;
  }
  return null;
}

function advanceIssueCursor(
  pageInfo: GraphqlPageInfo | null | undefined,
  page: number,
  cursors: Set<string>,
  reasons: Set<string>,
): string | null {
  const hasNextPage = typeof pageInfo?.hasNextPage === "boolean" && pageInfo.hasNextPage;
  if (!hasNextPage) {
    if (typeof pageInfo?.hasNextPage !== "boolean") {
      reasons.add("Missing issue page information");
    }
    return null;
  }
  const nextCursor =
    typeof pageInfo?.endCursor === "string" && pageInfo.endCursor !== ""
      ? pageInfo.endCursor
      : null;
  if (!nextCursor || cursors.has(nextCursor)) {
    reasons.add("Missing or repeated issue cursor");
    return null;
  }
  if (page + 1 === MAX_ISSUE_PAGES) {
    reasons.add("Issue limit reached (500)");
  }
  cursors.add(nextCursor);
  return nextCursor;
}

async function fetchAllIssuePages(
  client: GitHubEtagClient,
  owner: string,
  repo: string,
  state: PageWalkState,
  onWarning?: (message: string) => void,
): Promise<{ readonly deferredForReserve: boolean }> {
  const cursors = new Set<string>();
  let endCursor: string | null = null;
  if (client.getReserveBreach?.()?.pool === "graphql") return { deferredForReserve: true };
  try {
    for (let page = 0; page < MAX_ISSUE_PAGES; page += 1) {
      const gqlIssues: GraphqlIssuesPageResponse =
        await client.postGraphql<GraphqlIssuesPageResponse>(GRAPHQL_OPEN_ISSUES_QUERY, {
          owner,
          repo,
          endCursor,
        });
      const issues = gqlIssues?.repository?.issues;
      if (!Array.isArray(issues?.nodes)) {
        state.reasons.add("Missing issue page");
        break;
      }
      processIssueNodes(issues.nodes, state);
      const nextCursor = advanceIssueCursor(issues.pageInfo, page, cursors, state.reasons);
      if (!nextCursor) break;
      endCursor = nextCursor;
    }
    return { deferredForReserve: false };
  } catch (error) {
    const msg = errorMessage(error);
    if (BUDGET_RESERVE_RE.test(msg)) return { deferredForReserve: true };
    onWarning?.(`open issues fetch failed: ${msg}`);
    state.reasons.add("Issue request failed");
    return { deferredForReserve: false };
  }
}

const EMPTY_ISSUE_SIGNALS: OpenIssueSignalsResult = Object.freeze({
  openReadyIssues: 0,
  unattendedMergeDemotions: Object.freeze([]),
  workStatusIssues: Object.freeze([]),
});

function reuseCachedOnReserve(
  cached: CachedIssueSignals | undefined,
  settingsKey: string,
  gaps: CoverageGap[],
): OpenIssueSignalsResult | null {
  if (cached?.settingsKey !== settingsKey) return null;
  cached.cyclesSinceRefresh = MAX_CYCLES_REUSING_ISSUE_SIGNALS;
  gaps.push(...cached.gaps, {
    source: "Issues",
    reason: "Issue signals carried forward during GitHub API budget reserve",
  });
  return {
    openReadyIssues: cached.openReadyIssues,
    unattendedMergeDemotions: cached.unattendedMergeDemotions,
    workStatusIssues: cached.workStatusIssues,
  };
}

export async function fetchOpenIssueSignals(
  client: GitHubEtagClient,
  owner: string,
  repo: string,
  gaps: CoverageGap[],
  opts: FetchOpenIssueSignalsOptions = {},
): Promise<OpenIssueSignalsResult> {
  if (!client.hasToken || typeof client.postGraphql !== "function") {
    gaps.push({ source: "Issues", reason: "Issues unavailable without a GitHub token" });
    return EMPTY_ISSUE_SIGNALS;
  }
  const repoKey = `${owner}/${repo}`;
  const settingsKey = buildSettingsKey(opts);
  const cache = getIssueCache(client);
  const cached = cache.get(repoKey);
  const reused = await tryReuseCachedIssues({ client, owner, repo, cached, settingsKey, gaps });
  if (reused) return reused;

  const state: PageWalkState = {
    seen: new Set<number>(),
    reasons: new Set<string>(),
    demotions: [],
    workStatusIssues: [],
    trustedActors: opts.trustedActors,
    humanGateTokens: opts.humanGateTokens ?? [],
    readyCount: 0,
  };
  const { deferredForReserve } = await fetchAllIssuePages(
    client,
    owner,
    repo,
    state,
    opts.onWarning,
  );
  if (deferredForReserve) {
    const carried = reuseCachedOnReserve(cached, settingsKey, gaps);
    if (carried) return carried;
    gaps.push({ source: "Issues", reason: "Deferred for GitHub API budget reserve" });
    return EMPTY_ISSUE_SIGNALS;
  }

  const issueGaps: CoverageGap[] = [];
  for (const reason of state.reasons) {
    const entry = { source: "Issues", reason: `${reason} · ${state.seen.size} issues read` };
    issueGaps.push(entry);
    gaps.push(entry);
  }
  const frozenDemotions = Object.freeze(state.demotions);
  const frozenIssues = Object.freeze(state.workStatusIssues);
  if (state.reasons.has("Issue request failed")) {
    cache.delete(repoKey);
  } else {
    cache.set(repoKey, {
      openReadyIssues: state.readyCount,
      unattendedMergeDemotions: frozenDemotions,
      workStatusIssues: frozenIssues,
      gaps: Object.freeze(issueGaps),
      settingsKey,
      cyclesSinceRefresh: 0,
    });
  }
  return {
    openReadyIssues: state.readyCount,
    unattendedMergeDemotions: frozenDemotions,
    workStatusIssues: frozenIssues,
  };
}

import type { CoverageGap, RepoOwnerType, UnattendedMergeDemotion } from "../../shared/types.ts";
import type { GitHubEtagClient } from "./github-etag-client.ts";
import {
  extractUnattendedMergeDemotion,
  type TrustedDemotionActors,
} from "./github-payload-slim.ts";

const MAX_READY_ISSUE_PAGES = 5;
const MAX_CYCLES_REUSING_ISSUE_SIGNALS = 6;

interface CachedIssueSignals {
  readonly openReadyIssues: number;
  readonly unattendedMergeDemotions: readonly UnattendedMergeDemotion[];
  readonly gaps: readonly CoverageGap[];
  readonly statusField: string;
  readonly supportsIssueFields: boolean;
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

const GRAPHQL_OPEN_READY_ISSUES_QUERY = `
query MonitorOpenReadyIssues($owner: String!, $repo: String!, $endCursor: String) {
  repository(owner: $owner, name: $repo) {
    issues(states: OPEN, first: 100, after: $endCursor, orderBy: { field: UPDATED_AT, direction: DESC }) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number
        title
        url
        createdAt
        body
        author { __typename login }
        issueFieldValues(first: 10) {
          pageInfo { hasNextPage }
          nodes {
            ... on IssueFieldSingleSelectValue {
              name
              field { ... on IssueFieldSingleSelect { name } }
            }
          }
        }
      }
    }
  }
}`;

const GRAPHQL_OPEN_ISSUES_WITHOUT_FIELDS_QUERY = `
query MonitorOpenIssuesBasic($owner: String!, $repo: String!, $endCursor: String) {
  repository(owner: $owner, name: $repo) {
    issues(states: OPEN, first: 100, after: $endCursor, orderBy: { field: UPDATED_AT, direction: DESC }) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number
        title
        url
        createdAt
        body
        author { __typename login }
      }
    }
  }
}`;

interface GraphqlIssuesPageResponse {
  readonly repository?: {
    readonly issues?: {
      readonly pageInfo?: {
        readonly hasNextPage?: unknown;
        readonly endCursor?: unknown;
      } | null;
      readonly nodes?: readonly (GraphqlIssueNode | null)[];
    } | null;
  } | null;
}

export interface FetchOpenIssueSignalsOptions {
  readonly statusField?: string | undefined;
  readonly trustedActors?: TrustedDemotionActors | undefined;
  readonly ownerType?: RepoOwnerType | "unknown" | undefined;
  readonly supportsIssueFields?: boolean | undefined;
  readonly onWarning?: ((message: string) => void) | undefined;
}

export async function fetchOpenIssueSignals(
  client: GitHubEtagClient,
  owner: string,
  repo: string,
  gaps: CoverageGap[],
  opts: FetchOpenIssueSignalsOptions = {},
): Promise<{
  readonly openReadyIssues: number;
  readonly unattendedMergeDemotions: readonly UnattendedMergeDemotion[];
}> {
  const onWarning = opts.onWarning;
  const statusField = opts.statusField ?? "Work status";
  const supportsIssueFields = opts.supportsIssueFields ?? opts.ownerType !== "User";
  const reasons = new Set<string>();
  if (!client.hasToken || typeof client.postGraphql !== "function") {
    if (supportsIssueFields) {
      gaps.push({ source: "Issues", reason: "Issue fields unavailable" });
    }
    return { openReadyIssues: 0, unattendedMergeDemotions: Object.freeze([]) };
  }
  const repoKey = `${owner}/${repo}`;
  const cache = getIssueCache(client);
  const cached = cache.get(repoKey);
  try {
    const probe = await client.getJson<null>(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues?state=all&sort=updated&direction=desc&per_page=1`,
      { project: () => null },
    );
    if (
      probe.fromCache &&
      cached?.statusField === statusField &&
      cached.supportsIssueFields === supportsIssueFields &&
      cached.cyclesSinceRefresh < MAX_CYCLES_REUSING_ISSUE_SIGNALS
    ) {
      cached.cyclesSinceRefresh += 1;
      for (const gap of cached.gaps) gaps.push(gap);
      return {
        openReadyIssues: cached.openReadyIssues,
        unattendedMergeDemotions: cached.unattendedMergeDemotions,
      };
    }
  } catch {
    void 0;
  }
  let count = 0;
  const seen = new Set<number>();
  const cursors = new Set<string>();
  const demotions: UnattendedMergeDemotion[] = [];
  let endCursor: string | null = null;
  try {
    const gqlQuery = supportsIssueFields
      ? GRAPHQL_OPEN_READY_ISSUES_QUERY
      : GRAPHQL_OPEN_ISSUES_WITHOUT_FIELDS_QUERY;
    for (let page = 0; page < MAX_READY_ISSUE_PAGES; page += 1) {
      const gqlIssues: GraphqlIssuesPageResponse =
        await client.postGraphql<GraphqlIssuesPageResponse>(gqlQuery, {
          owner,
          repo,
          endCursor,
        });
      const issues = gqlIssues?.repository?.issues;
      const nodes = issues?.nodes;
      if (!Array.isArray(nodes)) {
        reasons.add("Missing issue page");
        break;
      }
      for (const node of nodes) {
        if (typeof node?.number === "number") {
          if (seen.has(node.number)) {
            reasons.add("Duplicate issue across pages");
            continue;
          }
          seen.add(node.number);
        } else reasons.add("Missing issue identity");
        if (supportsIssueFields) {
          const fields = node?.issueFieldValues;
          if (!Array.isArray(fields?.nodes)) reasons.add("Issue fields unavailable");
          else if (
            typeof fields.pageInfo?.hasNextPage === "boolean"
              ? fields.pageInfo.hasNextPage
              : fields.nodes.length >= 10
          )
            reasons.add("Only the first 10 issue fields were read");
          if (isGraphqlIssueAgentReady(node, statusField)) count += 1;
        }
        const demotion = extractUnattendedMergeDemotion(node, opts.trustedActors);
        if (demotion) demotions.push(demotion);
      }
      const pageInfo = issues?.pageInfo;
      const hasNextPage = typeof pageInfo?.hasNextPage === "boolean" && pageInfo.hasNextPage;
      const nextCursor =
        typeof pageInfo?.endCursor === "string" && pageInfo.endCursor !== ""
          ? pageInfo.endCursor
          : null;
      if (!hasNextPage) {
        if (typeof pageInfo?.hasNextPage !== "boolean")
          reasons.add("Missing issue page information");
        break;
      }
      if (!nextCursor || cursors.has(nextCursor)) {
        reasons.add("Missing or repeated issue cursor");
        break;
      }
      if (page + 1 === MAX_READY_ISSUE_PAGES) reasons.add("Issue limit reached (500)");
      cursors.add(nextCursor);
      endCursor = nextCursor;
    }
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    onWarning?.(`agent-ready issues fetch failed: ${msg}`);
    reasons.add("Issue request failed");
  }
  const issueGaps: CoverageGap[] = [];
  for (const reason of reasons) {
    const entry = {
      source: "Issues",
      reason: `${reason} · ${seen.size} issues read`,
    };
    issueGaps.push(entry);
    gaps.push(entry);
  }
  const frozenDemotions = Object.freeze(demotions);
  if (!reasons.has("Issue request failed")) {
    cache.set(repoKey, {
      openReadyIssues: count,
      unattendedMergeDemotions: frozenDemotions,
      gaps: Object.freeze(issueGaps),
      statusField,
      supportsIssueFields,
      cyclesSinceRefresh: 0,
    });
  }
  return {
    openReadyIssues: count,
    unattendedMergeDemotions: frozenDemotions,
  };
}

interface GraphqlIssueNode {
  readonly number?: unknown;
  readonly title?: unknown;
  readonly url?: unknown;
  readonly createdAt?: unknown;
  readonly body?: unknown;
  readonly author?: { readonly __typename?: unknown; readonly login?: unknown } | null;
  readonly issueFieldValues?: {
    readonly nodes?: readonly ({
      readonly name?: unknown;
      readonly field?: { readonly name?: unknown } | null;
    } | null)[];
  } | null;
}

function isGraphqlIssueAgentReady(node: GraphqlIssueNode | null, statusField: string): boolean {
  if (!node || typeof node !== "object") return false;
  const wantedField = statusField.trim().toLowerCase() || "work status";
  const fields = node.issueFieldValues?.nodes ?? [];
  for (const fieldVal of fields) {
    const fieldName =
      typeof fieldVal?.field?.name === "string" ? fieldVal.field.name.trim().toLowerCase() : "";
    const optionName = typeof fieldVal?.name === "string" ? fieldVal.name.trim().toLowerCase() : "";
    if (fieldName === wantedField && optionName === "agent-ready") {
      return true;
    }
  }
  return false;
}

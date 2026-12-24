import { errorMessage } from "../../shared/guards.ts";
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

interface GraphqlPageInfo {
  readonly hasNextPage?: unknown;
  readonly endCursor?: unknown;
}

interface GraphqlIssuesPageResponse {
  readonly repository?: {
    readonly issues?: {
      readonly pageInfo?: GraphqlPageInfo | null;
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

interface IssueReadScope {
  readonly client: GitHubEtagClient;
  readonly owner: string;
  readonly repo: string;
  readonly statusField: string;
  readonly supportsIssueFields: boolean;
  readonly trustedActors: TrustedDemotionActors | undefined;
}

interface IssueTally {
  openReadyIssues: number;
  readonly seen: Set<number>;
  readonly demotions: UnattendedMergeDemotion[];
  readonly reasons: Set<string>;
}

interface OpenIssueSignals {
  readonly openReadyIssues: number;
  readonly unattendedMergeDemotions: readonly UnattendedMergeDemotion[];
}

const ISSUE_REQUEST_FAILED = "Issue request failed";

async function isIssueListUnchanged({ client, owner, repo }: IssueReadScope): Promise<boolean> {
  try {
    const probe = await client.getJson<null>(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues?state=all&sort=updated&direction=desc&per_page=1`,
      { project: () => null },
    );
    return probe.fromCache;
  } catch {
    return false;
  }
}

function isReusable(cached: CachedIssueSignals, scope: IssueReadScope): boolean {
  return (
    cached.statusField === scope.statusField &&
    cached.supportsIssueFields === scope.supportsIssueFields &&
    cached.cyclesSinceRefresh < MAX_CYCLES_REUSING_ISSUE_SIGNALS
  );
}

function isNewIssue(node: GraphqlIssueNode | null, { seen, reasons }: IssueTally): boolean {
  if (typeof node?.number !== "number") {
    reasons.add("Missing issue identity");
    return true;
  }
  if (seen.has(node.number)) {
    reasons.add("Duplicate issue across pages");
    return false;
  }
  seen.add(node.number);
  return true;
}

function hasUnreadFields(fields: GraphqlIssueFields, readCount: number): boolean {
  const hasNextPage = fields.pageInfo?.hasNextPage;
  return typeof hasNextPage === "boolean" ? hasNextPage : readCount >= 10;
}

function tallyIssueFields(
  node: GraphqlIssueNode | null,
  statusField: string,
  tally: IssueTally,
): void {
  const fields = node?.issueFieldValues;
  if (!Array.isArray(fields?.nodes)) {
    tally.reasons.add("Issue fields unavailable");
  } else if (hasUnreadFields(fields, fields.nodes.length)) {
    tally.reasons.add("Only the first 10 issue fields were read");
  }
  if (isGraphqlIssueAgentReady(node, statusField)) tally.openReadyIssues += 1;
}

function tallyIssue(node: GraphqlIssueNode | null, scope: IssueReadScope, tally: IssueTally): void {
  if (!isNewIssue(node, tally)) return;
  if (scope.supportsIssueFields) tallyIssueFields(node, scope.statusField, tally);
  const demotion = extractUnattendedMergeDemotion(node, scope.trustedActors);
  if (demotion) tally.demotions.push(demotion);
}

function readNextCursor(
  pageInfo: GraphqlPageInfo | null | undefined,
  usedCursors: ReadonlySet<string>,
  reasons: Set<string>,
): string | null {
  if (typeof pageInfo?.hasNextPage !== "boolean") {
    reasons.add("Missing issue page information");
    return null;
  }
  if (!pageInfo.hasNextPage) return null;
  const { endCursor } = pageInfo;
  if (typeof endCursor !== "string" || endCursor === "" || usedCursors.has(endCursor)) {
    reasons.add("Missing or repeated issue cursor");
    return null;
  }
  return endCursor;
}

async function tallyIssuePages(scope: IssueReadScope, tally: IssueTally): Promise<void> {
  const { client, owner, repo } = scope;
  const query = scope.supportsIssueFields
    ? GRAPHQL_OPEN_READY_ISSUES_QUERY
    : GRAPHQL_OPEN_ISSUES_WITHOUT_FIELDS_QUERY;
  const usedCursors = new Set<string>();
  let endCursor: string | null = null;
  for (let page = 0; page < MAX_READY_ISSUE_PAGES; page += 1) {
    const response: GraphqlIssuesPageResponse = await client.postGraphql<GraphqlIssuesPageResponse>(
      query,
      { owner, repo, endCursor },
    );
    const issues = response?.repository?.issues;
    if (!Array.isArray(issues?.nodes)) {
      tally.reasons.add("Missing issue page");
      return;
    }
    for (const node of issues.nodes) tallyIssue(node, scope, tally);
    endCursor = readNextCursor(issues.pageInfo, usedCursors, tally.reasons);
    if (endCursor === null) return;
    usedCursors.add(endCursor);
  }
  tally.reasons.add("Issue limit reached (500)");
}

export async function fetchOpenIssueSignals(
  client: GitHubEtagClient,
  owner: string,
  repo: string,
  gaps: CoverageGap[],
  opts: FetchOpenIssueSignalsOptions = {},
): Promise<OpenIssueSignals> {
  const statusField = opts.statusField ?? "Work status";
  const supportsIssueFields = opts.supportsIssueFields ?? opts.ownerType !== "User";
  if (!client.hasToken || typeof client.postGraphql !== "function") {
    if (supportsIssueFields) {
      gaps.push({ source: "Issues", reason: "Issue fields unavailable" });
    }
    return { openReadyIssues: 0, unattendedMergeDemotions: Object.freeze([]) };
  }
  const { trustedActors } = opts;
  const scope = { client, owner, repo, statusField, supportsIssueFields, trustedActors };
  const repoKey = `${owner}/${repo}`;
  const cache = getIssueCache(client);
  const cached = cache.get(repoKey);
  const isUnchanged = await isIssueListUnchanged(scope);
  if (isUnchanged && cached && isReusable(cached, scope)) {
    cached.cyclesSinceRefresh += 1;
    gaps.push(...cached.gaps);
    return {
      openReadyIssues: cached.openReadyIssues,
      unattendedMergeDemotions: cached.unattendedMergeDemotions,
    };
  }

  const tally: IssueTally = {
    openReadyIssues: 0,
    seen: new Set(),
    demotions: [],
    reasons: new Set(),
  };
  try {
    await tallyIssuePages(scope, tally);
  } catch (error) {
    opts.onWarning?.(`agent-ready issues fetch failed: ${errorMessage(error)}`);
    tally.reasons.add(ISSUE_REQUEST_FAILED);
  }
  const issueGaps = [...tally.reasons].map((reason) => ({
    source: "Issues",
    reason: `${reason} · ${tally.seen.size} issues read`,
  }));
  gaps.push(...issueGaps);
  const signals: OpenIssueSignals = {
    openReadyIssues: tally.openReadyIssues,
    unattendedMergeDemotions: Object.freeze(tally.demotions),
  };
  if (!tally.reasons.has(ISSUE_REQUEST_FAILED)) {
    cache.set(repoKey, {
      ...signals,
      gaps: Object.freeze(issueGaps),
      statusField,
      supportsIssueFields,
      cyclesSinceRefresh: 0,
    });
  }
  return signals;
}

interface GraphqlIssueFields {
  readonly pageInfo?: GraphqlPageInfo | null;
  readonly nodes?: readonly ({
    readonly name?: unknown;
    readonly field?: { readonly name?: unknown } | null;
  } | null)[];
}

interface GraphqlIssueNode {
  readonly number?: unknown;
  readonly title?: unknown;
  readonly url?: unknown;
  readonly createdAt?: unknown;
  readonly body?: unknown;
  readonly author?: { readonly __typename?: unknown; readonly login?: unknown } | null;
  readonly issueFieldValues?: GraphqlIssueFields | null;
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

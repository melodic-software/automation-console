import type { HilExecFileImpl } from "../hil-validators.ts";
import { isPlainObject, tryParseJson } from "../terminal-shared.ts";
import {
  extractFallbackPreviewUrls,
  type GitHubPreviewUrls,
  hasRawFallbackPreviewUrl,
} from "./github-preview-fallback.ts";
import {
  type GitHubPreviewDeployment,
  hasRawPreviewMarker,
  parsePreviewMarkersFromRawEntity,
} from "./github-preview-markers.ts";
import type { EntityActivityItem } from "./hil-issue-actions.ts";

export {
  type GitHubPreviewDeployment,
  type GitHubPreviewUrls,
  hasRawFallbackPreviewUrl,
  hasRawPreviewMarker,
};

const GH_SUB_ISSUES_TIMEOUT_MS = 15_000;
const MAX_SUB_ISSUES_PAGES = 5;
const GRAPHQL_PR_PREVIEW_QUERY = `
query FetchPrPreviewMarkers($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      body
      author { __typename login }
      authorAssociation
      comments(last: 100) {
        nodes { body createdAt authorAssociation author { __typename login } }
      }
      reviews(last: 100) {
        nodes { body submittedAt authorAssociation author { __typename login } }
      }
    }
  }
}`;
const GRAPHQL_ISSUE_PREVIEW_QUERY = `
query FetchIssuePreviewMarkers($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    issue(number: $number) {
      body
      author { __typename login }
      authorAssociation
      comments(last: 100) {
        nodes { body createdAt authorAssociation author { __typename login } }
      }
    }
  }
}`;

/** Normalized child sub-issue linked to a parent issue via GitHub Sub-Issues GraphQL. */
export interface GitHubSubIssueItem {
  readonly number: number;
  readonly title: string;
  readonly state: string;
  readonly url: string;
  readonly repository: string;
}

const GRAPHQL_SUB_ISSUES_QUERY = `
query ListSubIssues($owner: String!, $repo: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $repo) {
    issue(number: $number) {
      subIssues(first: 100, after: $after) {
        nodes {
          number
          title
          state
          url
          repository { nameWithOwner }
        }
        pageInfo {
          hasNextPage
          endCursor
        }
      }
    }
  }
}`;

interface SubIssuesPage {
  readonly nodes: readonly unknown[];
  readonly hasNextPage: boolean;
  readonly endCursor: string | null;
}

function toSubIssueItem(node: unknown, fallbackRepo: string): GitHubSubIssueItem | null {
  if (!isPlainObject(node) || typeof node.number !== "number") return null;
  const repoObj = isPlainObject(node.repository) ? node.repository : null;
  const repoName =
    typeof repoObj?.nameWithOwner === "string" && repoObj.nameWithOwner.trim()
      ? repoObj.nameWithOwner.trim()
      : fallbackRepo;
  return Object.freeze({
    number: node.number,
    title: String(node.title ?? `#${node.number}`),
    state: String(node.state ?? "OPEN").toUpperCase(),
    url: String(node.url ?? ""),
    repository: repoName,
  });
}

function extractSubIssuesPage(parsed: unknown): SubIssuesPage {
  const empty: SubIssuesPage = { nodes: [], hasNextPage: false, endCursor: null };
  if (!isPlainObject(parsed)) return empty;
  const data = isPlainObject(parsed.data) ? parsed.data : null;
  const repoNode = data && isPlainObject(data.repository) ? data.repository : null;
  const issueNode = repoNode && isPlainObject(repoNode.issue) ? repoNode.issue : null;
  const subNode = issueNode && isPlainObject(issueNode.subIssues) ? issueNode.subIssues : null;
  if (!subNode) return empty;
  const pageInfo = isPlainObject(subNode.pageInfo) ? subNode.pageInfo : null;
  const endCursor =
    typeof pageInfo?.endCursor === "string" && pageInfo.endCursor.length > 0
      ? pageInfo.endCursor
      : null;
  const hasNext =
    typeof pageInfo?.hasNextPage === "boolean" && pageInfo.hasNextPage && endCursor !== null;
  return {
    nodes: Array.isArray(subNode.nodes) ? subNode.nodes : [],
    hasNextPage: hasNext,
    endCursor,
  };
}

async function fetchSubIssuesPage(params: {
  readonly owner: string;
  readonly repo: string;
  readonly issueNumber: number;
  readonly after: string | null;
  readonly execImpl: HilExecFileImpl;
}): Promise<SubIssuesPage | null> {
  const args = [
    "api",
    "graphql",
    "-f",
    `query=${GRAPHQL_SUB_ISSUES_QUERY}`,
    "-f",
    `owner=${params.owner}`,
    "-f",
    `repo=${params.repo}`,
    "-F",
    `number=${params.issueNumber}`,
  ];
  if (params.after !== null) args.push("-f", `after=${params.after}`);
  const res = await params.execImpl("gh", args, {
    shell: false,
    timeout: GH_SUB_ISSUES_TIMEOUT_MS,
  });
  const parsed = tryParseJson(res?.stdout ?? "{}");
  return parsed.ok ? extractSubIssuesPage(parsed.value) : null;
}

function extractGraphqlNodes(container: unknown): readonly unknown[] {
  if (!isPlainObject(container) || !Array.isArray(container.nodes)) return [];
  return container.nodes;
}

function normalizeGraphqlPreviewEntity(
  kind: "pull_request" | "issue",
  parsed: unknown,
): Record<string, unknown> | null {
  if (!isPlainObject(parsed)) return null;
  const data = isPlainObject(parsed.data) ? parsed.data : null;
  const repoNode = data && isPlainObject(data.repository) ? data.repository : null;
  const field = kind === "pull_request" ? "pullRequest" : "issue";
  const node = repoNode && isPlainObject(repoNode[field]) ? repoNode[field] : null;
  if (!node) return null;
  return {
    body: typeof node.body === "string" ? node.body : "",
    author: node.author,
    authorAssociation: node.authorAssociation,
    comments: extractGraphqlNodes(node.comments),
    ...(kind === "pull_request" ? { reviews: extractGraphqlNodes(node.reviews) } : {}),
  };
}

/** Fail-soft GraphQL fetch returning comments/reviews with authoritative actor `__typename`. */
export async function fetchGitHubPreviewSourceViaGh(
  kind: "pull_request" | "issue",
  repository: string,
  num: number,
  execImpl: HilExecFileImpl,
): Promise<Record<string, unknown> | null> {
  const [owner, repo] = repository.split("/");
  if (!owner || !repo || !Number.isSafeInteger(num) || num <= 0) return null;
  const query = kind === "pull_request" ? GRAPHQL_PR_PREVIEW_QUERY : GRAPHQL_ISSUE_PREVIEW_QUERY;
  try {
    const res = await execImpl(
      "gh",
      [
        "api",
        "graphql",
        "-f",
        `query=${query}`,
        "-f",
        `owner=${owner}`,
        "-f",
        `repo=${repo}`,
        "-F",
        `number=${num}`,
      ],
      { shell: false, timeout: GH_SUB_ISSUES_TIMEOUT_MS },
    );
    const parsed = tryParseJson(res?.stdout ?? "{}");
    return parsed.ok ? normalizeGraphqlPreviewEntity(kind, parsed.value) : null;
  } catch {
    return null;
  }
}

function mergePreviewDeployments(
  primary: readonly GitHubPreviewDeployment[],
  secondary: readonly GitHubPreviewDeployment[],
): readonly GitHubPreviewDeployment[] {
  if (secondary.length === 0) return primary;
  if (primary.length === 0) return secondary;
  const seen = new Set(primary.map((item) => `${item.provider}:${item.url}`));
  const merged = [...primary];
  for (const item of secondary) {
    const key = `${item.provider}:${item.url}`;
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(item);
    }
  }
  return Object.freeze(merged);
}

function mergeFallbackPreviewUrls(
  primary: GitHubPreviewUrls | undefined,
  secondary: GitHubPreviewUrls | undefined,
): GitHubPreviewUrls | undefined {
  if (!primary) return secondary;
  if (!secondary) return primary;
  const hosted = primary.hosted ?? secondary.hosted;
  const hostedTrusted = primary.hosted ? primary.hostedTrusted : secondary.hostedTrusted;
  const hostedEmbeddable = primary.hosted ? primary.hostedEmbeddable : secondary.hostedEmbeddable;
  const tunnel = primary.tunnel ?? secondary.tunnel;
  const tunnelTrusted = primary.tunnel ? primary.tunnelTrusted : secondary.tunnelTrusted;
  const tunnelEmbeddable = primary.tunnel ? primary.tunnelEmbeddable : secondary.tunnelEmbeddable;
  const local = primary.local ?? secondary.local;
  const localTrusted = primary.local ? primary.localTrusted : secondary.localTrusted;
  const localEmbeddable = primary.local ? primary.localEmbeddable : secondary.localEmbeddable;
  return Object.freeze({
    ...(hosted ? { hosted, hostedTrusted, hostedEmbeddable } : {}),
    ...(tunnel ? { tunnel, tunnelTrusted, tunnelEmbeddable } : {}),
    ...(local ? { local, localTrusted, localEmbeddable } : {}),
  });
}

export function extractEntityOptionals(
  raw: Record<string, unknown>,
  activity: readonly EntityActivityItem[],
  subIssues: readonly GitHubSubIssueItem[],
  previewSource?: Record<string, unknown> | null,
) {
  const author =
    isPlainObject(raw.author) && typeof raw.author.login === "string"
      ? raw.author.login
      : undefined;
  const previews = previewSource
    ? mergePreviewDeployments(
        parsePreviewMarkersFromRawEntity(previewSource, activity),
        parsePreviewMarkersFromRawEntity(raw, activity),
      )
    : parsePreviewMarkersFromRawEntity(raw, activity);
  const previewUrls = previewSource
    ? mergeFallbackPreviewUrls(
        extractFallbackPreviewUrls(previewSource, activity),
        extractFallbackPreviewUrls(raw, activity),
      )
    : extractFallbackPreviewUrls(raw, activity);
  return {
    ...(author ? { author } : {}),
    ...(typeof raw.createdAt === "string" ? { createdAt: raw.createdAt } : {}),
    ...(typeof raw.updatedAt === "string" ? { updatedAt: raw.updatedAt } : {}),
    ...(activity.length > 0 ? { activity } : {}),
    ...(Array.isArray(raw.statusCheckRollup)
      ? { checks: raw.statusCheckRollup.filter(isPlainObject) }
      : {}),
    ...(Array.isArray(raw.files) ? { diffFiles: raw.files.filter(isPlainObject) } : {}),
    ...(subIssues.length > 0 ? { subIssues } : {}),
    ...(previews.length > 0 ? { previews } : {}),
    ...(previewUrls ? { previewUrls } : {}),
  };
}

/** Fail-soft paginated fetch of GitHub Sub-Issues for an issue via GraphQL (`shell: false`). */
export async function fetchGitHubSubIssuesViaGh(
  repository: string,
  issueNumber: number,
  execImpl: HilExecFileImpl,
): Promise<readonly GitHubSubIssueItem[]> {
  const [owner, repo] = repository.split("/");
  if (!owner || !repo || !Number.isSafeInteger(issueNumber) || issueNumber <= 0) {
    return Object.freeze([]);
  }
  const out: GitHubSubIssueItem[] = [];
  let after: string | null = null;
  try {
    for (let page = 0; page < MAX_SUB_ISSUES_PAGES; page += 1) {
      const result = await fetchSubIssuesPage({ owner, repo, issueNumber, after, execImpl });
      if (!result) break;
      for (const node of result.nodes) {
        const item = toSubIssueItem(node, repository);
        if (item) out.push(item);
      }
      if (!result.hasNextPage || !result.endCursor) break;
      after = result.endCursor;
    }
    return Object.freeze(out);
  } catch {
    return Object.freeze(out);
  }
}

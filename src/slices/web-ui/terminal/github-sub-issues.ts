import type { HilExecFileImpl } from "../hil-validators.ts";
import { isPlainObject } from "../terminal-shared.ts";
import { ENTITY_PAGE_SIZE, type EntityTarget, readEntityNode } from "./entity-read.ts";

const MAX_SUB_ISSUES_PAGES = 5;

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
      subIssues(first: ${ENTITY_PAGE_SIZE}, after: $after) {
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

function extractSubIssuesPage(issueNode: Record<string, unknown>): SubIssuesPage {
  const empty: SubIssuesPage = { nodes: [], hasNextPage: false, endCursor: null };
  const subNode = isPlainObject(issueNode.subIssues) ? issueNode.subIssues : null;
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

export async function fetchSubIssues(
  target: EntityTarget,
  execImpl: HilExecFileImpl,
): Promise<readonly GitHubSubIssueItem[]> {
  if (target.kind !== "issue") return [];
  const out: GitHubSubIssueItem[] = [];
  let after: string | null = null;
  try {
    for (let page = 0; page < MAX_SUB_ISSUES_PAGES; page += 1) {
      const issue = await readEntityNode(target, GRAPHQL_SUB_ISSUES_QUERY, execImpl, after);
      if (!issue) break;
      const result = extractSubIssuesPage(issue);
      for (const node of result.nodes) {
        const item = toSubIssueItem(node, target.repository);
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

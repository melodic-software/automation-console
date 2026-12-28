import type { HilExecFileImpl } from "../hil-validators.ts";
import { isPlainObject } from "../terminal-shared.ts";
import { ENTITY_PAGE_SIZE, type EntityTarget, readEntityNode } from "./entity-read.ts";
import { fetchActiveRuns } from "./sub-issue-runs.ts";
import {
  type ActiveRun,
  computeDependencyStatus,
  type DependencyEdge,
  type DependencyStatus,
  hasActiveRun,
} from "./sub-issue-status.ts";

const MAX_SUB_ISSUES_PAGES = 5;
const MAX_DEPENDENCY_EDGES = 20;
const MAX_SUB_ISSUE_LABELS = 20;
const SESSION_OWNED_LABEL = "session-owned";
const EDGE_FIELDS = "totalCount nodes { number state repository { nameWithOwner } }";

/** Normalized child sub-issue linked to a parent issue via GitHub Sub-Issues GraphQL. */
export interface GitHubSubIssueItem {
  readonly number: number;
  readonly title: string;
  readonly state: string;
  readonly url: string;
  readonly repository: string;
  readonly blockedBy: readonly DependencyEdge[];
  readonly blocking: readonly DependencyEdge[];
  readonly dependencyStatus: DependencyStatus;
}

/** A parsed child node awaiting run correlation before its status can be computed. */
interface SubIssueDraft extends Omit<GitHubSubIssueItem, "dependencyStatus"> {
  readonly blockersTruncated: boolean;
  readonly sessionOwned: boolean;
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
          blockedBy(first: ${MAX_DEPENDENCY_EDGES}) { ${EDGE_FIELDS} }
          blocking(first: ${MAX_DEPENDENCY_EDGES}) { ${EDGE_FIELDS} }
          labels(first: ${MAX_SUB_ISSUE_LABELS}) { nodes { name } }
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

function repositoryOf(node: Record<string, unknown>, fallbackRepo: string): string {
  const repoObj = isPlainObject(node.repository) ? node.repository : null;
  const name = typeof repoObj?.nameWithOwner === "string" ? repoObj.nameWithOwner.trim() : "";
  return name || fallbackRepo;
}

function connectionNodes(connection: unknown): readonly Record<string, unknown>[] {
  if (!isPlainObject(connection) || !Array.isArray(connection.nodes)) return [];
  return connection.nodes.filter(isPlainObject);
}

function toEdges(connection: unknown, fallbackRepo: string): readonly DependencyEdge[] {
  return connectionNodes(connection).flatMap((node) =>
    typeof node.number === "number"
      ? [
          Object.freeze({
            number: node.number,
            state: String(node.state ?? "OPEN").toUpperCase(),
            repository: repositoryOf(node, fallbackRepo),
          }),
        ]
      : [],
  );
}

function isTruncated(connection: unknown): boolean {
  if (!isPlainObject(connection) || typeof connection.totalCount !== "number") return false;
  return connection.totalCount > connectionNodes(connection).length;
}

function toSubIssueDraft(node: unknown, fallbackRepo: string): SubIssueDraft | null {
  if (!isPlainObject(node) || typeof node.number !== "number") return null;
  const repository = repositoryOf(node, fallbackRepo);
  return {
    number: node.number,
    title: String(node.title ?? `#${node.number}`),
    state: String(node.state ?? "OPEN").toUpperCase(),
    url: String(node.url ?? ""),
    repository,
    blockedBy: Object.freeze(toEdges(node.blockedBy, repository)),
    blocking: Object.freeze(toEdges(node.blocking, repository)),
    blockersTruncated: isTruncated(node.blockedBy),
    sessionOwned: connectionNodes(node.labels).some(
      (label) => String(label.name).toLowerCase() === SESSION_OWNED_LABEL,
    ),
  };
}

function toSubIssueItem(draft: SubIssueDraft, runs: readonly ActiveRun[]): GitHubSubIssueItem {
  const { blockersTruncated, sessionOwned, ...item } = draft;
  const dependencyStatus = computeDependencyStatus({
    ...item,
    blockersTruncated,
    sessionOwned,
    running: hasActiveRun(runs, item),
  });
  return Object.freeze({ ...item, dependencyStatus });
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

async function readSubIssueDrafts(
  target: EntityTarget,
  execImpl: HilExecFileImpl,
): Promise<readonly SubIssueDraft[]> {
  const out: SubIssueDraft[] = [];
  let after: string | null = null;
  try {
    for (let page = 0; page < MAX_SUB_ISSUES_PAGES; page += 1) {
      const issue = await readEntityNode(target, GRAPHQL_SUB_ISSUES_QUERY, execImpl, after);
      if (!issue) break;
      const result = extractSubIssuesPage(issue);
      for (const node of result.nodes) {
        const draft = toSubIssueDraft(node, target.repository);
        if (draft) out.push(draft);
      }
      if (!result.hasNextPage || !result.endCursor) break;
      after = result.endCursor;
    }
    return out;
  } catch {
    return out;
  }
}

/** Fetch an issue's sub-issues with dependency edges and a computed status for each. */
export async function fetchSubIssues(
  target: EntityTarget,
  execImpl: HilExecFileImpl,
): Promise<readonly GitHubSubIssueItem[]> {
  if (target.kind !== "issue") return [];
  const drafts = await readSubIssueDrafts(target, execImpl);
  const openRepos = drafts.filter((d) => d.state === "OPEN").map((d) => d.repository);
  const runs = await fetchActiveRuns(openRepos, execImpl);
  return Object.freeze(drafts.map((draft) => toSubIssueItem(draft, runs)));
}

import type { HilExecFileImpl } from "../hil-validators.ts";
import { isPlainObject, tryParseJson } from "../terminal-shared.ts";
import type { EntityActivityItem } from "./hil-issue-actions.ts";

const GH_SUB_ISSUES_TIMEOUT_MS = 15_000;

/** Normalized child sub-issue linked to a parent issue via GitHub Sub-Issues GraphQL. */
export interface GitHubSubIssueItem {
  readonly number: number;
  readonly title: string;
  readonly state: string;
  readonly url: string;
  readonly repository: string;
}

const GRAPHQL_SUB_ISSUES_QUERY = `
query ListSubIssues($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    issue(number: $number) {
      subIssues(first: 100) {
        nodes {
          number
          title
          state
          url
          repository { nameWithOwner }
        }
      }
    }
  }
}`;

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

function extractSubIssueNodes(parsed: unknown): readonly unknown[] {
  if (!isPlainObject(parsed)) return [];
  const data = isPlainObject(parsed.data) ? parsed.data : null;
  const repoNode = data && isPlainObject(data.repository) ? data.repository : null;
  const issueNode = repoNode && isPlainObject(repoNode.issue) ? repoNode.issue : null;
  const subNode = issueNode && isPlainObject(issueNode.subIssues) ? issueNode.subIssues : null;
  return subNode && Array.isArray(subNode.nodes) ? subNode.nodes : [];
}

export function extractEntityOptionals(
  raw: Record<string, unknown>,
  activity: readonly EntityActivityItem[],
  subIssues: readonly GitHubSubIssueItem[],
) {
  const author =
    isPlainObject(raw.author) && typeof raw.author.login === "string"
      ? raw.author.login
      : undefined;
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
  };
}

/** Fail-soft fetch of GitHub Sub-Issues for an issue via GraphQL (`shell: false`). */
export async function fetchGitHubSubIssuesViaGh(
  repository: string,
  issueNumber: number,
  execImpl: HilExecFileImpl,
): Promise<readonly GitHubSubIssueItem[]> {
  const [owner, repo] = repository.split("/");
  if (!owner || !repo || !Number.isSafeInteger(issueNumber) || issueNumber <= 0) {
    return Object.freeze([]);
  }
  try {
    const res = await execImpl(
      "gh",
      [
        "api",
        "graphql",
        "-f",
        `query=${GRAPHQL_SUB_ISSUES_QUERY}`,
        "-f",
        `owner=${owner}`,
        "-f",
        `repo=${repo}`,
        "-F",
        `number=${issueNumber}`,
      ],
      { shell: false, timeout: GH_SUB_ISSUES_TIMEOUT_MS },
    );
    const parsed = tryParseJson(res?.stdout ?? "{}");
    if (!parsed.ok) return Object.freeze([]);
    const out: GitHubSubIssueItem[] = [];
    for (const node of extractSubIssueNodes(parsed.value)) {
      const item = toSubIssueItem(node, repository);
      if (item) out.push(item);
    }
    return Object.freeze(out);
  } catch {
    return Object.freeze([]);
  }
}

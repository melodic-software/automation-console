import type { HilExecFileImpl } from "../hil-validators.ts";
import { type NormalizedInventoryLabel, normalizeInventoryLabel } from "../hil-workflow-schema.ts";
import { isPlainObject, tryParseJson } from "../terminal-shared.ts";

const GH_ISSUE_TIMEOUT_MS = 15_000;
const CONTROL_OR_COMMA_RE = /[\p{Cc},]/u;

/** Summary of an open GitHub issue returned by GET /api/entity/issues. */
export interface GitHubIssueListItem {
  readonly number: number;
  readonly title: string;
  readonly state: string;
  readonly url: string;
  readonly author: string;
  readonly updatedAt: string;
  readonly commentCount: number;
  readonly labels: readonly NormalizedInventoryLabel[];
}

/** Normalized comment or review entry shown inside the in-console entity activity timeline. */
export interface EntityActivityItem {
  readonly kind: "comment" | "review";
  readonly author: string;
  readonly createdAt: string;
  readonly state?: string | undefined;
  readonly body: string;
}

/** Result returned after creating a GitHub issue via POST /api/hil/issue. */
export interface CreatedGitHubIssue {
  readonly repository: string;
  readonly number: number;
  readonly url: string;
  readonly title: string;
  readonly labels: readonly string[];
}

function readAuthorLogin(raw: unknown): string {
  if (!isPlainObject(raw)) return "unknown";
  return typeof raw.login === "string" && raw.login.trim() ? raw.login.trim() : "unknown";
}

function mapCommentItems(raw: unknown): EntityActivityItem[] {
  if (!Array.isArray(raw)) return [];
  const items: EntityActivityItem[] = [];
  for (const c of raw) {
    if (!isPlainObject(c)) continue;
    items.push(
      Object.freeze({
        kind: "comment",
        author: readAuthorLogin(c.author),
        createdAt: typeof c.createdAt === "string" ? c.createdAt : "",
        body: typeof c.body === "string" ? c.body.slice(0, 4000) : "",
      }),
    );
  }
  return items;
}

function toReviewItem(r: unknown): EntityActivityItem | null {
  if (!isPlainObject(r)) return null;
  const state = typeof r.state === "string" ? r.state : "";
  const body = typeof r.body === "string" ? r.body.slice(0, 4000) : "";
  if (!body && !state) return null;
  const submitted = typeof r.submittedAt === "string" ? r.submittedAt : "";
  const created = typeof r.createdAt === "string" ? r.createdAt : "";
  return Object.freeze({
    kind: "review",
    author: readAuthorLogin(r.author),
    createdAt: submitted || created,
    ...(state ? { state } : {}),
    body,
  });
}

function mapReviewItems(raw: unknown): EntityActivityItem[] {
  if (!Array.isArray(raw)) return [];
  const items: EntityActivityItem[] = [];
  for (const r of raw) {
    const item = toReviewItem(r);
    if (item) items.push(item);
  }
  return items;
}

/** Normalize raw `gh` comments and reviews arrays into a chronological activity timeline. */
export function normalizeEntityActivity(
  raw: Record<string, unknown>,
): readonly EntityActivityItem[] {
  const items = [...mapCommentItems(raw.comments), ...mapReviewItems(raw.reviews)];
  items.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return Object.freeze(items.slice(-40));
}

/** Validate and sanitize issue labels submitted to POST /api/hil/issue. */
export function sanitizeIssueLabels(raw: unknown): readonly string[] | null {
  if (raw === undefined) return Object.freeze([]);
  if (!Array.isArray(raw) || raw.length > 15) return null;
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") return null;
    const trimmed = item.trim();
    if (!trimmed || trimmed.length > 50 || CONTROL_OR_COMMA_RE.test(trimmed)) return null;
    if (!out.includes(trimmed)) out.push(trimmed);
  }
  return Object.freeze(out);
}

const GRAPHQL_ISSUES_LIST_QUERY = `
query ListRepoIssues($owner: String!, $repo: String!, $states: [IssueState!]) {
  repository(owner: $owner, name: $repo) {
    issues(first: 50, states: $states, orderBy: { field: UPDATED_AT, direction: DESC }) {
      nodes {
        number
        title
        state
        url
        updatedAt
        author { login }
        comments { totalCount }
        labels(first: 20) {
          nodes { name color description isDefault }
        }
      }
    }
  }
}`;

function toGraphqlIssueListItem(item: unknown): GitHubIssueListItem | null {
  if (!isPlainObject(item) || typeof item.number !== "number") return null;
  const rawLabels =
    isPlainObject(item.labels) && Array.isArray(item.labels.nodes) ? item.labels.nodes : [];
  const labels = rawLabels.map((l) =>
    normalizeInventoryLabel(isPlainObject(l) ? { ...l, default: Boolean(l.isDefault) } : {}),
  );
  const commentsObj = isPlainObject(item.comments) ? item.comments : null;
  const commentCount = typeof commentsObj?.totalCount === "number" ? commentsObj.totalCount : 0;
  return Object.freeze({
    number: item.number,
    title: String(item.title ?? `#${item.number}`),
    state: String(item.state ?? "OPEN").toUpperCase(),
    url: String(item.url ?? ""),
    author: readAuthorLogin(item.author),
    updatedAt: typeof item.updatedAt === "string" ? item.updatedAt : "",
    commentCount,
    labels: Object.freeze(labels),
  });
}

function formatBoundedGhError(op: string, err: unknown, nonIdempotent = false): Error {
  const e = err as { code?: unknown; killed?: unknown; signal?: unknown; stderr?: unknown };
  const timedOut =
    (typeof e?.killed === "boolean" && e.killed) ||
    e?.code === "ETIMEDOUT" ||
    e?.signal === "SIGTERM";
  if (timedOut) {
    return new Error(
      nonIdempotent
        ? `${op} timed out; the write may have completed on GitHub—verify before retrying`
        : `${op} timed out after ${Math.round(GH_ISSUE_TIMEOUT_MS / 1000)}s`,
    );
  }
  const code = typeof e?.code === "number" || typeof e?.code === "string" ? String(e.code) : "1";
  const detail = typeof e?.stderr === "string" ? e.stderr.trim().slice(0, 240) : "";
  return new Error(
    detail ? `${op} failed (code ${code}): ${detail}` : `${op} failed (code ${code})`,
  );
}

async function runBoundedGh(
  execImpl: HilExecFileImpl,
  args: readonly string[],
  op: string,
  nonIdempotent = false,
): ReturnType<HilExecFileImpl> {
  try {
    return await execImpl("gh", args, { shell: false, timeout: GH_ISSUE_TIMEOUT_MS });
  } catch (err) {
    throw formatBoundedGhError(op, err, nonIdempotent);
  }
}

interface GraphqlIssuesResponse {
  readonly data?: { readonly repository?: { readonly issues?: { readonly nodes?: unknown } } };
}

export async function fetchGitHubIssuesListViaGh(
  repository: string,
  state: "open" | "closed" | "all",
  execImpl: HilExecFileImpl,
): Promise<readonly GitHubIssueListItem[]> {
  const [owner, repo] = repository.split("/");
  if (!owner || !repo) return Object.freeze([]);
  const args = [
    "api",
    "graphql",
    "-f",
    `query=${GRAPHQL_ISSUES_LIST_QUERY}`,
    "-f",
    `owner=${owner}`,
    "-f",
    `repo=${repo}`,
  ];
  const gqlStates =
    state === "open" ? ["OPEN"] : state === "closed" ? ["CLOSED"] : ["OPEN", "CLOSED"];
  for (const s of gqlStates) args.push("-f", `states[]=${s}`);
  const res = await runBoundedGh(execImpl, args, "gh issue list");
  const parsed = tryParseJson(res?.stdout ?? "{}");
  if (!parsed.ok) {
    throw new Error("gh api graphql returned invalid JSON while listing repository issues");
  }
  const nodes = (parsed.value as GraphqlIssuesResponse | null)?.data?.repository?.issues?.nodes;
  if (!Array.isArray(nodes)) return Object.freeze([]);
  const out: GitHubIssueListItem[] = [];
  for (const node of nodes) {
    const mapped = toGraphqlIssueListItem(node);
    if (mapped) out.push(mapped);
  }
  return Object.freeze(out);
}

/** Create a GitHub issue in a governed repository via `gh issue create` (`shell: false`). */
export async function executeCreateGitHubIssue(params: {
  readonly execImpl: HilExecFileImpl;
  readonly repository: string;
  readonly title: string;
  readonly body: string;
  readonly labels: readonly string[];
}): Promise<CreatedGitHubIssue> {
  const args = [
    "issue",
    "create",
    "--repo",
    params.repository,
    "--title",
    params.title,
    "--body",
    params.body,
  ];
  for (const label of params.labels) args.push("--label", label);
  const res = await runBoundedGh(params.execImpl, args, "gh issue create", true);
  const lines = String(res?.stdout ?? "")
    .split(/\r?\n/u)
    .map((l) => l.trim())
    .filter(Boolean);
  const url = lines.find((l) => l.startsWith("https://")) ?? lines.at(-1) ?? "";
  const match = /\/issues\/(\d+)$/u.exec(url);
  const number = match?.[1] ? Number.parseInt(match[1], 10) : 0;
  return Object.freeze({
    repository: params.repository,
    number,
    url,
    title: params.title,
    labels: Object.freeze([...params.labels]),
  });
}

/** Neutralize HTML comment markers and closing tags, then wrap non-empty text in ADR-0010 tags. */
export function formatUntrustedFeedbackBlock(raw: string): string {
  const escaped = raw
    .replaceAll("<!--", "<\\!--")
    .replaceAll("-->", "--\\>")
    .replace(/<\/\s*untrusted-reviewer-feedback\b[^>]*>/giu, "<\\/untrusted-reviewer-feedback>")
    .trim();
  return escaped ? `<untrusted-reviewer-feedback>\n${escaped}\n</untrusted-reviewer-feedback>` : "";
}

/** Build an escaped Async HIL resume comment body with neutralized HTML comment markers. */
export function buildAsyncResumeComment(params: {
  readonly decision: string;
  readonly checkpointId?: string | undefined;
  readonly rawNote: string;
  readonly resumedAt: string;
}): string {
  const framedBlock = formatUntrustedFeedbackBlock(params.rawNote);
  const envelope = JSON.stringify({
    decision: params.decision,
    ...(params.checkpointId ? { checkpointId: params.checkpointId } : {}),
    resumedAt: params.resumedAt,
  })
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e");
  const framedNote = framedBlock ? `\n\n${framedBlock}` : "";
  return `<!-- async-hil-resume:v1 ${envelope} -->\n\nHuman decision: **${params.decision}**${framedNote}`;
}

/** A verified GitHub Actions job to rerun. */
export interface JobRerunRequest {
  readonly repository: string;
  readonly jobId: number;
  readonly runId?: number | undefined;
  readonly jobName: string;
}

/** An Async HIL resume comment to post on an issue or pull request. */
export interface AsyncResumeRequest {
  readonly repository: string;
  readonly targetKind: "issue" | "pull_request";
  readonly targetNumber: number;
  readonly decision: string;
  readonly commentBody: string;
  readonly checkpointId?: string | undefined;
}

/** Execute a verified non-deploy job rerun via client adapter or `gh run rerun`. */
export async function executeJobRerun(
  params: JobRerunRequest & {
    readonly execImpl: HilExecFileImpl;
  },
): Promise<void> {
  await runBoundedGh(
    params.execImpl,
    ["run", "rerun", "--repo", params.repository, "--job", String(params.jobId)],
    "gh run rerun",
  );
}

/** A plain non-decision comment to post on an issue or pull request. */
export interface PlainCommentRequest {
  readonly repository: string;
  readonly targetKind: "issue" | "pull_request";
  readonly targetNumber: number;
  readonly commentBody: string;
}

/** Post a plain non-decision comment via client adapter or `gh issue/pr comment`. */
export async function executePlainComment(
  params: PlainCommentRequest & {
    readonly execImpl: HilExecFileImpl;
  },
): Promise<void> {
  await runBoundedGh(
    params.execImpl,
    [
      params.targetKind === "issue" ? "issue" : "pr",
      "comment",
      String(params.targetNumber),
      "--repo",
      params.repository,
      "--body",
      params.commentBody,
    ],
    "gh comment",
    true,
  );
}

/** Post an Async HIL resume comment via client adapter or `gh issue/pr comment`. */
export async function executeAsyncResumeComment(
  params: AsyncResumeRequest & {
    readonly execImpl: HilExecFileImpl;
  },
): Promise<void> {
  await executePlainComment(params);
}

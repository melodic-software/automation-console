import type { HilExecFileImpl } from "../hil-validators.ts";
import { isPlainObject, tryParseJson } from "../terminal-shared.ts";
import type { EntityActivityItem } from "./hil-issue-actions.ts";

/** Preview deployment parsed from `<!-- automation-preview:v1 ... -->` markers. */
export interface GitHubPreviewDeployment {
  readonly provider: string;
  readonly url: string;
  readonly sha: string;
  readonly author?: string | undefined;
  readonly createdAt?: string | undefined;
  readonly trusted?: boolean | undefined;
}

const MARKER_OPEN = "<!--";
const MARKER_CLOSE = "-->";
const MARKER_PREFIX = "automation-preview:v1";
const MAX_MARKER_LEN = 512;
const MAX_SCAN_TEXT_LEN = 65_536;
const PREVIEW_ATTR_RE = /\b(provider|url|sha)=([^\s"'>]+)/giu;
const SAFE_PROVIDER_RE = /^[a-z0-9][a-z0-9-]{0,39}$/u;
const SAFE_SHA_RE = /^[0-9a-f]{7,40}$/iu;
const TRUSTED_PREVIEW_BOTS = new Set([
  "github-actions[bot]",
  "cloudflare-pages[bot]",
  "melodic-automation-lanes[bot]",
]);
const TRUSTED_PREVIEW_BOT_BARE_LOGINS = new Set([
  "github-actions",
  "cloudflare-pages",
  "melodic-automation-lanes",
]);
const TRUSTED_ASSOCIATIONS = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);

interface PreviewSourceEntry {
  readonly body: string;
  readonly author?: string | undefined;
  readonly authorIsBot?: boolean | undefined;
  readonly createdAt?: string | undefined;
  readonly authorAssociation?: string | undefined;
}

const ALLOWLISTED_HOST_RULES: ReadonlyArray<readonly [suffix: string, minLabels: number]> = [
  [".workers.dev", 4],
  [".melodicsoftware.com", 3],
  [".pages.dev", 3],
  [".trycloudflare.com", 3],
];

function isAllowlistedPreviewHost(host: string): boolean {
  const labels = host.split(".");
  if (!labels.every((label) => label.length > 0)) return false;
  return ALLOWLISTED_HOST_RULES.some(
    ([suffix, minLabels]) => host.endsWith(suffix) && labels.length >= minLabels,
  );
}

function isAllowlistedPreviewUrl(rawUrl: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  if (parsed.username !== "" || parsed.password !== "") return null;
  return isAllowlistedPreviewHost(parsed.hostname.toLowerCase()) ? parsed.toString() : null;
}

function isTrustedPreviewAuthor(meta?: Omit<PreviewSourceEntry, "body">): boolean {
  const login = (meta?.author ?? "").trim().toLowerCase();
  if (login && TRUSTED_PREVIEW_BOTS.has(login)) return true;
  if (login && meta?.authorIsBot && TRUSTED_PREVIEW_BOT_BARE_LOGINS.has(login)) return true;
  const assoc = (meta?.authorAssociation ?? "").trim().toUpperCase();
  return assoc !== "" && TRUSTED_ASSOCIATIONS.has(assoc);
}

function parseMarkerAttrs(
  rawAttrs: string,
  meta?: Omit<PreviewSourceEntry, "body">,
): GitHubPreviewDeployment | null {
  const attrs: Record<string, string> = {};
  for (const m of rawAttrs.matchAll(PREVIEW_ATTR_RE)) {
    const key = m[1]?.toLowerCase() ?? "";
    const val = m[2]?.trim() ?? "";
    if (key && val) attrs[key] = val;
  }
  const provider = (attrs.provider ?? "").toLowerCase();
  const sha = (attrs.sha ?? "").toLowerCase();
  const safeUrl = attrs.url ? isAllowlistedPreviewUrl(attrs.url) : null;
  if (!SAFE_PROVIDER_RE.test(provider) || !SAFE_SHA_RE.test(sha) || !safeUrl) return null;
  return Object.freeze({
    provider,
    url: safeUrl,
    sha,
    ...(meta?.author ? { author: meta.author } : {}),
    ...(meta?.createdAt ? { createdAt: meta.createdAt } : {}),
    trusted: isTrustedPreviewAuthor(meta),
  });
}

function extractMarkerAttrsLinear(inner: string): string | null {
  const trimmed = inner.trim();
  if (trimmed.length <= MARKER_PREFIX.length) return null;
  if (!trimmed.slice(0, MARKER_PREFIX.length).toLowerCase().startsWith(MARKER_PREFIX)) return null;
  const sep = trimmed.charAt(MARKER_PREFIX.length);
  return sep === " " || sep === "\t" || sep === "\n" || sep === "\r"
    ? trimmed.slice(MARKER_PREFIX.length + 1).trim()
    : null;
}

function extractMarkersFromText(
  rawText: string,
  meta?: Omit<PreviewSourceEntry, "body">,
): GitHubPreviewDeployment[] {
  const text = rawText.length > MAX_SCAN_TEXT_LEN ? rawText.slice(0, MAX_SCAN_TEXT_LEN) : rawText;
  const out: GitHubPreviewDeployment[] = [];
  let pos = 0;
  while (pos < text.length) {
    const openIdx = text.indexOf(MARKER_OPEN, pos);
    if (openIdx < 0) break;
    const closeIdx = text.indexOf(MARKER_CLOSE, openIdx + MARKER_OPEN.length);
    if (closeIdx < 0) break;
    pos = closeIdx + MARKER_CLOSE.length;
    const contentStart = openIdx + MARKER_OPEN.length;
    if (closeIdx - contentStart > MAX_MARKER_LEN) continue;
    const attrs = extractMarkerAttrsLinear(text.slice(contentStart, closeIdx));
    if (!attrs) continue;
    const parsed = parseMarkerAttrs(attrs, meta);
    if (parsed) out.push(parsed);
  }
  return out;
}

function isAuthorBotActor(author: unknown): boolean {
  if (!isPlainObject(author)) return false;
  if (typeof author.is_bot === "boolean" && author.is_bot) return true;
  const typeName =
    typeof author.__typename === "string"
      ? author.__typename
      : typeof author.type === "string"
        ? author.type
        : "";
  return typeName.toLowerCase() === "bot";
}

function toRawCommentEntry(item: unknown): PreviewSourceEntry | null {
  if (!isPlainObject(item) || typeof item.body !== "string" || !item.body) return null;
  const author =
    isPlainObject(item.author) && typeof item.author.login === "string"
      ? item.author.login
      : undefined;
  const authorIsBot = isAuthorBotActor(item.author);
  const createdAt =
    typeof item.createdAt === "string"
      ? item.createdAt
      : typeof item.submittedAt === "string"
        ? item.submittedAt
        : undefined;
  const authorAssociation =
    typeof item.authorAssociation === "string" ? item.authorAssociation : undefined;
  return { body: item.body, author, authorIsBot, createdAt, authorAssociation };
}

function parseTimestampMs(raw?: string): number {
  if (!raw) return Number.NEGATIVE_INFINITY;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
}

function extractRawCommentEntries(raw: Record<string, unknown>): PreviewSourceEntry[] {
  const indexed: Array<{
    readonly entry: PreviewSourceEntry;
    readonly ts: number;
    readonly idx: number;
  }> = [];
  for (const field of ["comments", "reviews"] as const) {
    const list = raw[field];
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      const entry = toRawCommentEntry(item);
      if (entry) {
        indexed.push({ entry, ts: parseTimestampMs(entry.createdAt), idx: indexed.length });
      }
    }
  }
  indexed.sort((a, b) => (a.ts === b.ts ? a.idx - b.idx : a.ts - b.ts));
  return indexed.map((item) => item.entry);
}

function collectGroupNewestFirst(
  collected: readonly GitHubPreviewDeployment[],
  wantTrusted: boolean,
  seen: Set<string>,
  out: GitHubPreviewDeployment[],
): void {
  for (let i = collected.length - 1; i >= 0; i -= 1) {
    const entry = collected[i];
    if (!entry || Boolean(entry.trusted) !== wantTrusted) continue;
    const key = `${entry.provider}:${entry.url}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
  }
}

function dedupeNewestFirst(
  collected: readonly GitHubPreviewDeployment[],
): readonly GitHubPreviewDeployment[] {
  const seen = new Set<string>();
  const ordered: GitHubPreviewDeployment[] = [];
  collectGroupNewestFirst(collected, true, seen, ordered);
  collectGroupNewestFirst(collected, false, seen, ordered);
  return Object.freeze(ordered);
}

/** Parse preview deployments from raw GitHub entity comments/reviews/body before truncation. */
export function parsePreviewMarkersFromRawEntity(
  raw: Record<string, unknown>,
  fallbackActivity: readonly EntityActivityItem[],
): readonly GitHubPreviewDeployment[] {
  const rawEntries = extractRawCommentEntries(raw);
  const body = typeof raw.body === "string" ? raw.body : "";
  if (rawEntries.length === 0) return parseAutomationPreviewMarkers(fallbackActivity, body);
  const collected: GitHubPreviewDeployment[] = [];
  if (body) {
    const bodyAuthor =
      isPlainObject(raw.author) && typeof raw.author.login === "string"
        ? raw.author.login
        : undefined;
    const assoc = typeof raw.authorAssociation === "string" ? raw.authorAssociation : undefined;
    collected.push(
      ...extractMarkersFromText(body, {
        author: bodyAuthor,
        authorIsBot: isAuthorBotActor(raw.author),
        authorAssociation: assoc,
      }),
    );
  }
  for (const entry of rawEntries) {
    collected.push(
      ...extractMarkersFromText(entry.body, {
        author: entry.author,
        authorIsBot: entry.authorIsBot,
        createdAt: entry.createdAt,
        authorAssociation: entry.authorAssociation,
      }),
    );
  }
  return dedupeNewestFirst(collected);
}

const GH_PREVIEW_GRAPHQL_TIMEOUT_MS = 15_000;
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

/** Quick check whether raw entity body, comments, or reviews contain any preview marker. */
export function hasRawPreviewMarker(raw: Record<string, unknown>): boolean {
  if (typeof raw.body === "string" && raw.body.toLowerCase().includes(MARKER_PREFIX)) return true;
  for (const field of ["comments", "reviews"] as const) {
    const list = raw[field];
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (
        isPlainObject(item) &&
        typeof item.body === "string" &&
        item.body.toLowerCase().includes(MARKER_PREFIX)
      ) {
        return true;
      }
    }
  }
  return false;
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
      { shell: false, timeout: GH_PREVIEW_GRAPHQL_TIMEOUT_MS },
    );
    const parsed = tryParseJson(res?.stdout ?? "{}");
    return parsed.ok ? normalizeGraphqlPreviewEntity(kind, parsed.value) : null;
  } catch {
    return null;
  }
}

/** Parse preview deployments from activity entries and body (newest first, O(n) linear scan). */
export function parseAutomationPreviewMarkers(
  activity: readonly EntityActivityItem[],
  body = "",
): readonly GitHubPreviewDeployment[] {
  const collected: GitHubPreviewDeployment[] = [];
  if (body) collected.push(...extractMarkersFromText(body));
  for (const item of activity) {
    if (!item.body) continue;
    collected.push(
      ...extractMarkersFromText(item.body, { author: item.author, createdAt: item.createdAt }),
    );
  }
  return dedupeNewestFirst(collected);
}

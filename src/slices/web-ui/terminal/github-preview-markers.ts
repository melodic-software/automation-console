import { isPlainObject } from "../terminal-shared.ts";
import type { EntityActivityItem } from "./hil-issue-actions.ts";

type PreviewHostingMode = "hosted" | "tunnel";
type PreviewLifecycle = "ephemeral" | "persistent";
export type PreviewVisibility = "public" | "shared" | "private";

/** Preview deployment parsed from `<!-- automation-preview:v1 ... -->` markers. */
export interface GitHubPreviewDeployment {
  readonly provider: string;
  readonly url: string;
  readonly sha: string;
  readonly mode: PreviewHostingMode;
  readonly visibility?: PreviewVisibility | undefined;
  readonly label?: string | undefined;
  readonly lifecycle?: PreviewLifecycle | undefined;
  readonly author?: string | undefined;
  readonly createdAt?: string | undefined;
  readonly trusted?: boolean | undefined;
}

const MARKER_OPEN = "<!--";
const MARKER_CLOSE = "-->";
const MARKER_PREFIX = "automation-preview:v1";
const MAX_MARKER_LEN = 512;
const MAX_SCAN_TEXT_LEN = 65_536;
const PREVIEW_ATTR_RE = /\b(provider|url|sha|lifecycle|visibility|label)=([^\s"'>]+)/giu;
const SAFE_PROVIDER_RE = /^[a-z0-9][a-z0-9-]{0,39}$/u;
const SAFE_SHA_RE = /^[0-9a-f]{7,40}$/iu;
const SAFE_LABEL_RE = /^[a-z0-9][a-z0-9._-]{0,47}$/iu;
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

export interface PreviewSourceEntry {
  readonly body: string;
  readonly author?: string | undefined;
  readonly authorIsBot?: boolean | undefined;
  readonly createdAt?: string | undefined;
  readonly authorAssociation?: string | undefined;
}

const ALLOWLISTED_HOST_RULES: ReadonlyArray<
  readonly [
    suffix: string,
    minLabels: number,
    mode: PreviewHostingMode,
    allowPlainFallback: boolean,
  ]
> = [
  [".workers.dev", 4, "hosted", true],
  [".melodicsoftware.com", 3, "hosted", false],
  [".pages.dev", 3, "hosted", true],
  [".trycloudflare.com", 3, "tunnel", true],
];

function classifyAllowlistedPreviewHost(
  host: string,
  plainFallbackOnly = false,
): PreviewHostingMode | null {
  const labels = host.split(".");
  if (!labels.every((label) => label.length > 0)) return null;
  for (const [suffix, minLabels, mode, allowFallback] of ALLOWLISTED_HOST_RULES) {
    if (plainFallbackOnly && !allowFallback) continue;
    if (host.endsWith(suffix) && labels.length >= minLabels) return mode;
  }
  return null;
}

export function validateAllowlistedPreviewUrl(
  rawUrl: string,
  plainFallbackOnly = false,
): { readonly url: string; readonly mode: PreviewHostingMode } | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  if (parsed.username !== "" || parsed.password !== "") return null;
  const mode = classifyAllowlistedPreviewHost(parsed.hostname.toLowerCase(), plainFallbackOnly);
  return mode ? { url: parsed.toString(), mode } : null;
}

function parseLifecycle(raw: string | undefined): PreviewLifecycle | undefined {
  const clean = (raw ?? "").trim().toLowerCase();
  if (clean === "ephemeral" || clean === "persistent") return clean;
  return undefined;
}

function parseVisibility(raw: string | undefined): PreviewVisibility | undefined {
  const clean = (raw ?? "").trim().toLowerCase();
  if (clean === "public" || clean === "shared" || clean === "private") return clean;
  return undefined;
}

/** Infer preview visibility tier from canonical hostnames when not declared explicitly. */
export function inferPreviewVisibility(
  rawUrl: string,
  mode: PreviewHostingMode | "local" = "hosted",
): PreviewVisibility {
  if (mode === "local") return "private";
  let host = "";
  try {
    host = new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return "public";
  }
  if (host === "127.0.0.1") return "private";
  if (host.includes("-previews-shared.") || host.includes("-shared.")) return "shared";
  if (host.includes("-previews-private.") || host.includes("-private.")) return "private";
  return "public";
}

function parseMarkerLabel(raw: string | undefined): string | undefined {
  const clean = (raw ?? "").trim();
  return clean && SAFE_LABEL_RE.test(clean) ? clean : undefined;
}

export function isTrustedPreviewAuthor(meta?: Omit<PreviewSourceEntry, "body">): boolean {
  const login = (meta?.author ?? "").trim().toLowerCase();
  if (login && TRUSTED_PREVIEW_BOTS.has(login)) return true;
  if (login && meta?.authorIsBot && TRUSTED_PREVIEW_BOT_BARE_LOGINS.has(login)) return true;
  const assoc = (meta?.authorAssociation ?? "").trim().toUpperCase();
  return assoc !== "" && TRUSTED_ASSOCIATIONS.has(assoc);
}

function extractRawMarkerAttrMap(rawAttrs: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const m of rawAttrs.matchAll(PREVIEW_ATTR_RE)) {
    const key = m[1]?.toLowerCase() ?? "";
    const val = m[2]?.trim() ?? "";
    if (key && val) attrs[key] = val;
  }
  return attrs;
}

function parseMarkerAttrs(
  rawAttrs: string,
  meta?: Omit<PreviewSourceEntry, "body">,
): GitHubPreviewDeployment | null {
  const attrs = extractRawMarkerAttrMap(rawAttrs);
  const provider = (attrs.provider ?? "").toLowerCase();
  const sha = (attrs.sha ?? "").toLowerCase();
  const validated = attrs.url ? validateAllowlistedPreviewUrl(attrs.url) : null;
  if (!SAFE_PROVIDER_RE.test(provider) || !SAFE_SHA_RE.test(sha) || !validated) return null;
  const lifecycle = parseLifecycle(attrs.lifecycle);
  const trusted = isTrustedPreviewAuthor(meta);
  const visibility = trusted
    ? (parseVisibility(attrs.visibility) ?? inferPreviewVisibility(validated.url, validated.mode))
    : undefined;
  const label = trusted ? parseMarkerLabel(attrs.label) : undefined;
  return Object.freeze({
    provider,
    url: validated.url,
    sha,
    mode: validated.mode,
    ...(visibility ? { visibility } : {}),
    ...(label ? { label } : {}),
    ...(lifecycle ? { lifecycle } : {}),
    ...(meta?.author ? { author: meta.author } : {}),
    ...(meta?.createdAt ? { createdAt: meta.createdAt } : {}),
    trusted,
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

export function isAuthorBotActor(author: unknown): boolean {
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

export function extractRawCommentEntries(raw: Record<string, unknown>): PreviewSourceEntry[] {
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

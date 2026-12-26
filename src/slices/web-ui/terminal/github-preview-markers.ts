import type { EntityActivityItem } from "./hil-issue-actions.ts";

/** Verified live preview deployment parsed from `<!-- automation-preview:v1 ... -->` markers. */
export interface GitHubPreviewDeployment {
  readonly provider: string;
  readonly url: string;
  readonly sha: string;
  readonly author?: string | undefined;
  readonly createdAt?: string | undefined;
}

const PREVIEW_MARKER_RE = /<!--\s*automation-preview:v1\s+([^>]*?)\s*-->/giu;
const PREVIEW_ATTR_RE = /\b(provider|url|sha)=([^\s"'>]+)/giu;
const SAFE_PROVIDER_RE = /^[a-z0-9][a-z0-9-]{0,39}$/u;
const SAFE_SHA_RE = /^[0-9a-f]{7,40}$/iu;

function isAllowlistedPreviewUrl(rawUrl: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  if (parsed.username !== "" || parsed.password !== "") return null;
  const host = parsed.hostname.toLowerCase();
  const isPages = host.endsWith(".pages.dev") && host.length > ".pages.dev".length;
  const isTunnel = host.endsWith(".trycloudflare.com") && host.length > ".trycloudflare.com".length;
  return isPages || isTunnel ? parsed.toString() : null;
}

function parseMarkerAttrs(
  rawAttrs: string,
  meta?: { readonly author?: string | undefined; readonly createdAt?: string | undefined },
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
  });
}

function extractMarkersFromText(
  text: string,
  meta?: { readonly author?: string | undefined; readonly createdAt?: string | undefined },
): GitHubPreviewDeployment[] {
  const out: GitHubPreviewDeployment[] = [];
  for (const match of text.matchAll(PREVIEW_MARKER_RE)) {
    const parsed = parseMarkerAttrs(match[1] ?? "", meta);
    if (parsed) out.push(parsed);
  }
  return out;
}

/** Parse verified live preview deployments from PR/issue comments and body (newest first). */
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
  const seen = new Set<string>();
  const newestFirst: GitHubPreviewDeployment[] = [];
  for (let i = collected.length - 1; i >= 0; i -= 1) {
    const entry = collected[i];
    if (!entry) continue;
    const key = `${entry.provider}:${entry.url}`;
    if (seen.has(key)) continue;
    seen.add(key);
    newestFirst.push(entry);
  }
  return Object.freeze(newestFirst);
}

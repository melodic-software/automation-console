import { mk } from "./terminal-workspace-helpers.js";

const PREVIEW_URL_RE =
  /https?:\/\/(?:127\.0\.0\.1:\d+|[^\s)>"']+(?:workers\.dev|melodicsoftware\.com|pages\.dev|trycloudflare\.com))[^\s)>"']*/giu;
const MARKER_OPEN = "<!--";
const MARKER_CLOSE = "-->";
const MARKER_PREFIX = "automation-preview:v1";
const MAX_MARKER_LEN = 512;
const MAX_SCAN_TEXT_LEN = 65_536;
const ATTR_RE = /\b(provider|url|sha)=([^\s"'>]+)/giu;
const SAFE_PROVIDER_RE = /^[a-z0-9][a-z0-9-]{0,39}$/u;
const SAFE_SHA_RE = /^[0-9a-f]{7,40}$/iu;
/** @type {ReadonlyArray<readonly [string, number]>} */
const HOSTED_PREVIEW_HOST_RULES = [
  [".workers.dev", 4],
  [".melodicsoftware.com", 3],
  [".pages.dev", 3],
];
/** @type {ReadonlyArray<readonly [string, number]>} */
const TUNNEL_PREVIEW_HOST_RULES = [[".trycloudflare.com", 3]];

/** @param {string} rawUrl @param {ReadonlyArray<readonly [string, number]>} rules */
function matchesHostRules(rawUrl, rules) {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    const labels = host.split(".");
    if (!labels.every((label) => label.length > 0)) return false;
    return rules.some(([suffix, minLabels]) => host.endsWith(suffix) && labels.length >= minLabels);
  } catch {
    return false;
  }
}

/** @param {string} rawUrl */
function isTunnelHostname(rawUrl) {
  return matchesHostRules(rawUrl, TUNNEL_PREVIEW_HOST_RULES);
}

/** @param {string} rawUrl */
function isHostedPreviewHostname(rawUrl) {
  return matchesHostRules(rawUrl, HOSTED_PREVIEW_HOST_RULES);
}

/** @param {string} rawUrl */
function sanitizePreviewUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" || parsed.username !== "" || parsed.password !== "") {
    return null;
  }
  const normalized = parsed.toString();
  return isHostedPreviewHostname(normalized) || isTunnelHostname(normalized) ? normalized : null;
}

/** @param {string} rawUrl */
function sanitizeLocalPreviewUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" || parsed.hostname !== "127.0.0.1") return null;
  if (parsed.username !== "" || parsed.password !== "") return null;
  return parsed.toString();
}

/** @param {any} raw */
function normalizePreviewRecord(raw) {
  if (!raw || typeof raw !== "object") return null;
  const provider = String(raw.provider || "")
    .trim()
    .toLowerCase();
  const sha = String(raw.sha || "")
    .trim()
    .toLowerCase();
  const url = sanitizePreviewUrl(String(raw.url || "").trim());
  if (!SAFE_PROVIDER_RE.test(provider) || !SAFE_SHA_RE.test(sha) || !url) return null;
  const author = typeof raw.author === "string" && raw.author.trim() ? raw.author.trim() : "";
  const trusted = typeof raw.trusted === "boolean" && raw.trusted;
  return { provider, url, sha, author, trusted };
}

/** @param {string} inner */
function extractMarkerAttrsLinear(inner) {
  const trimmed = inner.trim();
  if (trimmed.length <= MARKER_PREFIX.length) return null;
  if (!trimmed.slice(0, MARKER_PREFIX.length).toLowerCase().startsWith(MARKER_PREFIX)) return null;
  const sep = trimmed.charAt(MARKER_PREFIX.length);
  return sep === " " || sep === "\t" || sep === "\n" || sep === "\r"
    ? trimmed.slice(MARKER_PREFIX.length + 1).trim()
    : null;
}

/** @param {string} rawAttrs */
function parseMarkerAttrsObj(rawAttrs) {
  /** @type {Record<string, string>} */
  const attrs = {};
  for (const m of rawAttrs.matchAll(ATTR_RE)) {
    const k = (m[1] || "").toLowerCase();
    const v = (m[2] || "").trim();
    if (k && v) attrs[k] = v;
  }
  return normalizePreviewRecord(attrs);
}

/** @param {string} rawCorpus */
function parseMarkersFromCorpus(rawCorpus) {
  const corpus =
    rawCorpus.length > MAX_SCAN_TEXT_LEN ? rawCorpus.slice(0, MAX_SCAN_TEXT_LEN) : rawCorpus;
  /** @type {Array<{ provider: string; url: string; sha: string; author: string; trusted: boolean }>} */
  const found = [];
  let pos = 0;
  while (pos < corpus.length) {
    const openIdx = corpus.indexOf(MARKER_OPEN, pos);
    if (openIdx < 0) break;
    const closeIdx = corpus.indexOf(MARKER_CLOSE, openIdx + MARKER_OPEN.length);
    if (closeIdx < 0) break;
    pos = closeIdx + MARKER_CLOSE.length;
    const start = openIdx + MARKER_OPEN.length;
    if (closeIdx - start > MAX_MARKER_LEN) continue;
    const rawAttrs = extractMarkerAttrsLinear(corpus.slice(start, closeIdx));
    const rec = rawAttrs ? parseMarkerAttrsObj(rawAttrs) : null;
    if (rec) found.push(rec);
  }
  return found.reverse();
}

/** @param {string} corpus */
function scanFallbackUrls(corpus) {
  const bounded = corpus.length > MAX_SCAN_TEXT_LEN ? corpus.slice(0, MAX_SCAN_TEXT_LEN) : corpus;
  /** @type {Record<string, string>} */
  const found = { local: "", tunnel: "", pages: "" };
  for (const m of bounded.matchAll(PREVIEW_URL_RE)) {
    const u = m[0];
    const safeRemote = sanitizePreviewUrl(u);
    if (safeRemote) {
      if (isTunnelHostname(safeRemote) && !found.tunnel) found.tunnel = safeRemote;
      else if (isHostedPreviewHostname(safeRemote) && !found.pages) found.pages = safeRemote;
      continue;
    }
    const safeLocal = sanitizeLocalPreviewUrl(u);
    if (safeLocal && !found.local) found.local = safeLocal;
  }
  return found;
}

/** @param {any} entity @param {string} corpus */
function resolvePrimaryLivePreview(entity, corpus) {
  const serverPreviews = Array.isArray(entity?.previews)
    ? entity.previews.map(normalizePreviewRecord).filter(Boolean)
    : [];
  const list = serverPreviews.length > 0 ? serverPreviews : parseMarkersFromCorpus(corpus);
  const trusted = list.find((/** @type {any} */ p) => Boolean(p?.trusted));
  return /** @type {{ provider: string; url: string; sha: string; author: string; trusted: boolean } | null} */ (
    trusted ?? list[0] ?? null
  );
}

/** @param {any} entity */
function buildEntityCorpus(entity) {
  const activity = Array.isArray(entity?.activity)
    ? entity.activity.map((/** @type {any} */ a) => String(a?.body || ""))
    : [];
  return [String(entity?.body || ""), ...activity].join("\n");
}

/** @param {Record<string, string>} found */
function pickDetectedMode(found) {
  if (found.pages) return "pages";
  if (found.tunnel) return "tunnel";
  return found.local ? "local" : "";
}

/** @param {any} entity */
export function detectPreviewState(entity) {
  const corpus = buildEntityCorpus(entity);
  const livePreview = resolvePrimaryLivePreview(entity, corpus);
  const found = scanFallbackUrls(corpus);
  const liveSlot = livePreview ? (isTunnelHostname(livePreview.url) ? "tunnel" : "pages") : "";
  if (livePreview && liveSlot) found[liveSlot] = livePreview.url;
  const repoSlug = String(entity?.repository || "repo").split("/")[1] || "repo";
  const num = Number(entity?.number || 0);
  const detectedMode = liveSlot || pickDetectedMode(found);
  return {
    local: found.local || `http://127.0.0.1:4173/?item=${encodeURIComponent(`${repoSlug}-${num}`)}`,
    tunnel: found.tunnel || `https://preview-${num}.trycloudflare.com`,
    pages: found.pages || `https://pr-${num}.${repoSlug}.pages.dev`,
    detectedLive: Boolean(livePreview || detectedMode),
    detectedMode,
    livePreview,
  };
}

/** @param {{ provider: string; url: string; sha: string; author?: string; trusted?: boolean }} preview */
export function renderLivePreviewCard(preview) {
  const card = mk("div", "proto-live-card");
  card.setAttribute("data-live-preview-card", "true");
  const left = mk("div", "flex-row");
  const statusBadge = mk(
    "span",
    preview.trusted ? "badge badge-ok" : "badge badge-warn",
    preview.trusted ? "Hosted preview" : "Unverified preview",
  );
  const providerBadge = mk("span", "badge badge-info", preview.provider);
  const shaChip = mk("span", "meta-chip mono", preview.sha.slice(0, 7));
  shaChip.title = `Preview commit ${preview.sha}`;
  left.append(statusBadge, providerBadge, shaChip);
  if (preview.author) {
    left.appendChild(mk("span", "muted", `via @${preview.author}`));
  }

  const openAnchor = /** @type {HTMLAnchorElement} */ (
    mk("a", "btn btn-primary btn-sm", "Open preview")
  );
  openAnchor.href = preview.url;
  openAnchor.target = "_blank";
  openAnchor.rel = "noopener noreferrer";
  card.append(left, openAnchor);
  return card;
}

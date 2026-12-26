import { mk } from "./terminal-workspace-helpers.js";

const PREVIEW_URL_RE =
  /https?:\/\/(?:127\.0\.0\.1:\d+|[^\s)>"']+(?:pages\.dev|trycloudflare\.com))[^\s)>"']*/giu;
const MARKER_RE = /<!--\s*automation-preview:v1\s+([^>]*?)\s*-->/giu;
const ATTR_RE = /\b(provider|url|sha)=([^\s"'>]+)/giu;
const SAFE_PROVIDER_RE = /^[a-z0-9][a-z0-9-]{0,39}$/u;
const SAFE_SHA_RE = /^[0-9a-f]{7,40}$/iu;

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
  const host = parsed.hostname.toLowerCase();
  const isPages = host.endsWith(".pages.dev") && host.length > ".pages.dev".length;
  const isTunnel = host.endsWith(".trycloudflare.com") && host.length > ".trycloudflare.com".length;
  return isPages || isTunnel ? parsed.toString() : null;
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
  return { provider, url, sha };
}

/** @param {string} corpus */
function parseMarkersFromCorpus(corpus) {
  /** @type {Array<{ provider: string; url: string; sha: string }>} */
  const found = [];
  for (const match of corpus.matchAll(MARKER_RE)) {
    /** @type {Record<string, string>} */
    const attrs = {};
    for (const m of (match[1] || "").matchAll(ATTR_RE)) {
      const k = (m[1] || "").toLowerCase();
      const v = (m[2] || "").trim();
      if (k && v) attrs[k] = v;
    }
    const rec = normalizePreviewRecord(attrs);
    if (rec) found.push(rec);
  }
  return found.reverse();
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

/** @param {string} corpus */
function scanFallbackUrls(corpus) {
  /** @type {Record<string, string>} */
  const found = { local: "", tunnel: "", pages: "" };
  for (const m of corpus.matchAll(PREVIEW_URL_RE)) {
    const u = m[0];
    const safeRemote = sanitizePreviewUrl(u);
    if (safeRemote) {
      const host = new URL(safeRemote).hostname.toLowerCase();
      if (host.endsWith(".trycloudflare.com") && !found.tunnel) found.tunnel = safeRemote;
      else if (host.endsWith(".pages.dev") && !found.pages) found.pages = safeRemote;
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
  return /** @type {{ provider: string; url: string; sha: string } | null} */ (list[0] ?? null);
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
  const liveSlot = livePreview
    ? livePreview.url.includes("trycloudflare.com")
      ? "tunnel"
      : "pages"
    : "";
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

/** @param {{ provider: string; url: string; sha: string }} preview */
export function renderLivePreviewCard(preview) {
  const card = mk("div", "proto-live-card");
  card.setAttribute("data-live-preview-card", "true");
  const left = mk("div", "flex-row");
  const liveBadge = mk("span", "badge badge-ok", "Live preview");
  const providerBadge = mk("span", "badge badge-info", preview.provider);
  const shaChip = mk("span", "meta-chip mono", preview.sha.slice(0, 7));
  shaChip.title = `Preview commit ${preview.sha}`;
  left.append(liveBadge, providerBadge, shaChip);

  const openAnchor = /** @type {HTMLAnchorElement} */ (
    mk("a", "btn btn-primary btn-sm", "Open live preview")
  );
  openAnchor.href = preview.url;
  openAnchor.target = "_blank";
  openAnchor.rel = "noopener noreferrer";
  card.append(left, openAnchor);
  return card;
}

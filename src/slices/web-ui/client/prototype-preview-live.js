import { mk } from "./terminal-workspace-helpers.js";

const SAFE_PROVIDER_RE = /^[a-z0-9][a-z0-9-]{0,39}$/u;
const SAFE_SHA_RE = /^[0-9a-f]{7,40}$/iu;

/** @param {unknown} rawUrl */
function sanitizeRemoteHttpsUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return "";
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return "";
  }
  if (parsed.protocol !== "https:" || parsed.username !== "" || parsed.password !== "") {
    return "";
  }
  return parsed.toString();
}

/** @param {unknown} rawUrl */
function sanitizeLocalLoopbackUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return "";
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return "";
  }
  if (parsed.protocol !== "http:" || parsed.hostname !== "127.0.0.1" || parsed.port === "") {
    return "";
  }
  if (parsed.username !== "" || parsed.password !== "") return "";
  return parsed.toString();
}

/** @param {unknown} raw */
function normalizeLifecycle(raw) {
  const clean = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return clean === "ephemeral" || clean === "persistent" ? clean : "";
}

/** @param {any} raw */
function normalizeServerPreview(raw) {
  if (!raw || typeof raw !== "object") return null;
  const provider = String(raw.provider || "")
    .trim()
    .toLowerCase();
  const sha = String(raw.sha || "")
    .trim()
    .toLowerCase();
  const url = sanitizeRemoteHttpsUrl(raw.url);
  if (!SAFE_PROVIDER_RE.test(provider) || !SAFE_SHA_RE.test(sha) || !url) return null;
  const mode = raw.mode === "tunnel" ? "tunnel" : "hosted";
  const lifecycle = normalizeLifecycle(raw.lifecycle);
  const author = typeof raw.author === "string" && raw.author.trim() ? raw.author.trim() : "";
  const trusted = typeof raw.trusted === "boolean" && raw.trusted;
  return { provider, url, sha, mode, lifecycle, author, trusted };
}

/** @param {any} entity */
function resolvePrimaryLivePreview(entity) {
  const list = Array.isArray(entity?.previews)
    ? entity.previews.map(normalizeServerPreview).filter(Boolean)
    : [];
  const trusted = list.find((/** @type {any} */ p) => Boolean(p?.trusted));
  return /** @type {{ provider: string; url: string; sha: string; mode: "hosted" | "tunnel"; lifecycle: string; author: string; trusted: boolean } | null} */ (
    trusted ?? list[0] ?? null
  );
}

/** @param {Record<string, string>} slots */
function pickDetectedMode(slots) {
  if (slots.hosted) return "hosted";
  if (slots.tunnel) return "tunnel";
  return slots.local ? "local" : "";
}

/**
 * Consume server-normalized preview deployments (`entity.previews`) and fallback URLs
 * (`entity.previewUrls`) without duplicating parser/allowlist rules or inventing 404 URLs.
 * @param {any} entity
 */
export function detectPreviewState(entity) {
  const livePreview = resolvePrimaryLivePreview(entity);
  const rawFallback =
    entity?.previewUrls && typeof entity.previewUrls === "object" ? entity.previewUrls : {};
  /** @type {Record<"local" | "tunnel" | "hosted", string>} */
  const slots = {
    local: sanitizeLocalLoopbackUrl(rawFallback.local),
    tunnel: sanitizeRemoteHttpsUrl(rawFallback.tunnel),
    hosted: sanitizeRemoteHttpsUrl(rawFallback.hosted),
  };
  /** @type {Record<"local" | "tunnel" | "hosted", boolean>} */
  const trustedSlots = {
    local: Boolean(rawFallback.localTrusted),
    tunnel: Boolean(rawFallback.tunnelTrusted),
    hosted: Boolean(rawFallback.hostedTrusted),
  };
  if (livePreview) {
    slots[livePreview.mode] = livePreview.url;
    trustedSlots[livePreview.mode] = livePreview.trusted;
  }
  const detectedMode = livePreview ? livePreview.mode : pickDetectedMode(slots);
  return {
    local: slots.local,
    tunnel: slots.tunnel,
    hosted: slots.hosted,
    trustedSlots,
    detectedLive: Boolean(livePreview || detectedMode),
    detectedMode,
    livePreview,
  };
}

/** @param {{ provider: string; url: string; sha: string; lifecycle?: string; author?: string; trusted?: boolean }} preview */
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
  left.append(statusBadge, providerBadge);
  if (preview.lifecycle === "persistent" || preview.lifecycle === "ephemeral") {
    left.appendChild(
      mk(
        "span",
        preview.lifecycle === "persistent" ? "badge badge-ok" : "badge badge-neutral",
        preview.lifecycle === "persistent" ? "Persistent" : "Ephemeral",
      ),
    );
  }
  const shaChip = mk("span", "meta-chip mono", preview.sha.slice(0, 7));
  shaChip.title = `Preview commit ${preview.sha}`;
  left.appendChild(shaChip);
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

/**
 * @param {string} note
 * @param {string} currentUrl
 * @param {string} activeMode
 * @param {{ provider: string; url: string; sha: string } | null} livePreview
 * @param {readonly { x: number; y: number; n: number }[]} pins
 */
export function buildPreviewFeedbackBody(note, currentUrl, activeMode, livePreview, pins) {
  const pinSuffix =
    pins.length > 0 ? `\n\nPins: ${pins.map((p) => `#${p.n} (${p.x}%, ${p.y}%)`).join(", ")}` : "";
  const liveTag =
    livePreview && currentUrl === livePreview.url
      ? `${livePreview.provider} @ ${livePreview.sha.slice(0, 7)}`
      : activeMode;
  const previewLine = currentUrl ? `\n\nPreview (${liveTag}): ${currentUrl}` : "";
  return `${note}${previewLine}${pinSuffix}`;
}

/**
 * @param {HTMLElement} badge
 * @param {{ privacy: string; tone: string } | undefined} spec
 * @param {"local" | "tunnel" | "hosted"} modeKey
 * @param {boolean} hasUrl
 * @param {Record<"local" | "tunnel" | "hosted", boolean> | undefined} trustedSlots
 */
export function syncPrivacyBadge(badge, spec, modeKey, hasUrl, trustedSlots) {
  if (!spec) return;
  const untrustedLink = hasUrl && !trustedSlots?.[modeKey];
  badge.textContent = untrustedLink
    ? "Unverified external link · confirm host before opening"
    : spec.privacy;
  badge.className = untrustedLink ? "badge badge-warn" : `badge badge-${spec.tone}`;
}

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
  const embeddable = typeof raw.embeddable === "boolean" && raw.embeddable;
  return { provider, url, sha, mode, lifecycle, author, trusted, embeddable };
}

/** @param {any} entity */
function resolvePrimaryLivePreview(entity) {
  const list = Array.isArray(entity?.previews)
    ? entity.previews.map(normalizeServerPreview).filter(Boolean)
    : [];
  const trusted = list.find((/** @type {any} */ p) => Boolean(p?.trusted));
  return /** @type {{ provider: string; url: string; sha: string; mode: "hosted" | "tunnel"; lifecycle: string; author: string; trusted: boolean; embeddable: boolean } | null} */ (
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
  /** @type {Record<"local" | "tunnel" | "hosted", boolean>} */
  const embeddableSlots = {
    local: Boolean(rawFallback.localEmbeddable),
    tunnel: Boolean(rawFallback.tunnelEmbeddable),
    hosted: Boolean(rawFallback.hostedEmbeddable),
  };
  if (livePreview) {
    slots[livePreview.mode] = livePreview.url;
    trustedSlots[livePreview.mode] = livePreview.trusted;
    embeddableSlots[livePreview.mode] = livePreview.embeddable;
  }
  const detectedMode = livePreview ? livePreview.mode : pickDetectedMode(slots);
  return {
    local: slots.local,
    tunnel: slots.tunnel,
    hosted: slots.hosted,
    trustedSlots,
    embeddableSlots,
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

export const PROTOTYPE_DECISIONS = Object.freeze([
  { id: "approve", label: "Approve", route: "resume", decision: "approve" },
  { id: "approve-with-notes", label: "Yes, but…", route: "resume", decision: "approve-with-notes" },
  { id: "revise", label: "Revise", route: "resume", decision: "revise" },
  { id: "reject", label: "No, because…", route: "resume", decision: "reject" },
  { id: "defer", label: "Not now", route: "resume", decision: "defer" },
  { id: "new-issue", label: "New issue", route: "issue", decision: "new-issue" },
]);

/** @param {string} raw */
function sanitizeUntrustedText(raw) {
  let out = "";
  let pos = 0;
  while (pos < raw.length) {
    const start = raw.indexOf("<!--", pos);
    if (start === -1) {
      out += raw.slice(pos);
      break;
    }
    out += raw.slice(pos, start);
    const end = raw.indexOf("-->", start + 4);
    if (end === -1) break;
    pos = end + 3;
  }
  return out
    .replace(/<\/\s*untrusted-reviewer-feedback\b[^>]*>/giu, "<\\/untrusted-reviewer-feedback>")
    .trim();
}

/**
 * Build ADR-0010 framed structured feedback payload combining decision, preview metadata,
 * coordinate pins, freehand stroke count, attachment metadata, and reviewer notes.
 * @param {{
 *   decisionLabel: string;
 *   note: string;
 *   currentUrl: string;
 *   activeMode: string;
 *   livePreview: { provider: string; url: string; sha: string } | null;
 *   pins: readonly { x: number; y: number; n: number }[];
 *   strokeCount?: number;
 *   attachments?: readonly { name: string; type: string; size: number }[];
 *   wrapUntrusted?: boolean;
 * }} opts
 */
export function buildPreviewFeedbackBody(opts) {
  const lines = [`Decision: **${opts.decisionLabel}**`];
  const liveTag =
    opts.livePreview && opts.currentUrl === opts.livePreview.url
      ? `${opts.livePreview.provider} @ ${opts.livePreview.sha.slice(0, 7)}`
      : opts.activeMode;
  if (opts.currentUrl) {
    lines.push(`Preview (${liveTag}): ${opts.currentUrl}`);
  }
  if (opts.pins.length > 0) {
    lines.push(`Pins: ${opts.pins.map((p) => `#${p.n} (${p.x}%, ${p.y}%)`).join(", ")}`);
  }
  if (typeof opts.strokeCount === "number" && opts.strokeCount > 0) {
    lines.push(`Freehand annotations: ${opts.strokeCount} stroke(s)`);
  }
  if (opts.attachments && opts.attachments.length > 0) {
    const summary = opts.attachments
      .map((a) => {
        const cleanName = sanitizeUntrustedText(String(a.name || "attachment")).replace(
          /[\r\n]+/gu,
          " ",
        );
        const cleanType = sanitizeUntrustedText(String(a.type || "file")).replace(/[\r\n]+/gu, " ");
        const kb = Math.max(1, Math.round(Number(a.size || 0) / 1024));
        return `${cleanName} (${cleanType}, ${kb} KB)`;
      })
      .join(", ");
    lines.push(`Attachments: ${summary}`);
  }
  const safeNote = sanitizeUntrustedText(String(opts.note || ""));
  const shouldWrap = opts.wrapUntrusted ?? true;
  if (shouldWrap) {
    lines.push(`<untrusted-reviewer-feedback>\n${safeNote}\n</untrusted-reviewer-feedback>`);
  } else if (safeNote) {
    lines.push(safeNote);
  }
  return lines.join("\n\n");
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

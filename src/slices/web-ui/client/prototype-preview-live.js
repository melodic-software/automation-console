const SAFE_PROVIDER_RE = /^[a-z0-9][a-z0-9-]{0,39}$/u;
const SAFE_SHA_RE = /^[0-9a-f]{7,40}$/iu;
const SAFE_LABEL_RE = /^[a-z0-9][a-z0-9._ -]{0,47}$/iu;

export const MAX_OWNER_COMMENT_CHARS = 2000;

export const PREVIEW_VISIBILITY_SPECS = Object.freeze({
  public: Object.freeze({
    label: "Public",
    badgeClass: "badge badge-neutral",
    shareHeading: "Share public preview (phone & desktop)",
    shareDescription:
      "Accessible on desktop or mobile via this link. In-app feedback submitted inside the preview lands directly on this item.",
  }),
  shared: Object.freeze({
    label: "Shared · Email OTP",
    badgeClass: "badge badge-info",
    shareHeading: "Share with invited reviewers (phone & desktop)",
    shareDescription:
      "Accessible to invited reviewers via Email OTP. Feedback submitted inside the preview lands directly on this item.",
  }),
  private: Object.freeze({
    label: "Private",
    badgeClass: "badge badge-ok",
    shareHeading: "Owner preview link",
    shareDescription:
      "Restricted to private/owner access. Open full-screen on desktop or phone to inspect.",
  }),
  unverified: Object.freeze({
    label: "Unverified host",
    badgeClass: "badge badge-warn",
    shareHeading: "Unverified external link",
    shareDescription: "Posted by an unverified actor. Confirm the host before opening.",
  }),
});

export const PREVIEW_LIFECYCLE_SPECS = Object.freeze({
  ephemeral: Object.freeze({ label: "Ephemeral · 30d", badgeClass: "badge badge-neutral" }),
  persistent: Object.freeze({ label: "Persistent", badgeClass: "badge badge-ok" }),
});

export const OWNER_ACTIONS = Object.freeze([
  Object.freeze({
    id: "approve",
    label: "Approve",
    buttonClass: "btn btn-sm owner-btn-ok",
    route: /** @type {"resume" | "comment"} */ ("resume"),
    decision: "approve",
    noteRequired: false,
    allowIssueToggle: false,
  }),
  Object.freeze({
    id: "revise",
    label: "Request changes",
    buttonClass: "btn btn-sm owner-btn-warn",
    route: /** @type {"resume" | "comment"} */ ("resume"),
    decision: "revise",
    noteRequired: true,
    allowIssueToggle: false,
  }),
  Object.freeze({
    id: "reject",
    label: "Close / reject",
    buttonClass: "btn btn-sm owner-btn-danger",
    route: /** @type {"resume" | "comment"} */ ("resume"),
    decision: "reject",
    noteRequired: true,
    allowIssueToggle: false,
  }),
  Object.freeze({
    id: "note",
    label: "+ Add note / issue",
    buttonClass: "btn btn-ghost btn-sm",
    route: /** @type {"resume" | "comment"} */ ("comment"),
    decision: "",
    noteRequired: true,
    allowIssueToggle: true,
  }),
]);

/**
 * @typedef {{
 *   id: string;
 *   label: string;
 *   provider: string;
 *   url: string;
 *   sha: string;
 *   mode: "hosted" | "tunnel" | "local";
 *   visibility: "public" | "shared" | "private" | "unverified";
 *   lifecycle: "" | "ephemeral" | "persistent";
 *   author: string;
 *   trusted: boolean;
 * }} PreviewArtifact
 */

/** @param {string} repo @param {readonly string[] | undefined} allowedRepositories */
export function isRepositoryHilAllowed(repo, allowedRepositories) {
  if (document.body.dataset.hilEnabled !== "true" || !repo) return false;
  if (!Array.isArray(allowedRepositories)) return true;
  const lower = repo.toLowerCase();
  return allowedRepositories.some((entry) => String(entry).toLowerCase() === lower);
}

/** @param {unknown} rawUrl */
export function sanitizeRemoteHttpsUrl(rawUrl) {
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
export function sanitizeLocalLoopbackUrl(rawUrl) {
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

/**
 * @param {unknown} raw
 * @param {string} url
 * @param {"hosted" | "tunnel" | "local"} mode
 * @param {boolean} trusted
 * @returns {"public" | "shared" | "private" | "unverified"}
 */
export function resolvePreviewVisibility(raw, url, mode, trusted = true) {
  if (!trusted) return "unverified";
  const clean = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (clean === "public" || clean === "shared" || clean === "private") return clean;
  if (mode === "local") return "private";
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (host === "127.0.0.1") return "private";
    if (host.includes("-previews-shared.") || host.includes("-shared.")) return "shared";
    if (host.includes("-previews-private.") || host.includes("-private.")) return "private";
  } catch {
    return "public";
  }
  return "public";
}

/** @param {unknown} raw @param {boolean} trusted @param {"hosted" | "tunnel" | "local"} mode */
function resolveArtifactLabel(raw, trusted, mode) {
  if (!trusted) return "Unverified preview";
  const clean = typeof raw === "string" ? raw.trim() : "";
  if (clean && SAFE_LABEL_RE.test(clean)) return clean;
  if (mode === "local") return "Local dev preview";
  if (mode === "tunnel") return "Tunnel preview";
  return "Preview Ready";
}

/**
 * @param {any} raw
 * @param {number} index
 * @returns {PreviewArtifact | null}
 */
function normalizeServerPreview(raw, index) {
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
  const visibility = resolvePreviewVisibility(raw.visibility, url, mode, trusted);
  const label = resolveArtifactLabel(raw.label, trusted, mode);
  return {
    id: `marker-${index}-${provider}`,
    label,
    provider,
    url,
    sha,
    mode,
    visibility,
    lifecycle,
    author,
    trusted,
  };
}

/**
 * @param {Record<string, unknown>} rawFallback
 * @param {Set<string>} seenUrls
 * @returns {PreviewArtifact[]}
 */
function collectFallbackArtifacts(rawFallback, seenUrls) {
  /** @type {PreviewArtifact[]} */
  const out = [];
  const specs = /** @type {const} */ ([
    ["hosted", sanitizeRemoteHttpsUrl(rawFallback.hosted), Boolean(rawFallback.hostedTrusted)],
    ["tunnel", sanitizeRemoteHttpsUrl(rawFallback.tunnel), Boolean(rawFallback.tunnelTrusted)],
    ["local", sanitizeLocalLoopbackUrl(rawFallback.local), Boolean(rawFallback.localTrusted)],
  ]);
  for (const [mode, url, trusted] of specs) {
    if (!url || seenUrls.has(url)) continue;
    seenUrls.add(url);
    out.push({
      id: `fallback-${mode}`,
      label: resolveArtifactLabel("", trusted, mode),
      provider: mode === "local" ? "localhost" : mode,
      url,
      sha: "",
      mode,
      visibility: resolvePreviewVisibility("", url, mode, trusted),
      lifecycle: "",
      author: "",
      trusted,
    });
  }
  return out;
}

/**
 * Resolve `1..N` deduplicated, sanitized preview artifacts from server-normalized
 * `entity.previews` and fallback `entity.previewUrls` (trusted entries first).
 * @param {any} entity
 * @returns {PreviewArtifact[]}
 */
export function resolvePreviewArtifacts(entity) {
  /** @type {PreviewArtifact[]} */
  const normalized = [];
  const seenUrls = new Set();
  if (Array.isArray(entity?.previews)) {
    entity.previews.forEach((/** @type {any} */ item, /** @type {number} */ idx) => {
      const parsed = normalizeServerPreview(item, idx);
      if (!parsed || seenUrls.has(parsed.url)) return;
      seenUrls.add(parsed.url);
      normalized.push(parsed);
    });
  }
  const rawFallback =
    entity?.previewUrls && typeof entity.previewUrls === "object" ? entity.previewUrls : {};
  const combined = [...normalized, ...collectFallbackArtifacts(rawFallback, seenUrls)];
  return [...combined.filter((item) => item.trusted), ...combined.filter((item) => !item.trusted)];
}

/**
 * Consume server-normalized preview deployments (`entity.previews`) and fallback URLs
 * (`entity.previewUrls`) without duplicating parser/allowlist rules or inventing 404 URLs.
 * @param {any} entity
 */
export function detectPreviewState(entity) {
  const artifacts = resolvePreviewArtifacts(entity);
  const livePreview = artifacts.find((a) => a.id.startsWith("marker-")) ?? null;
  const hostedItem = artifacts.find((a) => a.mode === "hosted") ?? null;
  const tunnelItem = artifacts.find((a) => a.mode === "tunnel") ?? null;
  const localItem = artifacts.find((a) => a.mode === "local") ?? null;
  const detectedMode = artifacts[0]?.mode ?? "";
  return {
    artifacts,
    local: localItem?.url ?? "",
    tunnel: tunnelItem?.url ?? "",
    hosted: hostedItem?.url ?? "",
    trustedSlots: {
      local: Boolean(localItem?.trusted),
      tunnel: Boolean(tunnelItem?.trusted),
      hosted: Boolean(hostedItem?.trusted),
    },
    detectedLive: artifacts.length > 0,
    detectedMode,
    livePreview,
  };
}

/**
 * Build a copyable invite message suitable for phone and desktop reviewers.
 * @param {PreviewArtifact} artifact
 * @param {{ repository?: string; number?: number }} [context]
 */
export function formatPreviewShareInvite(artifact, context = {}) {
  const ref =
    context.repository && context.number ? ` (${context.repository}#${context.number})` : "";
  if (!artifact.trusted) {
    return `[UNVERIFIED EXTERNAL LINK]${ref} Confirm host before opening: ${artifact.url}`;
  }
  const vis = PREVIEW_VISIBILITY_SPECS[artifact.visibility]?.label ?? artifact.visibility;
  return `${artifact.label}${ref} [${vis}] (works on phone & desktop): ${artifact.url}`;
}

/** @param {string} key @param {string} [val] */
export function syncPreviewDraft(key, val) {
  try {
    if (val === undefined) return window.sessionStorage.getItem(key) || "";
    if (val) window.sessionStorage.setItem(key, val);
    else window.sessionStorage.removeItem(key);
  } catch {
    void 0;
  }
  return "";
}

/** @param {string} text @param {string} okMsg @param {(msg: string, tone: string, opts?: any) => void} notify */
export function copyPreviewText(text, okMsg, notify) {
  if (!text) return;
  if (!navigator.clipboard?.writeText) {
    notify("Clipboard unavailable in this browser context.", "warn");
    return;
  }
  void navigator.clipboard
    .writeText(text)
    .then(() => notify(okMsg, "ok"))
    .catch(() => notify("Clipboard write failed; copy the URL manually.", "warn"));
}

/** @param {(typeof OWNER_ACTIONS)[number]} spec @param {boolean} asIssue */
export function resolveOwnerSubmitLabel(spec, asIssue) {
  if (spec.allowIssueToggle && asIssue) return "File new issue";
  if (spec.route === "comment") return "Post note";
  return `Submit ${spec.label.toLowerCase()}`;
}

/** @param {string} raw */
export function sanitizeUntrustedText(raw) {
  return raw
    .replaceAll("<!--", "<\\!--")
    .replaceAll("-->", "--\\>")
    .replace(/<\/\s*untrusted-reviewer-feedback\b[^>]*>/giu, "<\\/untrusted-reviewer-feedback>")
    .trim();
}

/**
 * Build ADR-0010 framed feedback payload for owner PR/issue decisions, notes, or filed issues.
 * @param {{
 *   actionLabel: string;
 *   note: string;
 *   isPlainNote?: boolean;
 *   primaryUrl?: string;
 *   primaryArtifact?: PreviewArtifact | null;
 *   wrapUntrusted?: boolean;
 * }} opts
 */
export function buildOwnerActionBody(opts) {
  /** @type {string[]} */
  const lines = opts.isPlainNote ? [] : [`Decision: **${opts.actionLabel}**`];
  const url = opts.primaryUrl || opts.primaryArtifact?.url || "";
  if (url) {
    const tag = opts.primaryArtifact?.sha
      ? `${opts.primaryArtifact.provider} @ ${opts.primaryArtifact.sha.slice(0, 7)}`
      : opts.primaryArtifact?.mode || "preview";
    lines.push(`Preview (${tag}): ${url}`);
  }
  const safeNote = sanitizeUntrustedText(String(opts.note || ""));
  if (safeNote) {
    const shouldWrap = opts.wrapUntrusted ?? false;
    lines.push(
      shouldWrap
        ? `<untrusted-reviewer-feedback>\n${safeNote}\n</untrusted-reviewer-feedback>`
        : safeNote,
    );
  }
  return lines.join("\n\n");
}

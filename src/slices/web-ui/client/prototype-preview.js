import {
  buildPreviewFeedbackBody,
  detectPreviewState,
  PROTOTYPE_DECISIONS,
  renderLivePreviewCard,
  syncPrivacyBadge,
} from "./prototype-preview-live.js";
import { createPrototypeStage } from "./prototype-stage-overlay.js";
import { apiJson, errMsg, formatClientHilHint, mk, mkBtn } from "./terminal-workspace-helpers.js";

const MAX_COMMENT_CHARS = 2000;

const HOSTING_MODES = Object.freeze([
  {
    id: "local",
    label: "Local dev",
    privacy: "Localhost only · zero external exposure",
    emptyText: "No local dev URL detected for this item.",
    tone: "ok",
  },
  {
    id: "tunnel",
    label: "Quick Tunnel",
    privacy: "Unlisted public · ephemeral · 200 req · no SSE",
    emptyText: "No Quick Tunnel preview URL detected for this item.",
    tone: "warn",
  },
  {
    id: "hosted",
    label: "Hosted preview",
    privacy: "Access-gated or static preview · persistent per commit",
    emptyText: "No hosted preview URL detected for this item.",
    tone: "info",
  },
]);

/** @param {string} key @param {string} [val] */
function syncDraft(key, val) {
  try {
    if (val === undefined) return window.sessionStorage.getItem(key) || "";
    if (val) window.sessionStorage.setItem(key, val);
    else window.sessionStorage.removeItem(key);
  } catch {
    void 0;
  }
  return "";
}

/** @param {FileList | null} files */
function readAttachmentMeta(files) {
  if (!files || files.length === 0) return [];
  /** @type {Array<{ name: string; type: string; size: number }>} */
  const out = [];
  for (let i = 0; i < Math.min(files.length, 5); i += 1) {
    const f = files[i];
    if (f) out.push({ name: f.name, type: f.type, size: f.size });
  }
  return out;
}

/**
 * Render live embedded Prototype Stage + draw/pin overlay + 6 Structured Decisions feedback form.
 * @param {HTMLElement} host
 * @param {any} entity
 * @param {{ csrf: string; notify: (msg: string, tone: string, opts?: any) => void }} ctx
 */
export function renderPrototypePreview(host, entity, ctx) {
  const repo = String(entity?.repository || "");
  const num = Number(entity?.number || 0);
  if (!repo || !Number.isInteger(num) || num <= 0) {
    host.replaceChildren();
    return;
  }
  const urls = detectPreviewState(entity);
  const draftKey = `ac:proto-feedback:${repo}#${num}`;
  let activeMode = urls.detectedMode || "hosted";
  let expanded = urls.detectedLive;
  let activeDecision = PROTOTYPE_DECISIONS[2] ?? PROTOTYPE_DECISIONS[0];

  const card = mk("section", "card stack-sm");
  card.setAttribute("aria-label", "Interactive prototype preview and feedback");

  const head = mk("div", "between");
  const headText = mk("div", "stack-sm");
  headText.append(
    mk("strong", "", "Interactive prototype & structured feedback"),
    mk(
      "span",
      "muted",
      "Inspect live hosted or local previews, draw/pin feedback, and record a structured decision.",
    ),
  );
  const panel = mk("div", "proto-preview-panel");
  panel.hidden = !expanded;
  const toggleBtn = mkBtn(
    expanded ? "Hide preview" : "Open prototype preview",
    "btn btn-secondary btn-sm",
    () => {
      expanded = !expanded;
      panel.hidden = !expanded;
      toggleBtn.textContent = expanded ? "Hide preview" : "Open prototype preview";
      toggleBtn.setAttribute("aria-expanded", String(expanded));
    },
  );
  toggleBtn.setAttribute("aria-expanded", String(expanded));
  head.append(headText, toggleBtn);

  const workspace = mk("div", "proto-workspace");
  workspace.dataset.layout = "stacked";
  const stage = createPrototypeStage({
    onToggleLayout: () => {
      const next = workspace.dataset.layout === "split" ? "stacked" : "split";
      workspace.dataset.layout = next;
      return next;
    },
  });

  const modeBar = mk("div", "segmented");
  modeBar.setAttribute("role", "group");
  modeBar.setAttribute("aria-label", "Preview hosting mode");
  const urlSpan = mk("span", "", "");
  const privacyBadge = mk("span", "badge badge-ok", "");
  const openLink = /** @type {HTMLAnchorElement} */ (mk("a", "btn btn-ghost btn-sm", "Open URL"));
  openLink.target = "_blank";
  openLink.rel = "noopener noreferrer";

  const copyBtn = mkBtn("Copy link", "btn btn-ghost btn-sm", () => {
    const val = urls[/** @type {"local" | "tunnel" | "hosted"} */ (activeMode)] || "";
    if (!val) return;
    if (!navigator.clipboard?.writeText) {
      ctx.notify("Clipboard unavailable in this browser context.", "warn");
      return;
    }
    void navigator.clipboard
      .writeText(val)
      .then(() => ctx.notify("Copied preview URL.", "ok"))
      .catch(() => ctx.notify("Clipboard write failed; select URL manually.", "warn"));
  });

  /** @type {HTMLButtonElement[]} */
  const modeButtons = [];
  const syncMode = () => {
    const modeKey = /** @type {"local" | "tunnel" | "hosted"} */ (activeMode);
    const spec = HOSTING_MODES.find((m) => m.id === modeKey) ?? HOSTING_MODES[0];
    const currentUrl = urls[modeKey] || "";
    const hasUrl = currentUrl !== "";
    urlSpan.textContent = hasUrl ? currentUrl : (spec?.emptyText ?? "No preview URL detected.");
    urlSpan.className = hasUrl ? "" : "muted";
    copyBtn.disabled = !hasUrl;
    if (hasUrl) {
      openLink.href = currentUrl;
      openLink.hidden = false;
      openLink.removeAttribute("aria-disabled");
    } else {
      openLink.removeAttribute("href");
      openLink.hidden = true;
      openLink.setAttribute("aria-disabled", "true");
    }
    syncPrivacyBadge(privacyBadge, spec, modeKey, hasUrl, urls.trustedSlots);
    stage.setUrl(
      currentUrl,
      Boolean(urls.embeddableSlots?.[modeKey]) && Boolean(urls.trustedSlots?.[modeKey]),
      modeKey === "local",
    );
    for (const b of modeButtons) {
      b.setAttribute("aria-pressed", String(b.dataset.mode === activeMode));
    }
  };
  for (const m of HOSTING_MODES) {
    const b = mkBtn(m.label, "seg-btn", () => {
      activeMode = m.id;
      syncMode();
    });
    b.dataset.mode = m.id;
    modeButtons.push(b);
    modeBar.appendChild(b);
  }
  syncMode();

  const urlBar = mk("div", "proto-url-bar");
  const urlActions = mk("div", "flex-row");
  urlActions.append(copyBtn, openLink);
  urlBar.append(urlSpan, urlActions);

  const form = mk("form", "stack-sm");
  const decisionGrid = mk("div", "proto-decision-grid");
  decisionGrid.setAttribute("role", "group");
  decisionGrid.setAttribute("aria-label", "Structured prototype decision");
  /** @type {HTMLButtonElement[]} */
  const decisionBtns = [];
  const syncDecisions = () => {
    for (const btn of decisionBtns) {
      btn.setAttribute("aria-pressed", String(btn.dataset.decisionId === activeDecision?.id));
    }
  };
  for (const spec of PROTOTYPE_DECISIONS) {
    const btn = mkBtn(spec.label, "btn btn-secondary btn-sm proto-decision-btn", () => {
      activeDecision = spec;
      syncDecisions();
    });
    btn.dataset.decisionId = spec.id;
    decisionBtns.push(btn);
    decisionGrid.appendChild(btn);
  }
  syncDecisions();

  const fbId = `proto-fb-${num}`;
  const errId = `proto-fb-err-${num}`;
  const fbLabel = mk("label", "");
  fbLabel.setAttribute("for", fbId);
  fbLabel.textContent = "Feedback notes";
  const textarea = Object.assign(mk("textarea", "field-input decision-note-area"), {
    id: fbId,
    value: syncDraft(draftKey),
    placeholder:
      "Describe what to adjust or approve; pins, freehand stroke counts, and preview URL attach automatically.",
  });
  textarea.setAttribute("aria-describedby", errId);
  const errLine = mk("span", "field-error", "");
  errLine.id = errId;
  errLine.hidden = true;
  textarea.addEventListener("input", () => {
    syncDraft(draftKey, textarea.value);
    if (textarea.value.trim()) {
      textarea.removeAttribute("aria-invalid");
      errLine.hidden = true;
    }
  });

  const fileInput = Object.assign(mk("input", "field-input"), {
    type: "file",
    accept: "image/*",
    multiple: true,
  });
  const fileLabel = mk("label", "stack-sm");
  fileLabel.append(
    mk("span", "muted", "Optional local screenshot reference (metadata only)"),
    fileInput,
  );

  const hilEnabled = document.body.dataset.hilEnabled === "true";
  const submitBtn = mkBtn(
    hilEnabled ? "Submit structured decision" : formatClientHilHint("send feedback"),
    "btn btn-primary btn-sm",
    () => void 0,
  );
  submitBtn.type = "submit";
  if (!hilEnabled) submitBtn.disabled = true;

  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const note = textarea.value.trim();
    if (!note) {
      textarea.setAttribute("aria-invalid", "true");
      errLine.textContent = "Enter feedback details before submitting.";
      errLine.hidden = false;
      textarea.focus();
      return;
    }
    const chosen = activeDecision ?? PROTOTYPE_DECISIONS[0];
    if (!chosen) return;
    const currentUrl = urls[/** @type {"local" | "tunnel" | "hosted"} */ (activeMode)] || "";
    const fullBody = buildPreviewFeedbackBody({
      decisionLabel: chosen.label,
      note,
      currentUrl,
      activeMode,
      livePreview: urls.livePreview,
      pins: stage.getPins(),
      strokeCount: stage.getStrokeCount(),
      attachments: readAttachmentMeta(fileInput.files),
      wrapUntrusted: false,
    });
    if (chosen.route === "resume" && fullBody.length > MAX_COMMENT_CHARS) {
      textarea.setAttribute("aria-invalid", "true");
      errLine.textContent = `Comment with preview metadata is ${fullBody.length} characters (max ${MAX_COMMENT_CHARS}). Shorten feedback or select "New issue".`;
      errLine.hidden = false;
      textarea.focus();
      return;
    }
    submitBtn.disabled = true;
    const req =
      chosen.route === "issue"
        ? apiJson(
            "/api/hil/issue",
            "POST",
            {
              repository: repo,
              title: `Prototype feedback (${repo}#${num})`,
              body: fullBody,
              wrapUntrustedFeedback: true,
            },
            ctx.csrf,
          )
        : apiJson(
            "/api/hil/async-resume",
            "POST",
            {
              repository: repo,
              targetKind: entity.kind === "issue" ? "issue" : "pull_request",
              targetNumber: num,
              decision: chosen.decision,
              comment: fullBody,
            },
            ctx.csrf,
          );
    void req
      .then(() => {
        syncDraft(draftKey, "");
        textarea.value = "";
        fileInput.value = "";
        stage.resetAnnotations();
        ctx.notify(`Submitted "${chosen.label}" feedback to ${repo}#${num}.`, "ok");
      })
      .catch((err) => ctx.notify(`Feedback failed: ${errMsg(err)}`, "danger"))
      .finally(() => {
        submitBtn.disabled = !hilEnabled;
      });
  });

  form.append(decisionGrid, fbLabel, textarea, errLine, fileLabel, submitBtn);
  const topMeta = mk("div", "stack-sm");
  if (urls.livePreview) topMeta.appendChild(renderLivePreviewCard(urls.livePreview));
  topMeta.append(modeBar, privacyBadge, urlBar);
  workspace.append(stage.el, form);
  panel.append(topMeta, workspace);
  card.append(head, panel);
  host.replaceChildren(card);
}

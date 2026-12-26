import { detectPreviewState, renderLivePreviewCard } from "./prototype-preview-live.js";
import { apiJson, errMsg, formatClientHilHint, mk, mkBtn } from "./terminal-workspace-helpers.js";

const SVG_NS = "http://www.w3.org/2000/svg";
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

/** @param {string} tag @param {Record<string, string>} attrs */
function svgEl(tag, attrs) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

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

/**
 * @param {string} note
 * @param {string} currentUrl
 * @param {string} activeMode
 * @param {{ provider: string; url: string; sha: string } | null} livePreview
 * @param {readonly { x: number; y: number; n: number }[]} pins
 */
function buildPreviewFeedbackBody(note, currentUrl, activeMode, livePreview, pins) {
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
 * Render unified Prototype Preview + keyboard-accessible pin annotation + Quick Feedback form.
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
  /** @type {Array<{ x: number; y: number; n: number }>} */
  const pins = [];

  const card = mk("section", "card stack-sm");
  card.setAttribute("aria-label", "Interactive prototype preview and feedback");

  const head = mk("div", "between");
  const headText = mk("div", "stack-sm");
  headText.append(
    mk("strong", "", "Interactive prototype & quick feedback"),
    mk(
      "span",
      "muted",
      "Preview locally, via Quick Tunnel, or a hosted preview URL and post annotated feedback.",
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
    const spec = HOSTING_MODES.find((m) => m.id === activeMode) ?? HOSTING_MODES[0];
    const currentUrl = urls[/** @type {"local" | "tunnel" | "hosted"} */ (activeMode)] || "";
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
    if (spec) {
      privacyBadge.textContent = spec.privacy;
      privacyBadge.className = `badge badge-${spec.tone}`;
    }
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

  const stageSvg = svgEl("svg", {
    class: "proto-stage-svg",
    viewBox: "0 0 100 100",
    preserveAspectRatio: "none",
    role: "img",
    "aria-label":
      "Prototype annotation grid. Use X and Y controls below or select on grid to place pins.",
  });
  const pinChips = mk("div", "chip-group");
  const pinStatus = mk("span", "muted", "No coordinate pins attached.");
  pinStatus.setAttribute("role", "status");

  const renderPins = () => {
    stageSvg.replaceChildren(
      svgEl("rect", {
        x: "0",
        y: "0",
        width: "100",
        height: "100",
        fill: "var(--surface-elevated)",
      }),
      svgEl("line", {
        x1: "50",
        y1: "0",
        x2: "50",
        y2: "100",
        stroke: "var(--border)",
        "stroke-width": "0.5",
      }),
      svgEl("line", {
        x1: "0",
        y1: "50",
        x2: "100",
        y2: "50",
        stroke: "var(--border)",
        "stroke-width": "0.5",
      }),
    );
    pinChips.replaceChildren();
    for (const p of pins) {
      stageSvg.appendChild(
        svgEl("circle", {
          cx: String(p.x),
          cy: String(p.y),
          r: "4.2",
          fill: "var(--accent)",
          stroke: "var(--ink)",
          "stroke-width": "0.8",
        }),
      );
      const chip = mkBtn(`Pin #${p.n} (${p.x}%, ${p.y}%) ×`, "chip", () => {
        const idx = pins.indexOf(p);
        if (idx >= 0) pins.splice(idx, 1);
        renderPins();
      });
      pinChips.appendChild(chip);
    }
    pinStatus.textContent =
      pins.length > 0
        ? `${pins.length} pin(s) attached to feedback.`
        : "No coordinate pins attached.";
  };
  renderPins();

  stageSvg.addEventListener("click", (ev) => {
    const rect = stageSvg.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const x = Math.max(0, Math.min(100, Math.round(((ev.clientX - rect.left) / rect.width) * 100)));
    const y = Math.max(0, Math.min(100, Math.round(((ev.clientY - rect.top) / rect.height) * 100)));
    pins.push({ x, y, n: pins.length + 1 });
    renderPins();
  });

  const pinControls = mk("div", "proto-pin-grid");
  const xLabel = mk("label", "");
  xLabel.appendChild(mk("span", "", "Pin X (%)"));
  const xInput = Object.assign(mk("input", "field-input"), {
    type: "number",
    min: "0",
    max: "100",
    value: "50",
  });
  xLabel.appendChild(xInput);
  const yLabel = mk("label", "");
  yLabel.appendChild(mk("span", "", "Pin Y (%)"));
  const yInput = Object.assign(mk("input", "field-input"), {
    type: "number",
    min: "0",
    max: "100",
    value: "50",
  });
  yLabel.appendChild(yInput);
  const addPinBtn = mkBtn("Add pin", "btn btn-secondary btn-sm", () => {
    const x = Math.max(0, Math.min(100, Number(xInput.value) || 50));
    const y = Math.max(0, Math.min(100, Number(yInput.value) || 50));
    pins.push({ x, y, n: pins.length + 1 });
    renderPins();
  });
  pinControls.append(xLabel, yLabel, addPinBtn);

  const form = mk("form", "stack-sm");
  const fbId = `proto-fb-${num}`;
  const errId = `proto-fb-err-${num}`;
  const fbLabel = mk("label", "");
  fbLabel.setAttribute("for", fbId);
  fbLabel.textContent = "Quick feedback to GitHub";
  const textarea = Object.assign(mk("textarea", "field-input decision-note-area"), {
    id: fbId,
    value: syncDraft(draftKey),
    placeholder:
      "Describe what to adjust in the prototype; attached pins and preview mode are included automatically.",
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

  const radioRow = mk("div", "proto-radio-row");
  const rComment = Object.assign(mk("input", ""), {
    type: "radio",
    name: `fb-dest-${num}`,
    value: "comment",
    checked: true,
  });
  const rIssue = Object.assign(mk("input", ""), {
    type: "radio",
    name: `fb-dest-${num}`,
    value: "issue",
  });
  const lComment = mk("label", "");
  lComment.append(rComment, document.createTextNode("PR / issue comment"));
  const lIssue = mk("label", "");
  lIssue.append(rIssue, document.createTextNode("New triaged issue"));
  radioRow.append(lComment, lIssue);

  const hilEnabled = document.body.dataset.hilEnabled === "true";
  const submitBtn = mkBtn(
    hilEnabled ? "Send feedback to GitHub" : formatClientHilHint("send feedback"),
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
    const currentUrl = urls[/** @type {"local" | "tunnel" | "hosted"} */ (activeMode)] || "";
    const fullBody = buildPreviewFeedbackBody(note, currentUrl, activeMode, urls.livePreview, pins);
    if (!rIssue.checked && fullBody.length > MAX_COMMENT_CHARS) {
      textarea.setAttribute("aria-invalid", "true");
      errLine.textContent = `Comment with preview metadata is ${fullBody.length} characters (max ${MAX_COMMENT_CHARS}). Shorten feedback or select "New triaged issue".`;
      errLine.hidden = false;
      textarea.focus();
      return;
    }
    submitBtn.disabled = true;
    const req = rIssue.checked
      ? apiJson(
          "/api/hil/issue",
          "POST",
          {
            repository: repo,
            title: `Prototype feedback (${repo}#${num}): ${note.slice(0, 60)}`,
            body: fullBody,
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
            decision: "revise",
            comment: fullBody,
          },
          ctx.csrf,
        );
    void req
      .then(() => {
        syncDraft(draftKey, "");
        textarea.value = "";
        pins.length = 0;
        renderPins();
        ctx.notify(`Submitted prototype feedback to ${repo}#${num}.`, "ok");
      })
      .catch((err) => ctx.notify(`Feedback failed: ${errMsg(err)}`, "danger"))
      .finally(() => {
        submitBtn.disabled = !hilEnabled;
      });
  });

  form.append(fbLabel, textarea, errLine, radioRow, submitBtn);
  if (urls.livePreview) panel.appendChild(renderLivePreviewCard(urls.livePreview));
  panel.append(modeBar, privacyBadge, urlBar, stageSvg, pinControls, pinStatus, pinChips, form);
  card.append(head, panel);
  host.replaceChildren(card);
}

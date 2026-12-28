import { hasOwnerHold } from "./entity-decision-dock.js";
import {
  buildOwnerActionBody,
  copyPreviewText,
  formatPreviewShareInvite,
  isRepositoryHilAllowed,
  MAX_OWNER_COMMENT_CHARS,
  OWNER_ACTIONS,
  PREVIEW_LIFECYCLE_SPECS,
  PREVIEW_VISIBILITY_SPECS,
  resolveOwnerSubmitLabel,
  resolvePreviewArtifacts,
  syncPreviewDraft,
} from "./prototype-preview-live.js";
import { apiJson, errMsg, mk, mkBtn } from "./terminal-workspace-helpers.js";

/** @typedef {import("./prototype-preview-live.js").PreviewArtifact} PreviewArtifact */
/** @typedef {{ csrf: string; allowedRepositories?: readonly string[] | undefined; notify: (msg: string, tone: string, opts?: any) => void }} PreviewContext */

/** @param {PreviewArtifact} artifact */
function buildStatusLine(artifact) {
  const statusLine = mk("div", "preview-status-line");
  const dot = mk("span", artifact.trusted ? "preview-dot" : "preview-dot is-warn");
  dot.setAttribute("aria-hidden", "true");
  const titleEl = mk("strong", "preview-title", artifact.label);
  const visSpec =
    PREVIEW_VISIBILITY_SPECS[artifact.trusted ? artifact.visibility : "unverified"] ??
    PREVIEW_VISIBILITY_SPECS.public;
  const visBadge = mk("span", visSpec.badgeClass, visSpec.label);
  statusLine.append(dot, titleEl, visBadge);
  if (
    artifact.trusted &&
    (artifact.lifecycle === "ephemeral" || artifact.lifecycle === "persistent")
  ) {
    const lifeSpec = PREVIEW_LIFECYCLE_SPECS[artifact.lifecycle];
    statusLine.appendChild(mk("span", lifeSpec.badgeClass, lifeSpec.label));
  } else if (artifact.trusted && artifact.mode === "local") {
    statusLine.appendChild(mk("span", "badge badge-neutral", "Localhost"));
  } else if (artifact.trusted && artifact.mode === "tunnel") {
    statusLine.appendChild(mk("span", "badge badge-warn", "Quick Tunnel"));
  }
  if (artifact.sha) {
    const shaChip = mk("span", "meta-chip mono", artifact.sha.slice(0, 7));
    shaChip.title = `Preview commit ${artifact.sha}`;
    statusLine.appendChild(shaChip);
  }
  return { statusLine, visSpec };
}

/**
 * @param {PreviewArtifact} artifact
 * @param {{ repo: string; num: number; idx: number; notify: PreviewContext["notify"] }} meta
 */
function buildPreviewArtifactStrip(artifact, meta) {
  const strip = mk("div", "preview-artifact");
  strip.dataset.previewArtifactId = artifact.id;
  strip.dataset.previewVisibility = artifact.visibility;

  const row = mk("div", "preview-row");
  const { statusLine, visSpec } = buildStatusLine(artifact);
  const openLink = /** @type {HTMLAnchorElement} */ (
    mk("a", "btn btn-primary btn-sm", "Open preview ↗")
  );
  openLink.href = artifact.url;
  openLink.target = "_blank";
  openLink.rel = "noopener noreferrer";

  const primaryActions = mk("div", "preview-primary-actions");
  primaryActions.appendChild(openLink);
  row.append(statusLine, primaryActions);

  const urlPill = mk("div", "preview-url-pill");
  const urlText = mk("span", "preview-url-text", artifact.url);
  urlText.title = artifact.url;
  const urlActions = mk("div", "preview-url-actions");
  const copyBtn = mkBtn("Copy link", "btn btn-ghost btn-sm", () => {
    copyPreviewText(artifact.url, "Copied preview link.", meta.notify);
  });
  urlActions.appendChild(copyBtn);

  if (!artifact.trusted) {
    urlPill.append(urlText, urlActions);
    strip.append(row, urlPill);
    return strip;
  }

  const shareBoxId = `preview-share-${meta.num}-${meta.idx}`;
  const shareBox = mk("div", "preview-share-box");
  shareBox.id = shareBoxId;
  shareBox.hidden = true;
  const shareCopy = mk("div", "preview-share-copy");
  shareCopy.append(
    mk("strong", "", visSpec.shareHeading),
    mk("span", "muted", visSpec.shareDescription),
  );
  const copyInviteBtn = mkBtn("Copy invite text", "btn btn-secondary btn-sm", () => {
    const invite = formatPreviewShareInvite(artifact, { repository: meta.repo, number: meta.num });
    copyPreviewText(invite, "Copied share invite text.", meta.notify);
  });
  shareBox.append(shareCopy, copyInviteBtn);

  const shareBtn = mkBtn("Share", "btn btn-ghost btn-sm", () => {
    const nextHidden = !shareBox.hidden;
    shareBox.hidden = nextHidden;
    shareBtn.setAttribute("aria-expanded", String(!nextHidden));
  });
  shareBtn.setAttribute("aria-expanded", "false");
  shareBtn.setAttribute("aria-controls", shareBoxId);
  urlActions.appendChild(shareBtn);
  urlPill.append(urlText, urlActions);
  strip.append(row, urlPill, shareBox);
  return strip;
}

/**
 * Render the Option A Vercel/Linear Preview Card supporting `1..N` artifacts.
 * @param {readonly PreviewArtifact[]} artifacts
 * @param {{ repo: string; num: number; notify: PreviewContext["notify"] }} meta
 */
export function renderPreviewCard(artifacts, meta) {
  const card = mk("section", "preview-card");
  card.setAttribute("aria-label", "Preview deployments");
  card.dataset.previewCount = String(artifacts.length);
  artifacts.forEach((artifact, idx) => {
    card.appendChild(buildPreviewArtifactStrip(artifact, { ...meta, idx }));
  });
  return card;
}

/**
 * Render the decoupled Owner Actions bar with progressive note/issue disclosure.
 * Returns `null` when HIL mutations are disabled or disallowed for this repository.
 * @param {any} entity
 * @param {readonly PreviewArtifact[]} artifacts
 * @param {PreviewContext} ctx
 */
export function renderOwnerActionsCard(entity, artifacts, ctx) {
  const repo = String(entity?.repository || "");
  const num = Number(entity?.number || 0);
  if (
    !isRepositoryHilAllowed(repo, ctx.allowedRepositories) ||
    !Number.isInteger(num) ||
    num <= 0
  ) {
    return null;
  }

  const held = hasOwnerHold(entity);
  const isIssue = entity?.kind === "issue";
  const targetKind = isIssue ? "issue" : "pull_request";
  const draftKey = `ac:owner-decision:${repo}#${num}`;
  /** @type {(typeof OWNER_ACTIONS)[number] | null} */
  let activeAction = null;

  const card = mk("section", "owner-actions-card");
  card.setAttribute("aria-label", "Owner actions");

  const head = mk("div", "owner-actions-head");
  head.append(
    mk(
      "span",
      "owner-actions-title",
      held ? "PR feedback" : isIssue ? "Owner issue decision" : "Owner decision (posts to GitHub)",
    ),
    mk("span", "muted", "In-app annotations live inside the preview itself"),
  );

  const btnRow = mk("div", "owner-actions-row");
  btnRow.setAttribute("role", "group");
  btnRow.setAttribute("aria-label", isIssue ? "Issue actions" : "Pull request actions");

  const drawer = mk("form", "owner-note-drawer");
  drawer.hidden = true;
  const noteId = `owner-note-${num}`;
  const errId = `owner-note-err-${num}`;
  const textarea = Object.assign(mk("textarea", "field-input decision-note-area"), {
    id: noteId,
    value: syncPreviewDraft(draftKey),
    maxLength: MAX_OWNER_COMMENT_CHARS,
    placeholder:
      "Optional note for the agent or collaborator (e.g. 'Yes, but widen the mobile padding before merging')…",
  });
  textarea.setAttribute("aria-label", "Decision note");
  textarea.setAttribute("aria-describedby", errId);

  const errLine = mk("span", "field-error", "");
  errLine.id = errId;
  errLine.hidden = true;
  textarea.addEventListener("input", () => {
    syncPreviewDraft(draftKey, textarea.value);
    if (textarea.value.trim()) {
      textarea.removeAttribute("aria-invalid");
      errLine.hidden = true;
    }
  });

  const asIssueInput = Object.assign(mk("input"), { type: "checkbox", checked: false });
  const asIssueLabel = mk("label", "owner-as-issue-toggle");
  asIssueLabel.hidden = true;
  asIssueLabel.append(asIssueInput, mk("span", "muted", "File as new issue instead of comment"));

  const submitBtn = mkBtn("Submit decision", "btn btn-primary btn-sm", () => void 0);
  submitBtn.type = "submit";
  asIssueInput.addEventListener("change", () => {
    if (activeAction) {
      submitBtn.textContent = resolveOwnerSubmitLabel(activeAction, asIssueInput.checked);
    }
  });

  /** @type {HTMLButtonElement[]} */
  const actionButtons = [];
  const syncPressed = () => {
    for (const btn of actionButtons) {
      btn.setAttribute(
        "aria-pressed",
        String(activeAction !== null && btn.dataset.actionId === activeAction.id),
      );
    }
  };

  const resetDrawer = () => {
    activeAction = null;
    asIssueInput.checked = false;
    asIssueLabel.hidden = true;
    drawer.hidden = true;
    errLine.hidden = true;
    textarea.removeAttribute("aria-invalid");
    syncPressed();
  };

  const cancelBtn = mkBtn("Cancel", "btn btn-ghost btn-sm", resetDrawer);
  const footer = mk("div", "owner-note-footer");
  const submitGroup = mk("div", "owner-actions-row");
  submitGroup.append(cancelBtn, submitBtn);
  footer.append(asIssueLabel, submitGroup);
  drawer.append(textarea, errLine, footer);

  for (const spec of OWNER_ACTIONS) {
    if (held && spec.route === "resume") continue;
    const btn = mkBtn(spec.label, spec.buttonClass, () => {
      if (activeAction?.id === spec.id && !drawer.hidden) {
        resetDrawer();
        return;
      }
      activeAction = spec;
      asIssueInput.checked = false;
      asIssueLabel.hidden = !spec.allowIssueToggle;
      drawer.hidden = false;
      errLine.hidden = true;
      textarea.removeAttribute("aria-invalid");
      submitBtn.textContent = resolveOwnerSubmitLabel(spec, false);
      textarea.focus();
      syncPressed();
    });
    btn.dataset.actionId = spec.id;
    btn.setAttribute("aria-pressed", "false");
    actionButtons.push(btn);
    btnRow.appendChild(btn);
  }

  /** @param {string} message */
  const showValidationError = (message) => {
    textarea.setAttribute("aria-invalid", "true");
    errLine.textContent = message;
    errLine.hidden = false;
    textarea.focus();
  };

  /** @param {(typeof OWNER_ACTIONS)[number]} chosen @param {string} body @param {boolean} fileAsIssue */
  const buildActionRequest = (chosen, body, fileAsIssue) => {
    if (fileAsIssue) {
      return apiJson(
        "/api/hil/issue",
        "POST",
        {
          repository: repo,
          title: `Follow-up feedback (${repo}#${num})`,
          body,
          wrapUntrustedFeedback: true,
        },
        ctx.csrf,
      );
    }
    if (chosen.route === "comment") {
      return apiJson(
        "/api/hil/comment",
        "POST",
        { repository: repo, targetKind, targetNumber: num, comment: body },
        ctx.csrf,
      );
    }
    return apiJson(
      "/api/hil/async-resume",
      "POST",
      {
        repository: repo,
        targetKind,
        targetNumber: num,
        decision: chosen.decision,
        comment: body,
      },
      ctx.csrf,
    );
  };

  /** @param {(typeof OWNER_ACTIONS)[number]} chosen @param {boolean} fileAsIssue @param {boolean} isPlainNote */
  const formatActionDone = (chosen, fileAsIssue, isPlainNote) => {
    if (fileAsIssue) return `Filed follow-up issue in ${repo}.`;
    if (isPlainNote) return `Posted note to ${repo}#${num}.`;
    return `Posted "${chosen.label}" decision to ${repo}#${num}.`;
  };

  /** @param {(typeof OWNER_ACTIONS)[number]} chosen @param {string} note @param {boolean} fileAsIssue */
  const prepareSubmissionBody = (chosen, note, fileAsIssue) => {
    if ((chosen.noteRequired || fileAsIssue) && !note) {
      showValidationError(
        fileAsIssue
          ? "Enter details before filing a new issue."
          : `Enter a note for "${chosen.label}".`,
      );
      return null;
    }
    const isPlainNote = chosen.route === "comment" && !fileAsIssue;
    const body = buildOwnerActionBody({
      actionLabel: chosen.label.replace(/^\+\s*/u, ""),
      note,
      isPlainNote,
      primaryArtifact: artifacts[0] ?? null,
      wrapUntrusted: false,
    });
    if (!fileAsIssue && body.length > MAX_OWNER_COMMENT_CHARS) {
      showValidationError(
        `Comment is ${body.length} characters (max ${MAX_OWNER_COMMENT_CHARS}). Shorten the note or file as a new issue.`,
      );
      return null;
    }
    return { body, isPlainNote };
  };

  drawer.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const chosen = activeAction;
    if (!chosen) return;
    const fileAsIssue = chosen.allowIssueToggle && asIssueInput.checked;
    const prepared = prepareSubmissionBody(chosen, textarea.value.trim(), fileAsIssue);
    if (!prepared) return;
    submitBtn.disabled = true;
    void buildActionRequest(chosen, prepared.body, fileAsIssue)
      .then(() => {
        syncPreviewDraft(draftKey, "");
        textarea.value = "";
        resetDrawer();
        ctx.notify(formatActionDone(chosen, fileAsIssue, prepared.isPlainNote), "ok");
      })
      .catch((err) => ctx.notify(`Action failed: ${errMsg(err)}`, "danger"))
      .finally(() => {
        submitBtn.disabled = false;
      });
  });

  card.append(head, btnRow, drawer);
  return card;
}

/**
 * Render the Option A Preview Card (when `1..N` artifacts exist) and the decoupled
 * Owner Actions bar (when HIL is enabled for this repository).
 * @param {HTMLElement} host
 * @param {any} entity
 * @param {PreviewContext} ctx
 */
export function renderPrototypePreview(host, entity, ctx) {
  const repo = String(entity?.repository || "");
  const num = Number(entity?.number || 0);
  if (!repo || !Number.isInteger(num) || num <= 0) {
    host.replaceChildren();
    return;
  }
  const artifacts = resolvePreviewArtifacts(entity);
  /** @type {HTMLElement[]} */
  const children = [];
  if (artifacts.length > 0) {
    children.push(renderPreviewCard(artifacts, { repo, num, notify: ctx.notify }));
  }
  const ownerActions = renderOwnerActionsCard(entity, artifacts, ctx);
  if (ownerActions) children.push(ownerActions);
  host.replaceChildren(...children);
}

import { apiJson, errMsg, mk, mkBtn, mkField, mkSel } from "./terminal-workspace-helpers.js";

const UNDO_WINDOW_MS = 5000;

export const HOLD_LABEL = "needs-human";
const FULL_SHA = /^[0-9a-f]{40}$/iu;
const SHORT_SHA_LENGTH = 12;
const MAX_NOTE_CHARS = 2000;

/** @param {any} entity */
export function hasOwnerHold(entity) {
  return (
    entity?.kind === "pull_request" &&
    Array.isArray(entity.labels) &&
    entity.labels.some((/** @type {any} */ label) => label?.name?.toLowerCase() === HOLD_LABEL)
  );
}

/**
 * @param {HTMLElement} dock
 * @param {any} entity
 * @param {string} csrf
 * @param {(msg: string, tone: string) => void} notify
 */
function renderOwnerRelease(dock, entity, csrf, notify) {
  const { repository: repo, number, headSha: expectedHeadSha } = entity;
  const header = mk("div", "decision-dock-head");
  header.append(mk("strong", "", "Owner hold"), mk("span", "mono", `${repo}#${number}`));
  const reason = mk(
    "p",
    "insp-explain",
    entity.holdReason || "The needs-human label is set. Review the PR before requesting release.",
  );
  dock.hidden = false;
  dock.replaceChildren(header, reason);
  if (typeof expectedHeadSha !== "string" || !FULL_SHA.test(expectedHeadSha)) {
    dock.append(mk("p", "ac-term-error", "Head commit unavailable. Reopen the PR to verify it."));
    return;
  }
  const shortSha = expectedHeadSha.slice(0, SHORT_SHA_LENGTH);
  const actions = mk("div", "decision-dock-actions");
  const confirmation = mk("div", "stack-sm");
  const note = Object.assign(mk("textarea", "field-input decision-note-area"), {
    maxLength: MAX_NOTE_CHARS,
    rows: 2,
  });
  const status = mk("p", "muted");
  status.setAttribute("role", "status");
  status.hidden = true;
  const open = mkBtn("Release Hold", "btn btn-primary btn-sm", () => {
    actions.hidden = true;
    confirmation.hidden = false;
    note.focus();
  });
  const cancel = mkBtn("Cancel", "btn btn-secondary btn-sm", () => {
    actions.hidden = false;
    confirmation.hidden = true;
    open.focus();
  });
  const submit = mkBtn("Confirm release", "btn btn-primary btn-sm", () => {
    if (submit.disabled) return;
    submit.disabled = true;
    cancel.disabled = true;
    note.disabled = true;
    status.textContent = "Verifying the live PR head and hold…";
    status.hidden = false;
    const rationale = note.value.trim();
    void apiJson(
      "/api/hil/release-hold",
      "POST",
      {
        repo,
        number,
        expectedHeadSha,
        ...(rationale ? { rationale } : {}),
      },
      csrf,
    )
      .then(() => {
        confirmation.hidden = true;
        status.textContent = `Release requested for ${shortSha}. Now remove ${HOLD_LABEL} on GitHub to start the CI review. CI restores it if the request is not accepted.`;
        notify(`Release requested for ${repo}#${number} at ${shortSha}.`, "ok");
      })
      .catch((error) => {
        status.textContent = errMsg(error);
        submit.disabled = false;
        cancel.disabled = false;
        note.disabled = false;
        notify(`Release request failed: ${errMsg(error)}`, "danger");
      });
  });
  const buttons = mk("div", "decision-dock-actions");
  buttons.append(submit, cancel);
  confirmation.hidden = true;
  confirmation.append(
    mk(
      "p",
      "",
      `Request release for ${shortSha}? This posts a comment and keeps the hold. CI checks it on the next review.`,
    ),
    mkField("Rationale (optional)", note),
    buttons,
  );
  actions.append(open, Object.assign(mk("code", "mono", shortSha), { title: expectedHeadSha }));
  dock.append(actions, confirmation, status);
}

/**
 * Keep SHA-bound owner release separate from checkpoint decisions.
 * @param {HTMLElement} dock
 * @param {any} entity
 * @param {string} csrf
 * @param {(msg: string, tone: string, opts?: any) => void} notify
 * @param {readonly string[]} [allowedRepositories]
 */
export function renderDecisionDock(dock, entity, csrf, notify, allowedRepositories) {
  const held = hasOwnerHold(entity);
  const hasHumanGate =
    held ||
    Boolean(entity?.handoffCheckpoint) ||
    entity?.workStatus === HOLD_LABEL ||
    (Array.isArray(entity?.labels) &&
      entity.labels.some((/** @type {any} */ l) => l?.role === "human-gate"));
  const hilEnabled = document.body.dataset.hilEnabled === "true";
  const repo = String(entity?.repository || "");
  const repoAllowed =
    !Array.isArray(allowedRepositories) ||
    allowedRepositories.some((r) => String(r).toLowerCase() === repo.toLowerCase());
  if (!hasHumanGate || !hilEnabled || !repoAllowed || !repo || !entity?.number) {
    dock.hidden = true;
    dock.replaceChildren();
    return;
  }
  if (held) {
    renderOwnerRelease(dock, entity, csrf, notify);
    return;
  }
  renderCheckpoint(dock, entity, csrf, notify);
}

/** @param {HTMLElement} dock @param {any} entity @param {string} csrf @param {(msg: string, tone: string, opts?: any) => void} notify */
function renderCheckpoint(dock, entity, csrf, notify) {
  const cp = entity.handoffCheckpoint;
  const repo = entity.repository;
  const targetKind = entity.kind === "issue" ? "issue" : "pull_request";
  const num = Number(entity.number);
  const checkpointId = typeof cp?.checkpointId === "string" ? cp.checkpointId : undefined;

  /** @param {string} decision @param {string} [comment] */
  const sendDecision = async (decision, comment) => {
    try {
      await apiJson(
        "/api/hil/async-resume",
        "POST",
        {
          repository: repo,
          targetKind,
          targetNumber: num,
          decision,
          ...(checkpointId ? { checkpointId } : {}),
          ...(comment ? { comment } : {}),
        },
        csrf,
      );
      notify(`Submitted "${decision}" decision on ${repo}#${num}.`, "ok");
    } catch (err) {
      notify(`Decision failed: ${errMsg(err)}`, "danger");
    }
  };

  dock.hidden = false;
  const head = mk("div", "decision-dock-head");
  const cpLabel = cp?.phase
    ? `Checkpoint: ${cp.phase}${cp.requestedAction ? ` · ${cp.requestedAction}` : ""}`
    : "Human decision checkpoint";
  head.append(mk("strong", "", cpLabel), mk("span", "mono muted", `${repo}#${num}`));

  const noteWrap = mk("div", "stack-sm");
  noteWrap.hidden = true;
  const noteInput = Object.assign(mk("textarea", "field-input decision-note-area"), {
    maxLength: MAX_NOTE_CHARS,
    placeholder: "Add revision guidance for the agent…",
  });
  const sendReviseBtn = mkBtn("Submit revision", "btn btn-primary btn-sm", () => {
    const note = noteInput.value.trim();
    if (!note) {
      notify("Enter a revision note before submitting.", "warn");
      return;
    }
    sendReviseBtn.disabled = true;
    void sendDecision("revise", note).finally(() => {
      sendReviseBtn.disabled = false;
      noteWrap.hidden = true;
      noteInput.value = "";
    });
  });
  noteWrap.append(noteInput, sendReviseBtn);

  const undoBar = mk("div", "undo-inline-bar");
  undoBar.setAttribute("role", "status");
  undoBar.hidden = true;
  /** @param {string} decision @param {string} verb @param {HTMLButtonElement} btn @param {string} tone */
  const scheduleWithUndo = (decision, verb, btn, tone) => {
    btn.disabled = true;
    let cancelled = false;
    const cancel = () => {
      if (cancelled) return;
      cancelled = true;
      window.clearTimeout(timer);
      btn.disabled = false;
      undoBar.hidden = true;
      undoBar.replaceChildren();
      notify(`${verb} cancelled.`, "info");
    };
    const timer = window.setTimeout(() => {
      if (cancelled) return;
      undoBar.hidden = true;
      undoBar.replaceChildren();
      void sendDecision(decision).finally(() => {
        btn.disabled = false;
      });
    }, UNDO_WINDOW_MS);
    undoBar.replaceChildren(
      mk("span", "", `${verb} ${repo}#${num} in 5s…`),
      mkBtn("Undo", "btn btn-secondary btn-sm", cancel),
    );
    undoBar.hidden = false;
    notify(`${verb} ${repo}#${num} in 5s…`, tone, {
      durationMs: UNDO_WINDOW_MS + 500,
      action: { label: "Undo", onClick: cancel },
    });
  };

  const actions = mk("div", "decision-dock-actions");
  const approveBtn = mkBtn("Approve", "btn btn-primary btn-sm", () =>
    scheduleWithUndo("approve", "Approving", approveBtn, "ok"),
  );

  const reviseBtn = mkBtn("Revise…", "btn btn-secondary btn-sm", () => {
    noteWrap.hidden = !noteWrap.hidden;
    if (!noteWrap.hidden) noteInput.focus();
  });

  const overflow = mk("details", "decision-overflow");
  const overflowSum = mk("summary", "btn btn-ghost btn-sm", "More ▾");
  const overflowMenu = mk("div", "decision-overflow-menu");
  const extraDecisions = /** @type {const} */ ([
    ["continue", "Continue"],
    ["defer", "Defer"],
    ["reject", "Reject"],
  ]);
  for (const [dec, label] of extraDecisions) {
    const itemBtn = mkBtn(
      label,
      dec === "reject" ? "btn btn-danger btn-sm" : "btn btn-ghost btn-sm",
      () => {
        overflow.open = false;
        if (dec === "reject") scheduleWithUndo("reject", "Rejecting", itemBtn, "warn");
        else void sendDecision(dec);
      },
    );
    overflowMenu.appendChild(itemBtn);
  }
  overflow.append(overflowSum, overflowMenu);

  actions.append(approveBtn, reviseBtn, overflow);
  dock.replaceChildren(head, undoBar, actions, noteWrap);
}

/** @param {any} inp @param {string} name @param {boolean} required @param {string} type */
function buildWorkflowInputControl(inp, name, required, type) {
  const defVal =
    typeof inp.defaultValue === "string"
      ? inp.defaultValue
      : typeof inp.default === "string"
        ? inp.default
        : "";
  if (Array.isArray(inp.options) && inp.options.length > 0) {
    const mapped = inp.options.map((/** @type {unknown} */ o) => [String(o), String(o)]);
    const sel = mkSel(required ? mapped : [["", "(default)"], ...mapped]);
    if (defVal) sel.value = defVal;
    return sel;
  }
  if (type === "boolean") {
    return Object.assign(mk("input"), { type: "checkbox", checked: defVal === "true" });
  }
  if (name === "task_instructions") {
    return Object.assign(mk("textarea", "field-input ad-hoc-prompt"), {
      required,
      value: defVal,
      maxLength: 4000,
      placeholder: inp.description || name,
    });
  }
  return Object.assign(mk("input", "field-input"), {
    required,
    value: defVal,
    placeholder: inp.description || `${name} (${required ? "required" : "optional"})`,
  });
}

/** @param {any} wf @param {string} entityKey @param {number} num @param {HTMLElement} wrap @param {Map<string, { el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement; required: boolean; type: string }>} extraInputs */
export function populateExtraWorkflowInputs(wf, entityKey, num, wrap, extraInputs) {
  wrap.replaceChildren();
  extraInputs.clear();
  const declared = Array.isArray(wf?.inputs) ? wf.inputs : [];
  const ordered = [...declared].sort(
    (a, b) => Number(Boolean(b?.required)) - Number(Boolean(a?.required)),
  );
  for (const inp of ordered) {
    const name = String(inp?.name ?? "");
    if (!name || (num > 0 && name === entityKey)) continue;
    const required = Boolean(inp?.required);
    const type = String(inp?.type ?? "string").toLowerCase();
    const row = mk("label", "stack-sm");
    row.appendChild(mk("span", "muted", required ? `${name} *` : `${name} (optional)`));
    const field = buildWorkflowInputControl(inp, name, required, type);
    extraInputs.set(name, { el: field, required, type });
    row.appendChild(field);
    wrap.appendChild(row);
  }
}

/** @param {any} chosenWf @param {string} entityKey @param {number} num @param {Map<string, { el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement; required: boolean; type: string }>} extraInputs */
export function collectWorkflowInputs(chosenWf, entityKey, num, extraInputs) {
  const declared = new Set(
    (Array.isArray(chosenWf?.inputs) ? chosenWf.inputs : []).map((/** @type {any} */ i) =>
      String(i?.name ?? ""),
    ),
  );
  /** @type {Record<string, string>} */
  const inputs = {};
  if (num > 0 && declared.has(entityKey)) inputs[entityKey] = String(num);
  for (const [k, meta] of extraInputs) {
    if (meta.type === "boolean" && meta.el instanceof HTMLInputElement) {
      inputs[k] = String(meta.el.checked);
      continue;
    }
    const val = meta.el.value.trim();
    if (!val) {
      if (meta.required) return { ok: false, missing: k };
      continue;
    }
    inputs[k] = val;
  }
  return { ok: true, inputs };
}

const PENDING_PREFILL_KEY = "automation-console.hil.pending-prefill";
const SIGNAL_CHANGE_IDS = new Set([
  "hil-signal-repo",
  "hil-signal-kind",
  "hil-signal-action",
  "hil-signal-field",
]);
let hilHooks = {};
let sessionState = {
  csrfToken: "",
  dispatch: false,
  signal: false,
  allowedRepositories: [],
  allowedWorkflows: [],
  allowedWorkflowsByRepo: {},
  allowedLabelsByRepo: {},
  allowedIssueFields: {},
};
let pendingAction = null;
let pendingPrefill = null;
let sessionLoaded = false;

function savePendingPrefill(opts) {
  pendingPrefill = { ...opts };
  try {
    window.sessionStorage.setItem(PENDING_PREFILL_KEY, JSON.stringify(pendingPrefill));
  } catch {
    void 0;
  }
}

function consumePendingPrefill() {
  const queued = pendingPrefill;
  pendingPrefill = null;
  try {
    const raw = window.sessionStorage.getItem(PENDING_PREFILL_KEY);
    if (!raw) return queued;
    window.sessionStorage.removeItem(PENDING_PREFILL_KEY);
    if (queued) return queued;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return queued;
  }
}

function byId(id) {
  return document.getElementById(id);
}

function normalizePositiveInt(raw) {
  const cleaned = String(raw ?? "")
    .trim()
    .replace(/^#/u, "");
  return /^[1-9]\d{0,6}$/u.test(cleaned) && Number.isSafeInteger(Number(cleaned))
    ? Number(cleaned)
    : null;
}

function setSelectOptions(selectEl, items, emptyText) {
  if (!(selectEl instanceof HTMLSelectElement)) return;
  const prev = selectEl.value;
  selectEl.replaceChildren();
  const list = Array.isArray(items) && items.length > 0 ? items : [{ value: "", label: emptyText }];
  for (const item of list) {
    const val = typeof item === "string" ? item : item.value;
    const lbl = typeof item === "string" ? item : item.label;
    selectEl.appendChild(
      Object.assign(document.createElement("option"), { value: val, textContent: lbl }),
    );
  }
  if (prev && [...selectEl.options].some((o) => o.value === prev)) selectEl.value = prev;
}

function syncWorkflowsForSelectedRepo() {
  const repo = byId("hil-dispatch-repo")?.value ?? "";
  const list = sessionState.allowedWorkflowsByRepo[repo] ?? sessionState.allowedWorkflows;
  setSelectOptions(byId("hil-dispatch-workflow"), list, "No workflows available");
}

function syncSignalChoices() {
  const repo = byId("hil-signal-repo")?.value ?? "";
  const kind = byId("hil-signal-kind")?.value ?? "issue";
  const action = byId("hil-signal-action")?.value ?? "add-label";
  const labelWrap = byId("hil-signal-label-wrap");
  const fieldWrap = byId("hil-signal-field-wrap");
  const isField = action === "set-field";
  if (labelWrap instanceof HTMLElement) labelWrap.hidden = isField;
  if (fieldWrap instanceof HTMLElement) fieldWrap.hidden = !isField;

  if (isField) {
    const fields = Object.keys(sessionState.allowedIssueFields);
    setSelectOptions(byId("hil-signal-field"), fields, "No fields");
    const chosenField = byId("hil-signal-field")?.value ?? fields[0] ?? "";
    setSelectOptions(
      byId("hil-signal-value"),
      sessionState.allowedIssueFields[chosenField] ?? [],
      "No values",
    );
    return;
  }
  const policies = sessionState.allowedLabelsByRepo[repo] ?? [];
  const filtered = policies
    .filter((p) => !Array.isArray(p.allowedTargets) || p.allowedTargets.includes(kind))
    .map((p) => p.name);
  setSelectOptions(byId("hil-signal-label"), filtered, "No labels for target");
}

function syncValidationState() {
  const dispatchBtn = byId("hil-dispatch-btn");
  if (dispatchBtn instanceof HTMLButtonElement) {
    const hasRepo = Boolean(byId("hil-dispatch-repo")?.value);
    const hasWf = Boolean(byId("hil-dispatch-workflow")?.value);
    const hasRef = Boolean((byId("hil-dispatch-ref")?.value ?? "").trim());
    dispatchBtn.disabled = !sessionState.dispatch || !hasRepo || !hasWf || !hasRef;
  }

  const numInput = byId("hil-signal-number");
  const signalBtn = byId("hil-signal-btn");
  if (numInput instanceof HTMLInputElement && signalBtn instanceof HTMLButtonElement) {
    const parsed = normalizePositiveInt(numInput.value);
    const hasRaw = numInput.value.trim().length > 0;
    numInput.setAttribute("aria-invalid", String(hasRaw && parsed === null));
    signalBtn.disabled = !sessionState.signal || !byId("hil-signal-repo")?.value || parsed === null;
  }
}

function setFeedback(text, tone, linkUrl = null) {
  const el = byId("hil-feedback");
  if (el) {
    el.className = `hil-feedback ${tone}`;
    el.replaceChildren(document.createTextNode(text));
    if (linkUrl) {
      const a = Object.assign(document.createElement("a"), {
        href: linkUrl,
        target: "_blank",
        rel: "noopener noreferrer",
        className: "action-link",
        textContent: "View on GitHub",
      });
      el.append(" ", a);
    }
  }
  hilHooks.showToast?.(text, tone, linkUrl ? { label: "View on GitHub", url: linkUrl } : null);
}

async function submitHilRequest(path, payload, btnId) {
  const btn = byId(btnId);
  const prevLabel = btn instanceof HTMLButtonElement ? btn.textContent : "";
  if (btn instanceof HTMLButtonElement) {
    btn.disabled = true;
    btn.setAttribute("aria-busy", "true");
    btn.textContent = "Sending...";
  }
  try {
    const res = await fetch(path, {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        "X-Console-Token": sessionState.csrfToken,
      },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) {
      const msg = data?.hint ? `${data.error} (${data.hint})` : data?.error || `HTTP ${res.status}`;
      setFeedback(`Refused (${res.status}): ${msg}`, "danger");
      return;
    }
    const link = data?.event?.deepLinks?.[0]?.url ?? null;
    const summary = payload.workflow
      ? `Dispatched ${payload.workflow} on ${payload.repository}@${payload.ref}`
      : `Applied ${payload.action} on ${payload.repository} #${payload.targetNumber}`;
    setFeedback(
      summary,
      "ok",
      typeof link === "string" && link.startsWith("https://") ? link : null,
    );
  } catch (err) {
    setFeedback(`HIL request failed: ${String(err)}`, "danger");
  } finally {
    if (btn instanceof HTMLButtonElement) {
      btn.setAttribute("aria-busy", "false");
      btn.textContent = prevLabel;
    }
    syncValidationState();
  }
}

function requestConfirmation(summary, onConfirm) {
  const dialog = byId("hil-confirm-dialog");
  const msg = byId("hil-confirm-summary");
  if (!(dialog instanceof HTMLDialogElement) || !msg) {
    onConfirm();
    return;
  }
  pendingAction = onConfirm;
  msg.textContent = summary;
  dialog.showModal();
}

function toggleHilFormsVisibility(active) {
  for (const fs of document.querySelectorAll("#hil-controls fieldset")) {
    if (fs instanceof HTMLFieldSetElement) fs.disabled = !active;
  }
  const targets = byId("hil-forms-body")
    ? [byId("hil-forms-body")]
    : [...document.querySelectorAll("#hil-controls .hil-grid, #hil-controls form")];
  for (const el of targets) {
    if (el instanceof HTMLElement) {
      el.hidden = !active;
      el.style.display = active ? "" : "none";
    }
  }
}

function setRepoOptions() {
  for (const id of ["hil-dispatch-repo", "hil-signal-repo"]) {
    setSelectOptions(byId(id), sessionState.allowedRepositories, "No allowlisted repositories");
  }
}

function hydrateHilControls() {
  if (!byId("hil-controls")) return;
  if (!sessionLoaded) {
    void loadSession();
    return;
  }
  const active = sessionState.dispatch || sessionState.signal;
  const statusEl = byId("hil-session-status");
  if (statusEl) {
    statusEl.textContent = active
      ? `HIL active (${sessionState.allowedRepositories.length} allowlisted)`
      : "Read-only mode (configure --hil-repo to enable actions)";
  }
  toggleHilFormsVisibility(active);
  setRepoOptions();
  syncHilRepoScope(hilHooks.getActiveRepoScope?.() ?? "");
  syncWorkflowsForSelectedRepo();
  syncSignalChoices();
  syncValidationState();
  const queued = consumePendingPrefill();
  if (queued) prefillHil(queued);
}

function applySessionPayload(data) {
  sessionState = {
    csrfToken: typeof data.csrfToken === "string" ? data.csrfToken : "",
    dispatch: Boolean(data.capabilities?.dispatch),
    signal: Boolean(data.capabilities?.signal),
    allowedRepositories: Array.isArray(data.allowedRepositories) ? data.allowedRepositories : [],
    allowedWorkflows: Array.isArray(data.allowedWorkflows) ? data.allowedWorkflows : [],
    allowedWorkflowsByRepo: data.allowedWorkflowsByRepo ?? {},
    allowedLabelsByRepo: data.allowedLabelsByRepo ?? {},
    allowedIssueFields: data.allowedIssueFields ?? {},
  };
  sessionLoaded = true;
  hydrateHilControls();
}

async function loadSession() {
  const statusEl = byId("hil-session-status");
  try {
    const res = await fetch("/api/session", { credentials: "same-origin" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    applySessionPayload(await res.json());
  } catch (err) {
    if (!statusEl) return;
    statusEl.replaceChildren(document.createTextNode(`Session error (${String(err)}). `));
    const retry = Object.assign(document.createElement("button"), {
      type: "button",
      className: "btn-secondary",
      textContent: "Retry",
    });
    retry.addEventListener("click", () => void loadSession());
    statusEl.appendChild(retry);
  }
}

export function syncHilRepoScope(repo) {
  if (!repo || !sessionState.allowedRepositories.includes(repo)) return;
  for (const id of ["hil-dispatch-repo", "hil-signal-repo"]) {
    const sel = byId(id);
    if (sel instanceof HTMLSelectElement) sel.value = repo;
  }
  syncWorkflowsForSelectedRepo();
  syncSignalChoices();
  syncValidationState();
}

export function prefillHil(opts = {}) {
  const panel = byId("hil-controls");
  if (!(panel instanceof HTMLElement)) {
    savePendingPrefill(opts);
    const next = new URL("/?view=live", window.location.origin);
    const repo = opts.repository || (hilHooks.getActiveRepoScope?.() ?? "");
    if (repo) next.searchParams.set("repo", repo);
    const navEv = new CustomEvent("ac:navigate", { cancelable: true, detail: { href: next.href } });
    if (window.dispatchEvent(navEv)) window.location.assign(next.href);
    return;
  }
  if (opts.repository) syncHilRepoScope(opts.repository);
  const kind = byId("hil-signal-kind");
  if (kind instanceof HTMLSelectElement && opts.targetKind) kind.value = opts.targetKind;
  const num = byId("hil-signal-number");
  const cleanNum = normalizePositiveInt(opts.targetNumber);
  if (num instanceof HTMLInputElement && cleanNum !== null) num.value = String(cleanNum);
  syncSignalChoices();
  syncValidationState();
  panel.scrollIntoView({ block: "nearest" });
}

function handleDispatchSubmit() {
  const repo = byId("hil-dispatch-repo")?.value ?? "";
  const wf = byId("hil-dispatch-workflow")?.value ?? "";
  const ref = (byId("hil-dispatch-ref")?.value ?? "main").trim() || "main";
  const inputs = {};
  const issueNum = normalizePositiveInt(byId("hil-dispatch-issue")?.value);
  const prNum = normalizePositiveInt(byId("hil-dispatch-pr")?.value);
  if (issueNum !== null) inputs["issue-number"] = String(issueNum);
  if (prNum !== null) inputs["pr-number"] = String(prNum);
  requestConfirmation(`Dispatch ${wf} on ${repo} (ref ${ref})?`, () => {
    void submitHilRequest(
      "/api/hil/dispatch",
      { repository: repo, workflow: wf, ref, inputs },
      "hil-dispatch-btn",
    );
  });
}

function handleSignalSubmit() {
  const repo = byId("hil-signal-repo")?.value ?? "";
  const targetKind = byId("hil-signal-kind")?.value ?? "issue";
  const targetNumber = normalizePositiveInt(byId("hil-signal-number")?.value);
  const action = byId("hil-signal-action")?.value ?? "add-label";
  if (targetNumber === null) return;
  const extra =
    action === "set-field"
      ? {
          field: byId("hil-signal-field")?.value ?? "",
          value: byId("hil-signal-value")?.value ?? "",
        }
      : { label: byId("hil-signal-label")?.value ?? "" };
  const payload = { repository: repo, targetKind, targetNumber, action, ...extra };
  requestConfirmation(`Run ${action} on ${repo} ${targetKind} #${targetNumber}?`, () => {
    void submitHilRequest("/api/hil/signal", payload, "hil-signal-btn");
  });
}

function bindHilConfirmDialog() {
  byId("hil-confirm-cancel")?.addEventListener("click", () => {
    pendingAction = null;
    byId("hil-confirm-dialog")?.close();
  });
  byId("hil-confirm-ok")?.addEventListener("click", () => {
    const run = pendingAction;
    pendingAction = null;
    byId("hil-confirm-dialog")?.close();
    run?.();
  });
}

export function initHil(hooks = {}) {
  hilHooks = hooks;
  bindHilConfirmDialog();
  document.addEventListener("submit", (ev) => {
    const form = ev.target;
    if (!(form instanceof HTMLFormElement)) return;
    if (form.id === "hil-dispatch-form") {
      ev.preventDefault();
      handleDispatchSubmit();
    } else if (form.id === "hil-signal-form") {
      ev.preventDefault();
      handleSignalSubmit();
    }
  });
  document.addEventListener("change", (ev) => {
    const id = ev.target instanceof HTMLElement ? ev.target.id : "";
    if (id === "hil-dispatch-repo") syncWorkflowsForSelectedRepo();
    if (SIGNAL_CHANGE_IDS.has(id)) syncSignalChoices();
    syncValidationState();
  });
  document.addEventListener("input", (ev) => {
    if (ev.target instanceof HTMLElement && ev.target.closest("#hil-controls"))
      syncValidationState();
  });
  document.addEventListener("click", (ev) => {
    const btn = ev.target instanceof Element ? ev.target.closest("[data-hil-prefill]") : null;
    if (!btn) return;
    prefillHil({
      repository: btn.getAttribute("data-hil-repo") ?? "",
      targetKind: btn.getAttribute("data-hil-kind") ?? "pull_request",
      targetNumber: btn.getAttribute("data-hil-number") ?? "",
    });
  });
  window.addEventListener("ac:fragment-swapped", () => hydrateHilControls());
  void loadSession();
}

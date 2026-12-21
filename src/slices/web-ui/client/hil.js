import {
  isCsrfRejection,
  normalizePositiveInt,
  parseHilSession,
  renderFeedbackBanner,
  renderSessionError,
  setFieldError,
  setFormSummaryError,
  setSelectOptions,
  signalLabelDescription,
  syncSignalActionAvailability,
  updateFeedforwardHint,
  validateOptionalIntInput,
  validateRequiredIntInput,
  workflowDescription,
} from "./hil-validation.js";
import { closeOverlay, openOverlay } from "./overlays.js";

const PENDING_PREFILL_KEY = "automation-console.hil.pending-prefill";
const SIGNAL_IDS = new Set([
  "hil-signal-repo",
  "hil-signal-kind",
  "hil-signal-action",
  "hil-signal-field",
  "hil-signal-label",
]);

let hilHooks = {};
let sessionState = parseHilSession({});
let pendingAction = null;
let pendingPrefill = null;
let sessionLoaded = false;

const byId = (id) => document.getElementById(id);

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
    const parsed = queued ?? JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return queued;
  }
}

export function getSessionCsrfToken() {
  return sessionState.csrfToken;
}

function syncWorkflowsForSelectedRepo() {
  const repo = byId("hil-dispatch-repo")?.value ?? "";
  const wfSelect = byId("hil-dispatch-workflow");
  setSelectOptions(
    wfSelect,
    sessionState.allowedWorkflowsByRepo[repo] ?? sessionState.allowedWorkflows,
    "No workflows available",
  );
  if (wfSelect instanceof HTMLSelectElement) {
    updateFeedforwardHint(
      "hil-dispatch-workflow-hint",
      wfSelect,
      workflowDescription(wfSelect.value),
    );
  }
}

function syncSignalChoices() {
  const repo = byId("hil-signal-repo")?.value ?? "";
  const kind = byId("hil-signal-kind")?.value ?? "issue";
  syncSignalActionAvailability(byId("hil-signal-action"), kind);
  const isField = (byId("hil-signal-action")?.value ?? "add-label") === "set-field";
  const labelWrap = byId("hil-signal-label-wrap");
  const fieldWrap = byId("hil-signal-field-wrap");
  if (labelWrap instanceof HTMLElement) labelWrap.hidden = isField;
  if (fieldWrap instanceof HTMLElement) fieldWrap.hidden = !isField;
  if (isField) {
    const fields = Object.keys(sessionState.allowedIssueFields);
    setSelectOptions(byId("hil-signal-field"), fields, "No fields");
    const chosen = byId("hil-signal-field")?.value ?? fields[0] ?? "";
    setSelectOptions(
      byId("hil-signal-value"),
      sessionState.allowedIssueFields[chosen] ?? [],
      "No values",
    );
    return;
  }
  const filtered = (sessionState.allowedLabelsByRepo[repo] ?? [])
    .filter((p) => !Array.isArray(p.allowedTargets) || p.allowedTargets.includes(kind))
    .map((p) => p.name);
  const labelSelect = byId("hil-signal-label");
  setSelectOptions(labelSelect, filtered, "No labels for target");
  if (labelSelect instanceof HTMLSelectElement) {
    updateFeedforwardHint(
      "hil-signal-label-hint",
      labelSelect,
      signalLabelDescription(labelSelect.value),
    );
  }
}

function syncValidationState() {
  const dispatchBtn = byId("hil-dispatch-btn");
  if (dispatchBtn instanceof HTMLButtonElement) {
    const issueOk = validateOptionalIntInput(byId("hil-dispatch-issue"), "Issue number").ok;
    const prOk = validateOptionalIntInput(byId("hil-dispatch-pr"), "PR number").ok;
    dispatchBtn.disabled =
      !sessionState.dispatch ||
      !byId("hil-dispatch-repo")?.value ||
      !byId("hil-dispatch-workflow")?.value ||
      !(byId("hil-dispatch-ref")?.value ?? "").trim() ||
      !issueOk ||
      !prOk;
  }
  const numInput = byId("hil-signal-number");
  const signalBtn = byId("hil-signal-btn");
  if (numInput instanceof HTMLInputElement && signalBtn instanceof HTMLButtonElement) {
    const hasRaw = numInput.value.trim().length > 0;
    const check = hasRaw ? validateRequiredIntInput(numInput, "Target number") : { ok: false };
    if (!hasRaw) setFieldError(numInput, "");
    const isField = (byId("hil-signal-action")?.value ?? "add-label") === "set-field";
    const payloadOk = isField
      ? Boolean(byId("hil-signal-field")?.value && byId("hil-signal-value")?.value)
      : Boolean(byId("hil-signal-label")?.value);
    signalBtn.disabled =
      !sessionState.signal || !byId("hil-signal-repo")?.value || !check.ok || !payloadOk;
  }
}

function setFeedback(text, tone, opts = null) {
  renderFeedbackBanner(byId("hil-feedback"), text, tone, opts);
  hilHooks.showToast?.(text, tone, opts);
}

function reportHilSuccess(data, payload) {
  const link = data?.event?.deepLinks?.[0]?.url;
  const summary = payload.workflow
    ? `Dispatched ${payload.workflow} on ${payload.repository}@${payload.ref}`
    : `Applied ${payload.action} on ${payload.repository} #${payload.targetNumber}`;
  const linkOpt =
    typeof link === "string" && link.startsWith("https://")
      ? { label: "View on GitHub", url: link }
      : null;
  setFeedback(summary, "ok", linkOpt);
}

async function submitHilRequest(path, payload, btnId) {
  const btn = byId(btnId);
  const prevLabel = btn instanceof HTMLButtonElement ? btn.textContent : "";
  if (btn instanceof HTMLButtonElement) {
    btn.disabled = true;
    btn.setAttribute("aria-busy", "true");
    btn.textContent = "Sending…";
  }
  try {
    const res = await fetch(path, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", "X-Console-Token": sessionState.csrfToken },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => null);
    if (isCsrfRejection(res, data)) {
      await loadSession();
      setFeedback("Session refreshed after token expiry.", "warn", {
        durationMs: 9000,
        action: {
          label: "Session refreshed. Retry",
          onClick: () => void submitHilRequest(path, payload, btnId),
        },
      });
      return;
    }
    if (!res.ok) {
      const msg = data?.hint ? `${data.error} (${data.hint})` : data?.error || `HTTP ${res.status}`;
      setFeedback(`Refused (${res.status}): ${msg}`, "danger");
      return;
    }
    reportHilSuccess(data, payload);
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
  openOverlay({
    id: "hil-confirm",
    el: dialog,
    modal: true,
    onClose: () => {
      pendingAction = null;
    },
  });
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
  for (const fs of document.querySelectorAll("#hil-controls fieldset")) {
    if (fs instanceof HTMLFieldSetElement) fs.disabled = !active;
  }
  const formsBody = byId("hil-forms-body");
  if (formsBody instanceof HTMLElement) formsBody.hidden = !active;
  for (const id of ["hil-dispatch-repo", "hil-signal-repo"]) {
    setSelectOptions(byId(id), sessionState.allowedRepositories, "No allowlisted repositories");
  }
  syncHilRepoScope(hilHooks.getActiveRepoScope?.() ?? "");
  syncWorkflowsForSelectedRepo();
  syncSignalChoices();
  syncValidationState();
  const queued = consumePendingPrefill();
  if (queued) prefillHil(queued);
}

export async function loadSession() {
  const statusEl = byId("hil-session-status");
  try {
    const res = await fetch("/api/session", { credentials: "same-origin" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json().catch(() => null);
    if (!data || typeof data !== "object") throw new Error("Invalid session payload");
    sessionState = parseHilSession(data);
    sessionLoaded = true;
    hydrateHilControls();
    return sessionState.csrfToken;
  } catch (err) {
    renderSessionError(statusEl, err, () => void loadSession());
    return "";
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

function handleDispatchSubmit(form) {
  const repo = byId("hil-dispatch-repo")?.value ?? "";
  const wf = byId("hil-dispatch-workflow")?.value ?? "";
  const ref = (byId("hil-dispatch-ref")?.value ?? "main").trim() || "main";
  const issueCheck = validateOptionalIntInput(byId("hil-dispatch-issue"), "Issue number");
  const prCheck = validateOptionalIntInput(byId("hil-dispatch-pr"), "PR number");
  if (!issueCheck.ok || !prCheck.ok) {
    setFormSummaryError(form, "Fix highlighted numeric fields before dispatching.");
    return;
  }
  setFormSummaryError(form, "");
  const inputs = {};
  if (issueCheck.value !== null) inputs["issue-number"] = String(issueCheck.value);
  if (prCheck.value !== null) inputs["pr-number"] = String(prCheck.value);
  requestConfirmation(`Dispatch ${wf} on ${repo} (ref ${ref})?`, () => {
    void submitHilRequest(
      "/api/hil/dispatch",
      { repository: repo, workflow: wf, ref, inputs },
      "hil-dispatch-btn",
    );
  });
}

function handleSignalSubmit(form) {
  const repo = byId("hil-signal-repo")?.value ?? "";
  const targetKind = byId("hil-signal-kind")?.value ?? "issue";
  const numCheck = validateRequiredIntInput(byId("hil-signal-number"), "Target number");
  if (!numCheck.ok || numCheck.value === null) {
    setFormSummaryError(form, "Enter a valid positive issue or pull request number.");
    return;
  }
  setFormSummaryError(form, "");
  const action = byId("hil-signal-action")?.value ?? "add-label";
  const extra =
    action === "set-field"
      ? {
          field: byId("hil-signal-field")?.value ?? "",
          value: byId("hil-signal-value")?.value ?? "",
        }
      : { label: byId("hil-signal-label")?.value ?? "" };
  const payload = { repository: repo, targetKind, targetNumber: numCheck.value, action, ...extra };
  requestConfirmation(`Run ${action} on ${repo} ${targetKind} #${numCheck.value}?`, () => {
    void submitHilRequest("/api/hil/signal", payload, "hil-signal-btn");
  });
}

export function initHil(hooks = {}) {
  hilHooks = hooks;
  byId("hil-confirm-cancel")?.addEventListener("click", () => closeOverlay("hil-confirm"));
  byId("hil-confirm-ok")?.addEventListener("click", () => {
    const run = pendingAction;
    pendingAction = null;
    closeOverlay("hil-confirm");
    run?.();
  });
  document.addEventListener("submit", (ev) => {
    const form = ev.target;
    if (!(form instanceof HTMLFormElement)) return;
    if (form.id === "hil-dispatch-form") {
      ev.preventDefault();
      handleDispatchSubmit(form);
    } else if (form.id === "hil-signal-form") {
      ev.preventDefault();
      handleSignalSubmit(form);
    }
  });
  document.addEventListener("change", (ev) => {
    const id = ev.target instanceof HTMLElement ? ev.target.id : "";
    if (id === "hil-dispatch-repo") syncWorkflowsForSelectedRepo();
    if (id === "hil-dispatch-workflow" && ev.target instanceof HTMLSelectElement) {
      updateFeedforwardHint(
        "hil-dispatch-workflow-hint",
        ev.target,
        workflowDescription(ev.target.value),
      );
    }
    if (SIGNAL_IDS.has(id)) syncSignalChoices();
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

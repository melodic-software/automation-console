import { makeBtn } from "./overlays.js";

const WORKFLOW_DESCRIPTIONS = Object.freeze({
  "on-issue-triage.yml": "Classify an issue and evaluate work readiness.",
  "on-triage-explore.yml": "Gather repository context and produce an issue brief.",
  "on-work-implement.yml": "Run an implementation agent for an admitted work item.",
  "on-pull-request-review.yml": "Run pull request checks, review gates, and verdict synthesis.",
  "on-pull-request-unblock.yml": "Attempt automated remediation for CI or review blockers.",
  "on-pull-request-merge.yml": "Verify merge readiness and enqueue an approved pull request.",
  "on-scheduled-sweep.yml": "Run scheduled admission and repository hygiene checks.",
  "triage-work-item.yml": "Classify an issue and evaluate work readiness.",
  "explore.yml": "Gather repository context and produce an issue brief.",
  "implement-work-item.yml": "Run an implementation agent for an admitted work item.",
  "review-pull-request.yml": "Run pull request checks, review gates, and verdict synthesis.",
  "unblock-pull-request.yml": "Attempt automated remediation for CI or review blockers.",
  "merge-pull-request.yml": "Verify merge readiness and enqueue an approved pull request.",
  "admit-work-items.yml": "Admit ready issues into active work slots.",
  "research.yml": "Run deep research and produce structured findings.",
  "simplify-code.yml": "Identify and simplify overengineered or duplicated code.",
  "tidy-code.yml": "Apply low-risk formatting and code hygiene cleanups.",
  "scan-architecture.yml": "Audit repository architecture boundaries and invariants.",
  "run-mutation-tests.yml": "Run diff-scoped mutation testing to expose test gaps.",
  "analyze-telemetry.yml": "Aggregate and analyze recent automation telemetry.",
  "run-checks.yml": "Run the repository verification and CI check suite.",
});

const SIGNAL_LABEL_DESCRIPTIONS = Object.freeze({
  "needs-exploration": "Request initial exploration and context gathering.",
  "needs-research": "Request deeper research before planning or implementation.",
  "session-owned": "Mark work item as actively owned by an interactive session.",
  "needs-human": "Pause autonomous handling until a human intervenes.",
  "do-not-merge": "Block autonomous merge until the label is removed.",
  "owner-approved": "Record owner approval for a gated pull request or issue.",
  "automerge-ready": "Mark a pull request eligible for autonomous merge.",
  "needs-human-review": "Pause autonomous handling until a human reviews.",
  "ci-hold": "Hold merge progression while investigating CI stability.",
  "priority:high": "Elevate work item priority in the admission queue.",
  "work:paused": "Pause automated execution on this work item.",
  "blocked:upstream": "Mark blocked on an external or upstream dependency.",
});

export function syncSignalActionAvailability(actionSelect, kind) {
  if (!(actionSelect instanceof HTMLSelectElement)) return;
  const fieldOpt = actionSelect.querySelector('option[value="set-field"]');
  if (fieldOpt instanceof HTMLOptionElement) fieldOpt.disabled = kind !== "issue";
  if (kind !== "issue" && actionSelect.value === "set-field") actionSelect.value = "add-label";
}

export function normalizePositiveInt(raw) {
  const cleaned = String(raw ?? "")
    .trim()
    .replace(/^#/u, "");
  return /^[1-9]\d{0,6}$/u.test(cleaned) && Number.isSafeInteger(Number(cleaned))
    ? Number(cleaned)
    : null;
}

const WORKFLOWS_WITH_INPUTS_THE_OPERATOR_FORM_LACKS = new Set(["on-automation-event.yml"]);

export function operatorFormWorkflows(names) {
  return names.filter((name) => !WORKFLOWS_WITH_INPUTS_THE_OPERATOR_FORM_LACKS.has(name));
}

export function workflowDescription(workflowId) {
  const trimmed = String(workflowId ?? "").trim();
  const base = trimmed.split("/").at(-1) ?? trimmed;
  return WORKFLOW_DESCRIPTIONS[base] ?? (base ? `Dispatch ${base} via GitHub Actions.` : "");
}

export function signalLabelDescription(label) {
  const trimmed = String(label ?? "").trim();
  return SIGNAL_LABEL_DESCRIPTIONS[trimmed] ?? (trimmed ? `Apply or remove label ${trimmed}.` : "");
}

function ensureErrorSpan(input) {
  const errId = `${input.id}-error`;
  let errEl = document.getElementById(errId);
  if (errEl) return errEl;
  errEl = document.createElement("span");
  errEl.id = errId;
  errEl.className = "field-error";
  errEl.setAttribute("role", "alert");
  errEl.hidden = true;
  input.insertAdjacentElement("afterend", errEl);
  return errEl;
}

function toggleDescribedBy(el, token, include) {
  const parts = (el.getAttribute("aria-describedby") ?? "").split(/\s+/u).filter(Boolean);
  const next = include ? [...new Set([...parts, token])] : parts.filter((id) => id !== token);
  if (next.length > 0) el.setAttribute("aria-describedby", next.join(" "));
  else el.removeAttribute("aria-describedby");
}

export function setFieldError(input, message) {
  if (!(input instanceof HTMLElement) || !input.id) return;
  const errEl = ensureErrorSpan(input);
  const hasErr = Boolean(message);
  input.setAttribute("aria-invalid", String(hasErr));
  errEl.textContent = message || "";
  errEl.hidden = !hasErr;
  toggleDescribedBy(input, errEl.id, hasErr);
}

export function setFormSummaryError(form, message) {
  if (!(form instanceof HTMLFormElement)) return;
  const summaryId = `${form.id}-summary-error`;
  let box = document.getElementById(summaryId);
  if (!message) {
    if (box) {
      box.textContent = "";
      box.hidden = true;
    }
    return;
  }
  if (!box) {
    box = document.createElement("p");
    box.id = summaryId;
    box.className = "field-error form-error-summary";
    box.setAttribute("role", "alert");
    const actions = form.querySelector(".hil-actions");
    if (actions) actions.insertAdjacentElement("beforebegin", box);
    else form.appendChild(box);
  }
  box.textContent = message;
  box.hidden = false;
}

function validateIntInput(input, label, required) {
  if (!(input instanceof HTMLInputElement)) return { ok: !required, value: null };
  const raw = input.value.trim();
  if (!raw) {
    setFieldError(input, required ? `${label} is required.` : "");
    return { ok: !required, value: null };
  }
  const parsed = normalizePositiveInt(raw);
  if (parsed === null) {
    setFieldError(input, `${label} must be a positive integer (e.g. 42).`);
    return { ok: false, value: null };
  }
  setFieldError(input, "");
  return { ok: true, value: parsed };
}

export function validateOptionalIntInput(input, label) {
  return validateIntInput(input, label, false);
}

export function validateRequiredIntInput(input, label) {
  return validateIntInput(input, label, true);
}

export function updateFeedforwardHint(hintId, anchorEl, text) {
  if (!(anchorEl instanceof HTMLElement)) return;
  let hint = document.getElementById(hintId);
  if (!hint) {
    hint = document.createElement("span");
    hint.id = hintId;
    hint.className = "field-hint";
    anchorEl.insertAdjacentElement("afterend", hint);
  }
  hint.textContent = text;
  hint.hidden = !text;
  toggleDescribedBy(anchorEl, hintId, Boolean(text));
}

export function isCsrfRejection(res, data) {
  return (
    res.status === 403 &&
    (data?.code === "FORBIDDEN_CSRF" || /csrf|token/iu.test(String(data?.error ?? "")))
  );
}

export function renderSessionError(statusEl, err, onRetry) {
  if (!statusEl) return;
  statusEl.replaceChildren(document.createTextNode(`Session error (${String(err)}). `));
  const retry = makeBtn("Retry", "btn btn-secondary btn-sm");
  retry.addEventListener("click", onRetry);
  statusEl.appendChild(retry);
}

export function setSelectOptions(selectEl, items, emptyText) {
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

export function parseHilSession(data) {
  return {
    csrfToken: typeof data.csrfToken === "string" ? data.csrfToken : "",
    dispatch: Boolean(data.capabilities?.dispatch),
    signal: Boolean(data.capabilities?.signal),
    allowedRepositories: Array.isArray(data.allowedRepositories) ? data.allowedRepositories : [],
    allowedWorkflows: Array.isArray(data.allowedWorkflows) ? data.allowedWorkflows : [],
    allowedWorkflowsByRepo: data.allowedWorkflowsByRepo ?? {},
    allowedLabelsByRepo: data.allowedLabelsByRepo ?? {},
    allowedIssueFields: data.allowedIssueFields ?? {},
    failoverWorkflow: typeof data.failoverWorkflow === "string" ? data.failoverWorkflow : "",
    failoverRepository: typeof data.failoverRepository === "string" ? data.failoverRepository : "",
    failoverTargetTiers: Array.isArray(data.failoverTargetTiers) ? data.failoverTargetTiers : [],
    failoverRollbackTier:
      typeof data.failoverRollbackTier === "string" ? data.failoverRollbackTier : "",
  };
}

export function buildHilSuccessFeedback(data, payload) {
  const link = data?.event?.deepLinks?.[0]?.url;
  const summary = payload.workflow
    ? `Dispatched ${payload.workflow} on ${payload.repository}@${payload.ref}`
    : `Applied ${payload.action} on ${payload.repository} #${payload.targetNumber}`;
  const linkOpt =
    typeof link === "string" && link.startsWith("https://")
      ? { label: "View on GitHub", url: link }
      : null;
  return { summary, linkOpt };
}

export function readPrefillButtonOpts(btn) {
  return {
    repository: btn.getAttribute("data-hil-repo") ?? "",
    targetKind: btn.getAttribute("data-hil-kind") ?? "pull_request",
    targetNumber: btn.getAttribute("data-hil-number") ?? "",
  };
}

function resolveFailoverTarget(btn, action, sessionState, selectedTier) {
  const rollbackTier =
    btn.getAttribute("data-hil-rollback-tier") || sessionState.failoverRollbackTier || "tier-0";
  if (action === "rollback") return rollbackTier;
  const trimmed = String(selectedTier ?? "").trim();
  return trimmed || sessionState.failoverTargetTiers?.[0] || "tier-1";
}

export function buildFailoverDispatchRequest(btn, sessionState, opts = {}) {
  const action = btn.getAttribute("data-hil-failover-action") ?? "";
  if (action !== "failover" && action !== "rollback") return null;
  const workflow =
    btn.getAttribute("data-hil-failover-workflow") || sessionState.failoverWorkflow || "";
  const repository =
    btn.getAttribute("data-hil-failover-repo") ||
    sessionState.failoverRepository ||
    opts.fallbackRepo ||
    sessionState.allowedRepositories[0] ||
    "";
  if (!workflow || !repository) return null;
  const targetTier = resolveFailoverTarget(btn, action, sessionState, opts.selectedTier);
  const overrideReason = String(opts.overrideReason ?? "").trim() || `hil-${action}-console`;
  const dryRun = Boolean(opts.dryRun);
  return {
    summary: `Dispatch ${workflow} (${action} -> ${targetTier}${dryRun ? ", dry-run" : ""}) on ${repository}?`,
    payload: {
      repository,
      workflow,
      ref: "main",
      inputs: {
        "target-tier": targetTier,
        "override-reason": overrideReason,
        "dry-run": dryRun ? "true" : "false",
      },
    },
  };
}

export function renderFeedbackBanner(el, text, tone, opts) {
  if (!el) return;
  el.className = `hil-feedback ${tone}`;
  el.replaceChildren(document.createTextNode(text));
  if (opts?.url) {
    el.append(
      " ",
      Object.assign(document.createElement("a"), {
        href: opts.url,
        target: "_blank",
        rel: "noopener noreferrer",
        className: "action-link",
        textContent: opts.label || "View on GitHub",
      }),
    );
  }
  if (opts?.action) {
    const btn = makeBtn(opts.action.label, "btn btn-secondary btn-sm");
    btn.addEventListener("click", opts.action.onClick);
    el.append(" ", btn);
  }
}

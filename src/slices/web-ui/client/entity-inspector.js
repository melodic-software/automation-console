import {
  ensureEntitySession,
  getRepoInventory,
  openBrowseIssuesModal,
  openNewIssueModal,
  resolveAllowedLabels,
  showEntityToast,
} from "./entity-issue-modals.js";
import { renderLiveEntityContent, syncInspectorLabelStrip } from "./entity-sections.js";
import { apiJson, errMsg, mk, mkBtn, mkSel } from "./terminal-workspace-helpers.js";

/** @type {Map<string, Set<string>>} */
const hydratedEntityLabels = new Map();

/** @param {string} repo @param {string} kind @param {number} num */
function entityCacheKey(repo, kind, num) {
  return `${repo}#${kind === "issue" ? "issue" : "pr"}:${num}`;
}

/** @param {string} repo @param {"issue" | "pr"} kind @param {number} num */
async function fetchEntity(repo, kind, num) {
  const res = /** @type {{ entity?: any }} */ (
    await apiJson(`/api/entity/${kind}?repo=${encodeURIComponent(repo)}&number=${num}`)
  );
  const entity = res?.entity;
  /** @type {Set<string>} */
  const names = new Set(
    (Array.isArray(entity?.labels) ? entity.labels : [])
      .map((/** @type {any} */ l) => String(l?.name ?? "").trim())
      .filter(Boolean),
  );
  return { entity, names };
}

/** @type {{ showToast?: (msg: string, tone: string, opts?: any) => void }} */
let inspectorHooks = {};

/** @param {string} msg @param {string} tone @param {any} [opts] */
function notifyInspector(msg, tone, opts = null) {
  if (inspectorHooks.showToast) inspectorHooks.showToast(msg, tone, opts);
  else showEntityToast(msg, /** @type {"ok" | "warn" | "danger" | "info"} */ (tone));
}

/** @param {HTMLElement} root */
async function hydrateLiveEntity(root) {
  const repo = root.dataset.itemRepo ?? "";
  const num = Number(root.dataset.itemNumber || "0");
  const kind = root.dataset.itemKind === "issue" ? "issue" : "pr";
  if (!repo || !Number.isInteger(num) || num <= 0) return;
  root.replaceChildren(mk("p", "muted", "Loading live GitHub details and activity…"));
  try {
    const [{ entity, names }, session] = await Promise.all([
      fetchEntity(repo, kind, num),
      ensureEntitySession().catch(() => ({ csrf: "" })),
    ]);
    if (entity) {
      hydratedEntityLabels.set(entityCacheKey(repo, kind, num), names);
      if (root.isConnected) {
        renderLiveEntityContent(root, entity, {
          csrf: session.csrf,
          runId: root.dataset.runId || "",
          notify: notifyInspector,
        });
      }
    }
  } catch (e) {
    if (root.isConnected) {
      root.replaceChildren(mk("p", "muted", `Live details unavailable: ${errMsg(e)}`));
    }
  }
}

/** @param {string} repo @param {"issue" | "pull_request"} kind @param {number} num */
async function ensureActiveEntityLabels(repo, kind, num) {
  const shortKind = kind === "issue" ? "issue" : "pr";
  const key = entityCacheKey(repo, shortKind, num);
  const existing = hydratedEntityLabels.get(key);
  if (existing) return existing;
  const { names } = await fetchEntity(repo, shortKind, num);
  hydratedEntityLabels.set(key, names);
  syncInspectorLabelStrip(Array.from(names));
  return names;
}

/** @param {any} label @param {{ repo: string; kind: "issue" | "pull_request"; num: number; csrf: string; activeSet: Set<string>; panel: HTMLElement }} ctx */
function createSignalLabelChip(label, ctx) {
  const chip = mkBtn(label.name, "ac-label-chip", () => {
    const pressed = chip.getAttribute("aria-pressed") === "true";
    const action = pressed ? "remove-label" : "add-label";
    chip.disabled = true;
    void apiJson(
      "/api/hil/signal",
      "POST",
      {
        repository: ctx.repo,
        targetKind: ctx.kind,
        targetNumber: ctx.num,
        action,
        label: label.name,
      },
      ctx.csrf,
    )
      .then(() => {
        chip.setAttribute("aria-pressed", String(!pressed));
        if (pressed) ctx.activeSet.delete(label.name);
        else ctx.activeSet.add(label.name);
        if (ctx.panel.isConnected) syncInspectorLabelStrip(Array.from(ctx.activeSet));
        showEntityToast(`${pressed ? "Removed" : "Applied"} label "${label.name}".`, "ok");
      })
      .catch((err) => showEntityToast(`Label update failed: ${errMsg(err)}`, "danger"))
      .finally(() => {
        chip.disabled = false;
      });
  });
  chip.setAttribute("aria-pressed", String(ctx.activeSet.has(label.name)));
  if (label.description) chip.title = `${label.role}: ${label.description}`;
  return chip;
}

/** @param {HTMLElement} trigger */
async function toggleLabelPicker(trigger) {
  const panel = document.getElementById("label-picker-panel");
  if (!panel) return;
  if (!panel.hidden) {
    panel.hidden = true;
    return;
  }
  const repo = trigger.dataset.itemRepo ?? "";
  const num = Number(trigger.dataset.itemNumber || "0");
  const kind = /** @type {"issue" | "pull_request"} */ (
    trigger.dataset.itemKind === "issue" ? "issue" : "pull_request"
  );
  if (!repo || num <= 0) {
    showEntityToast("Select a specific PR or issue to manage labels.", "warn");
    return;
  }
  panel.hidden = false;
  panel.replaceChildren(mk("p", "muted", "Loading repository labels…"));
  try {
    const [{ csrf, allowedLabelsByRepo }, activeSet, inv] = await Promise.all([
      ensureEntitySession(),
      ensureActiveEntityLabels(repo, kind, num),
      getRepoInventory(repo).catch(() => ({ labels: [] })),
    ]);
    if (!panel.isConnected || panel.hidden) return;
    const allowedLabels = resolveAllowedLabels(inv, allowedLabelsByRepo[repo] ?? [], kind);
    if (allowedLabels.length === 0) {
      panel.replaceChildren(
        mk("p", "muted", "No HIL-allowed labels configured for this target type."),
      );
      return;
    }
    const wrap = mk("div", "chip-group");
    const ctx = { repo, kind, num, csrf, activeSet, panel };
    for (const l of allowedLabels) wrap.appendChild(createSignalLabelChip(l, ctx));
    panel.replaceChildren(wrap);
  } catch (e) {
    if (panel.isConnected) panel.replaceChildren(mk("p", "ac-term-error", errMsg(e)));
  }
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
      maxLength: 8000,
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
function populateExtraWorkflowInputs(wf, entityKey, num, wrap, extraInputs) {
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
function collectWorkflowInputs(chosenWf, entityKey, num, extraInputs) {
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

/** @param {HTMLElement} trigger */
async function toggleWorkflowPicker(trigger) {
  const panel = document.getElementById("workflow-picker-panel");
  if (!panel) return;
  if (!panel.hidden) {
    panel.hidden = true;
    return;
  }
  const repo = trigger.dataset.itemRepo ?? "";
  const num = Number(trigger.dataset.itemNumber || "0");
  const kind = trigger.dataset.itemKind === "issue" ? "issue" : "pr";
  if (!repo) return;
  panel.hidden = false;
  panel.replaceChildren(mk("p", "muted", "Loading dispatchable workflows…"));
  try {
    const [{ csrf, allowedWorkflowsByRepo }, inv] = await Promise.all([
      ensureEntitySession(),
      getRepoInventory(repo),
    ]);
    if (!panel.isConnected || panel.hidden) return;
    const allowSet = Array.isArray(allowedWorkflowsByRepo[repo])
      ? new Set(allowedWorkflowsByRepo[repo])
      : null;
    const wfs = (Array.isArray(inv?.workflows) ? inv.workflows : []).filter(
      (/** @type {any} */ w) => w.dispatchable && (!allowSet || allowSet.has(String(w.fileName))),
    );
    if (wfs.length === 0) {
      panel.replaceChildren(
        mk("p", "muted", "No HIL-allowed dispatchable workflows found for this repository."),
      );
      return;
    }
    const sel = mkSel(
      wfs.map((/** @type {any} */ w) => [String(w.fileName), `${w.name} (${w.fileName})`]),
    );
    const refIn = Object.assign(mk("input"), {
      value: "main",
      placeholder: "Git ref (default: main)",
    });
    const extraWrap = mk("div", "stack-sm");
    const entityKey = kind === "issue" ? "issue-number" : "pr-number";
    /** @type {Map<string, { el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement; required: boolean; type: string }>} */
    const extraInputs = new Map();
    const syncExtras = () => {
      const wf = wfs.find((/** @type {any} */ w) => String(w.fileName) === sel.value);
      populateExtraWorkflowInputs(wf, entityKey, num, extraWrap, extraInputs);
    };
    sel.addEventListener("change", syncExtras);
    syncExtras();

    const runBtn = mkBtn("Run workflow", "btn btn-primary btn-sm", () => {
      const chosenWf = wfs.find((/** @type {any} */ w) => String(w.fileName) === sel.value);
      const collected = collectWorkflowInputs(chosenWf, entityKey, num, extraInputs);
      if (!collected.ok) {
        showEntityToast(`Required input "${collected.missing}" is empty.`, "warn");
        return;
      }
      runBtn.disabled = true;
      const chosenRef = refIn.value.trim() || "main";
      void apiJson(
        "/api/hil/dispatch",
        "POST",
        { repository: repo, workflow: sel.value, ref: chosenRef, inputs: collected.inputs },
        csrf,
      )
        .then((res) => {
          const data =
            /** @type {{ workflowRunId?: number; htmlUrl?: string; runUrl?: string }} */ (
              res ?? {}
            );
          if (data.workflowRunId) {
            window.dispatchEvent(
              new CustomEvent("ac:run-dispatched", {
                detail: { repository: repo, workflow: sel.value, ref: chosenRef, ...data },
              }),
            );
          }
          showEntityToast(
            data.workflowRunId
              ? `Dispatched ${sel.value} (#${data.workflowRunId}) on ${repo}.`
              : `Dispatched ${sel.value} on ${repo}.`,
            "ok",
          );
        })
        .catch((err) => showEntityToast(`Dispatch failed: ${errMsg(err)}`, "danger"))
        .finally(() => {
          runBtn.disabled = false;
        });
    });
    panel.replaceChildren(sel, refIn, extraWrap, runBtn);
  } catch (e) {
    if (panel.isConnected) panel.replaceChildren(mk("p", "ac-term-error", errMsg(e)));
  }
}

function clearFocusExpanded() {
  const split = document.querySelector(".workspace-split.focus-expanded");
  if (!split) return;
  split.classList.remove("focus-expanded");
  document.getElementById("item-inspector-expand")?.setAttribute("aria-pressed", "false");
}

function hydrateCurrentSheet() {
  const sheet = document.getElementById("item-inspector-sheet");
  if (!sheet || sheet.hidden) clearFocusExpanded();
  const root = document.getElementById("entity-live-root");
  if (root && root.dataset.hydrated !== "1") {
    root.dataset.hydrated = "1";
    void hydrateLiveEntity(root);
  }
}

/** @param {MouseEvent} ev @param {Element} t */
function handleInspectorClick(ev, t) {
  const expandBtn = t.closest("[data-toggle-focus-expand]");
  if (expandBtn instanceof HTMLElement) {
    ev.preventDefault();
    const next = document.querySelector(".workspace-split")?.classList.toggle("focus-expanded");
    return expandBtn.setAttribute("aria-pressed", String(Boolean(next)));
  }
  const labelBtn = t.closest("#label-picker-trigger");
  if (labelBtn instanceof HTMLElement) {
    ev.preventDefault();
    return void toggleLabelPicker(labelBtn);
  }
  const wfBtn = t.closest("#workflow-picker-trigger");
  if (wfBtn instanceof HTMLElement) {
    ev.preventDefault();
    return void toggleWorkflowPicker(wfBtn);
  }
  const newIss = t.closest("[data-new-issue-trigger]");
  if (newIss instanceof HTMLElement) {
    ev.preventDefault();
    return void openNewIssueModal(
      newIss.dataset.issueRepo || document.body.dataset.scopeRepo || "",
    );
  }
  const browseIss = t.closest("[data-browse-issues-trigger]");
  if (browseIss instanceof HTMLElement) {
    ev.preventDefault();
    void openBrowseIssuesModal(
      browseIss.dataset.issueRepo || document.body.dataset.scopeRepo || "",
    );
  }
}

/** @param {{ showToast?: (msg: string, tone: string, opts?: any) => void }} [hooks] */
export function initEntityInspector(hooks = {}) {
  inspectorHooks = hooks;
  hydrateCurrentSheet();
  window.addEventListener("ac:fragment-swapped", hydrateCurrentSheet);
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") clearFocusExpanded();
  });
  document.addEventListener("click", (ev) => {
    if (ev.target instanceof Element) handleInspectorClick(ev, ev.target);
  });
}

import {
  collectWorkflowInputs,
  HOLD_LABEL,
  populateExtraWorkflowInputs,
} from "./entity-decision-dock.js";
import {
  ensureEntitySession,
  getRepoInventory,
  openBrowseIssuesModal,
  openNewIssueModal,
  resolveAllowedLabels,
  showEntityToast,
} from "./entity-issue-modals.js";
import { renderLiveEntityContent, syncInspectorLabelStrip } from "./entity-sections.js";
import { hasModalOverlay } from "./overlays.js";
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
  root.setAttribute("aria-busy", "true");
  const skel = mk("div", "skeleton-stack");
  skel.append(mk("div", "skeleton-line"), mk("div", "skeleton-line"));
  root.replaceChildren(skel);
  try {
    const [{ entity, names }, session] = await Promise.all([
      fetchEntity(repo, kind, num),
      ensureEntitySession().catch(() => ({
        csrf: "",
        repos: /** @type {readonly string[]} */ ([]),
      })),
    ]);
    root.setAttribute("aria-busy", "false");
    if (entity) {
      hydratedEntityLabels.set(entityCacheKey(repo, kind, num), names);
      if (root.isConnected) {
        renderLiveEntityContent(root, entity, {
          csrf: session.csrf,
          allowedRepositories: session.repos,
          runId: root.dataset.runId || "",
          notify: notifyInspector,
        });
      }
    }
  } catch (e) {
    root.setAttribute("aria-busy", "false");
    if (root.isConnected) {
      const wrap = mk("div", "stack-sm");
      const retry = mkBtn("Retry", "btn btn-secondary btn-sm", () => void hydrateLiveEntity(root));
      wrap.append(mk("p", "ac-term-error", `Live details unavailable: ${errMsg(e)}`), retry);
      root.replaceChildren(wrap);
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
        syncSignalLabelChipState(chip, label, ctx.activeSet);
      });
  });
  chip.setAttribute("aria-pressed", String(ctx.activeSet.has(label.name)));
  syncSignalLabelChipState(chip, label, ctx.activeSet);
  return chip;
}

/**
 * @param {HTMLButtonElement} chip
 * @param {{ name: string; role: string; description?: string | undefined }} label
 * @param {Set<string>} activeSet
 */
function syncSignalLabelChipState(chip, label, activeSet) {
  const lockedHold = label.name.toLowerCase() === HOLD_LABEL && activeSet.has(label.name);
  chip.disabled = lockedHold;
  if (lockedHold) {
    chip.title =
      "The console never removes this label. Use Release Hold, then remove it on GitHub.";
  } else if (label.description) {
    chip.title = `${label.role}: ${label.description}`;
  } else {
    chip.title = "";
  }
}

/** @param {HTMLElement} trigger */
async function toggleLabelPicker(trigger) {
  const panel = document.getElementById("label-picker-panel");
  if (!panel) return;
  if (!panel.hidden) {
    panel.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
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
  trigger.setAttribute("aria-expanded", "true");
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

/** @param {HTMLElement} trigger */
async function toggleWorkflowPicker(trigger) {
  const panel = document.getElementById("workflow-picker-panel");
  if (!panel) return;
  if (!panel.hidden) {
    panel.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
    return;
  }
  const repo = trigger.dataset.itemRepo ?? "";
  const num = Number(trigger.dataset.itemNumber || "0");
  const kind = trigger.dataset.itemKind === "issue" ? "issue" : "pr";
  if (!repo) return;
  panel.hidden = false;
  trigger.setAttribute("aria-expanded", "true");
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
  if (!split) return false;
  split.classList.remove("focus-expanded");
  document.getElementById("item-inspector-expand")?.setAttribute("aria-pressed", "false");
  return true;
}

function closeInspectorSheet() {
  const sheet = document.getElementById("item-inspector-sheet");
  if (!sheet || sheet.hidden) return false;
  const closeLink =
    sheet.querySelector("#item-inspector-close") ??
    sheet.querySelector('a[aria-label="Close item details"]');
  if (!(closeLink instanceof HTMLElement)) return false;
  closeLink.click();
  return true;
}

function closeOpenInspectorPicker() {
  for (const [panelId, triggerId] of [
    ["label-picker-panel", "label-picker-trigger"],
    ["workflow-picker-panel", "workflow-picker-trigger"],
  ]) {
    const panel = document.getElementById(panelId);
    if (panel instanceof HTMLElement && !panel.hidden) {
      panel.hidden = true;
      const trigger = document.getElementById(triggerId);
      if (trigger instanceof HTMLElement) {
        trigger.setAttribute("aria-expanded", "false");
        trigger.focus();
      }
      return true;
    }
  }
  return false;
}

/** @param {KeyboardEvent} ev */
function handleEscapeKey(ev) {
  if (
    ev.key !== "Escape" ||
    ev.isComposing ||
    ev.keyCode === 229 ||
    ev.defaultPrevented ||
    document.querySelector("dialog[open], .ac-term-popover") ||
    hasModalOverlay()
  ) {
    return;
  }
  if (closeOpenInspectorPicker() || clearFocusExpanded() || closeInspectorSheet()) {
    ev.preventDefault();
  }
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
  document.addEventListener("keydown", handleEscapeKey);
  document.addEventListener("click", (ev) => {
    if (ev.target instanceof Element) handleInspectorClick(ev, ev.target);
  });
}

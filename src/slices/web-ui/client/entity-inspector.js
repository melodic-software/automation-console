import {
  ensureEntitySession,
  getRepoInventory,
  openBrowseIssuesModal,
  openNewIssueModal,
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

/** @param {HTMLElement} root */
async function hydrateLiveEntity(root) {
  const repo = root.dataset.itemRepo ?? "";
  const num = Number(root.dataset.itemNumber || "0");
  const kind = root.dataset.itemKind === "issue" ? "issue" : "pr";
  if (!repo || !Number.isInteger(num) || num <= 0) return;
  root.replaceChildren(mk("p", "muted", "Loading live GitHub details and activity…"));
  try {
    const res = /** @type {{ entity?: any }} */ (
      await apiJson(`/api/entity/${kind}?repo=${encodeURIComponent(repo)}&number=${num}`)
    );
    if (res?.entity) {
      const names = new Set(
        (Array.isArray(res.entity.labels) ? res.entity.labels : [])
          .map((/** @type {any} */ l) => String(l?.name ?? "").trim())
          .filter(Boolean),
      );
      hydratedEntityLabels.set(entityCacheKey(repo, kind, num), names);
      if (root.isConnected) renderLiveEntityContent(root, res.entity);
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
  const res = /** @type {{ entity?: { labels?: readonly { name?: string }[] } }} */ (
    await apiJson(`/api/entity/${shortKind}?repo=${encodeURIComponent(repo)}&number=${num}`)
  );
  const names = new Set(
    (Array.isArray(res?.entity?.labels) ? res.entity.labels : [])
      .map((l) => String(l?.name ?? "").trim())
      .filter(Boolean),
  );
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

/** @param {any} inv @param {readonly any[]} policies @param {string} kind */
function resolveAllowedLabels(inv, policies, kind) {
  const invByName = new Map(
    (Array.isArray(inv?.labels) ? inv.labels : []).map((/** @type {any} */ l) => [l.name, l]),
  );
  return policies
    .filter((p) => Array.isArray(p.allowedTargets) && p.allowedTargets.includes(kind))
    .map((p) => invByName.get(p.name) ?? { name: p.name, role: "hil-signal", description: "" });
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

/** @param {any} wf @param {string} entityKey @param {number} num @param {HTMLElement} wrap @param {Map<string, HTMLInputElement>} extraInputs */
function populateExtraWorkflowInputs(wf, entityKey, num, wrap, extraInputs) {
  wrap.replaceChildren();
  extraInputs.clear();
  const declared = Array.isArray(wf?.inputs) ? wf.inputs : [];
  for (const inp of declared) {
    const name = String(inp?.name ?? "");
    if (!name || !inp?.required || (num > 0 && name === entityKey)) continue;
    const defVal =
      typeof inp.defaultValue === "string"
        ? inp.defaultValue
        : typeof inp.default === "string"
          ? inp.default
          : "";
    const field = Object.assign(mk("input"), {
      required: true,
      value: defVal,
      placeholder: `${name} (required)`,
    });
    extraInputs.set(name, field);
    wrap.appendChild(field);
  }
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
    const { csrf, allowedWorkflowsByRepo } = await ensureEntitySession();
    const inv = await getRepoInventory(repo);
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
    /** @type {Map<string, HTMLInputElement>} */
    const extraInputs = new Map();
    const syncExtras = () => {
      const wf = wfs.find((/** @type {any} */ w) => String(w.fileName) === sel.value);
      populateExtraWorkflowInputs(wf, entityKey, num, extraWrap, extraInputs);
    };
    sel.addEventListener("change", syncExtras);
    syncExtras();

    const runBtn = mkBtn("Run workflow", "btn btn-primary btn-sm", () => {
      const chosenWf = wfs.find((/** @type {any} */ w) => String(w.fileName) === sel.value);
      const declared = new Set(
        (Array.isArray(chosenWf?.inputs) ? chosenWf.inputs : []).map((/** @type {any} */ inp) =>
          String(inp?.name ?? ""),
        ),
      );
      /** @type {Record<string, string>} */
      const inputs = {};
      if (num > 0 && declared.has(entityKey)) inputs[entityKey] = String(num);
      for (const [k, field] of extraInputs) {
        const val = field.value.trim();
        if (!val) {
          showEntityToast(`Required input "${k}" is empty.`, "warn");
          return;
        }
        inputs[k] = val;
      }
      runBtn.disabled = true;
      void apiJson(
        "/api/hil/dispatch",
        "POST",
        { repository: repo, workflow: sel.value, ref: refIn.value.trim() || "main", inputs },
        csrf,
      )
        .then(() => showEntityToast(`Dispatched ${sel.value} on ${repo}.`, "ok"))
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

function hydrateCurrentSheet() {
  const root = document.getElementById("entity-live-root");
  if (root && root.dataset.hydrated !== "1") {
    root.dataset.hydrated = "1";
    void hydrateLiveEntity(root);
  }
}

export function initEntityInspector() {
  hydrateCurrentSheet();
  window.addEventListener("ac:fragment-swapped", hydrateCurrentSheet);
  document.addEventListener("click", (ev) => {
    const t = ev.target instanceof Element ? ev.target : null;
    if (!t) return;
    const labelBtn = t.closest("#label-picker-trigger");
    if (labelBtn instanceof HTMLElement) {
      ev.preventDefault();
      void toggleLabelPicker(labelBtn);
      return;
    }
    const wfBtn = t.closest("#workflow-picker-trigger");
    if (wfBtn instanceof HTMLElement) {
      ev.preventDefault();
      void toggleWorkflowPicker(wfBtn);
      return;
    }
    const newIss = t.closest("[data-new-issue-trigger]");
    if (newIss instanceof HTMLElement) {
      ev.preventDefault();
      void openNewIssueModal(newIss.dataset.issueRepo || document.body.dataset.scopeRepo || "");
      return;
    }
    const browseIss = t.closest("[data-browse-issues-trigger]");
    if (browseIss instanceof HTMLElement) {
      ev.preventDefault();
      void openBrowseIssuesModal(
        browseIss.dataset.issueRepo || document.body.dataset.scopeRepo || "",
      );
    }
  });
}

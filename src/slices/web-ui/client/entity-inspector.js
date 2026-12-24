import {
  ensureEntitySession,
  getRepoInventory,
  openBrowseIssuesModal,
  openNewIssueModal,
  showEntityToast,
} from "./entity-issue-modals.js";
import { apiJson, errMsg, mk, mkBtn, mkSel } from "./terminal-workspace-helpers.js";

/** @type {Map<string, Set<string>>} */
const hydratedEntityLabels = new Map();

/** @param {string} repo @param {string} kind @param {number} num */
function entityCacheKey(repo, kind, num) {
  return `${repo}#${kind === "issue" ? "issue" : "pr"}:${num}`;
}

/** @param {readonly any[]} labels */
function syncInspectorLabelStrip(labels) {
  const strip = document.getElementById("inspector-label-strip");
  if (!strip) return;
  strip.replaceChildren();
  if (labels.length === 0) {
    strip.appendChild(mk("span", "muted", "No labels applied."));
    return;
  }
  for (const l of labels) {
    const name = typeof l === "string" ? l : String(l?.name ?? "");
    if (name) strip.appendChild(mk("span", "badge badge-neutral", name));
  }
}

/** @param {readonly any[]} checks */
function buildChecksSection(checks) {
  const chkSec = mk("section", "insp-section");
  chkSec.appendChild(mk("span", "insp-label", `Checks (${checks.length})`));
  const list = mk("div", "stack-sm");
  for (const c of checks.slice(0, 12)) {
    const name = String(c.name || c.context || "Check");
    const status = String(c.conclusion || c.status || c.state || "pending").toLowerCase();
    const row = mk("div", "ac-check-row");
    row.append(mk("span", "", name), mk("span", "meta-chip", status));
    list.appendChild(row);
  }
  chkSec.appendChild(list);
  return chkSec;
}

/** @param {readonly any[]} activity */
function buildActivitySection(activity) {
  const actSec = mk("section", "insp-section");
  actSec.appendChild(mk("span", "insp-label", `Activity (${activity.length})`));
  if (activity.length === 0) {
    actSec.appendChild(mk("p", "muted", "No comments or reviews recorded yet."));
    return actSec;
  }
  const list = mk("div", "ac-activity-list");
  for (const item of activity.slice(-15)) {
    const card = mk("div", "ac-activity-item");
    const head = mk("div", "ac-activity-head");
    const who = item.state ? `@${item.author} · ${item.state}` : `@${item.author}`;
    const when = item.createdAt ? new Date(item.createdAt).toLocaleString() : "";
    head.append(mk("strong", "", who), mk("span", "", when));
    card.appendChild(head);
    if (item.body) card.appendChild(mk("div", "ac-activity-body", item.body.slice(0, 600)));
    list.appendChild(card);
  }
  actSec.appendChild(list);
  return actSec;
}

/** @param {HTMLElement} root @param {any} entity */
function renderLiveEntityContent(root, entity) {
  const sheetTitle = document.querySelector("#item-inspector-sheet .inspector-sheet-title");
  if (sheetTitle && entity.title) sheetTitle.textContent = entity.title;
  if (Array.isArray(entity.labels)) syncInspectorLabelStrip(entity.labels);

  root.replaceChildren();
  const metaRow = mk("div", "badge-strip");
  if (entity.state) metaRow.appendChild(mk("span", "badge badge-info", String(entity.state)));
  if (entity.author) metaRow.appendChild(mk("span", "meta-chip", `@${entity.author}`));
  if (entity.workStatus) metaRow.appendChild(mk("span", "badge badge-warn", entity.workStatus));
  root.appendChild(metaRow);

  if (typeof entity.body === "string" && entity.body.trim()) {
    const descSec = mk("section", "insp-section");
    descSec.append(
      mk("span", "insp-label", "Description"),
      mk("div", "ac-entity-prose", entity.body.trim()),
    );
    root.appendChild(descSec);
  }

  const checks = Array.isArray(entity.checks) ? entity.checks : [];
  if (checks.length > 0) root.appendChild(buildChecksSection(checks));
  root.appendChild(buildActivitySection(Array.isArray(entity.activity) ? entity.activity : []));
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
  const kind = trigger.dataset.itemKind === "issue" ? "issue" : "pull_request";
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
    const wrap = mk("div", "chip-group");
    const invByName = new Map(
      (Array.isArray(inv?.labels) ? inv.labels : []).map((/** @type {any} */ l) => [l.name, l]),
    );
    const policies = Array.isArray(allowedLabelsByRepo[repo]) ? allowedLabelsByRepo[repo] : [];
    const allowedLabels = policies
      .filter((p) => Array.isArray(p.allowedTargets) && p.allowedTargets.includes(kind))
      .map((p) => invByName.get(p.name) ?? { name: p.name, role: "hil-signal", description: "" });
    if (allowedLabels.length === 0) {
      panel.replaceChildren(
        mk("p", "muted", "No HIL-allowed labels configured for this target type."),
      );
      return;
    }
    for (const l of allowedLabels) {
      const isOn = activeSet.has(l.name);
      const chip = mkBtn(l.name, "ac-label-chip", () => {
        const pressed = chip.getAttribute("aria-pressed") === "true";
        const action = pressed ? "remove-label" : "add-label";
        chip.disabled = true;
        void apiJson(
          "/api/hil/signal",
          "POST",
          { repository: repo, targetKind: kind, targetNumber: num, action, label: l.name },
          csrf,
        )
          .then(() => {
            chip.setAttribute("aria-pressed", String(!pressed));
            if (pressed) activeSet.delete(l.name);
            else activeSet.add(l.name);
            syncInspectorLabelStrip(Array.from(activeSet));
            showEntityToast(`${pressed ? "Removed" : "Applied"} label "${l.name}".`, "ok");
          })
          .catch((err) => showEntityToast(`Label update failed: ${errMsg(err)}`, "danger"))
          .finally(() => {
            chip.disabled = false;
          });
      });
      chip.setAttribute("aria-pressed", String(isOn));
      if (l.description) chip.title = `${l.role}: ${l.description}`;
      wrap.appendChild(chip);
    }
    panel.replaceChildren(wrap);
  } catch (e) {
    panel.replaceChildren(mk("p", "ac-term-error", errMsg(e)));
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
    panel.replaceChildren(mk("p", "ac-term-error", errMsg(e)));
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

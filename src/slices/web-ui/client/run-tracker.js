import { ensureEntitySession } from "./entity-issue-modals.js";
import { normalizeRunStatusBucket } from "./live-cards.js";
import { apiJson, errMsg, mk, mkBtn } from "./terminal-workspace-helpers.js";

const STORAGE_KEY = "automation-console.tracked-runs.v1";
const MAX_TRACKED = 20;
const VIDEO_RE = /\.(?:mp4|webm)$/iu;
const IMG_RE = /\.(?:png|jpe?g|webp)$/iu;

/**
 * @typedef {{
 *   readonly workflowRunId: number;
 *   readonly repository: string;
 *   readonly workflow: string;
 *   readonly ref: string;
 *   readonly htmlUrl?: string;
 *   readonly status: string;
 *   readonly dispatchedAt: string;
 * }} TrackedRun
 */

/** @type {{ showToast?: (msg: string, tone: string, opts?: any) => void }} */
let trackerHooks = {};
/** @type {TrackedRun[]} */
let trackedRuns = [];
/** @type {any[]} */
let latestDiscoveredRuns = [];

function loadTracked() {
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(0, MAX_TRACKED) : [];
  } catch {
    return [];
  }
}

function saveTracked() {
  try {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(trackedRuns.slice(0, MAX_TRACKED)));
  } catch {
    void 0;
  }
}

/** @param {string} msg @param {string} tone */
function notify(msg, tone) {
  trackerHooks.showToast?.(msg, tone);
}

/** @param {HTMLElement} drawer @param {string} repo @param {string} runId */
async function toggleRunArtifactsDrawer(drawer, repo, runId) {
  if (!drawer.hidden) {
    drawer.hidden = true;
    return;
  }
  drawer.hidden = false;
  drawer.replaceChildren(mk("p", "muted", "Loading run artifacts…"));
  try {
    const { csrf } = await ensureEntitySession();
    const res = /** @type {{ artifacts?: any[] }} */ (
      await apiJson(
        `/api/runs/${encodeURIComponent(repo)}/${encodeURIComponent(runId)}/artifacts`,
        "GET",
        undefined,
        csrf,
      )
    );
    const items = Array.isArray(res?.artifacts) ? res.artifacts : [];
    if (!drawer.isConnected) return;
    if (items.length === 0) {
      drawer.replaceChildren(mk("p", "muted", "No artifacts uploaded for this run."));
      return;
    }
    const list = mk("div", "stack-sm");
    for (const art of items.slice(0, 12)) {
      const row = mk("div", "run-artifact-row");
      const name = String(art.name || `artifact-${art.id}`);
      const kb = `${Math.max(1, Math.round(Number(art.sizeInBytes || 0) / 1024))} KB`;
      const meta = mk("span", "mono", `${name} (${kb})`);
      const mediaUrl = `/api/runs/${encodeURIComponent(repo)}/${encodeURIComponent(runId)}/artifacts/${encodeURIComponent(String(art.id))}/media`;
      const previewSlot = mk("div", "stack-sm");
      previewSlot.hidden = true;

      const btns = mk("div", "flex-row");
      const viewBtn = mkBtn("Preview", "btn btn-ghost btn-sm", () => {
        if (!previewSlot.hidden) {
          previewSlot.hidden = true;
          return;
        }
        previewSlot.hidden = false;
        if (VIDEO_RE.test(name) || /video|demo/iu.test(name)) {
          const v = mk("video", "evidence-video");
          v.controls = true;
          v.preload = "none";
          v.src = mediaUrl;
          previewSlot.replaceChildren(v);
          return;
        }
        if (IMG_RE.test(name) || /screenshot|image/iu.test(name)) {
          const img = mk("img", "evidence-thumb");
          img.alt = name;
          img.src = mediaUrl;
          previewSlot.replaceChildren(img);
          return;
        }
        previewSlot.replaceChildren(mk("p", "muted", "Loading text preview…"));
        void fetch(mediaUrl, {
          credentials: "same-origin",
          headers: csrf ? { "X-Console-Token": csrf } : {},
        })
          .then(async (r) => {
            if (!r.ok) throw new Error(`HTTP ${r.status}`);
            return r.text();
          })
          .then((txt) => {
            previewSlot.replaceChildren(mk("pre", "evidence-doc-pre", txt.slice(0, 12_000)));
          })
          .catch((err) => {
            previewSlot.replaceChildren(mk("p", "muted", `Preview unavailable: ${errMsg(err)}`));
          });
      });

      const delBtn = mkBtn("Delete", "btn btn-ghost btn-sm", () => {
        delBtn.disabled = true;
        void apiJson(
          `/api/hil/artifacts/${encodeURIComponent(repo)}/${encodeURIComponent(String(art.id))}`,
          "DELETE",
          undefined,
          csrf,
        )
          .then(() => {
            row.remove();
            previewSlot.remove();
            notify(`Deleted artifact ${name}.`, "ok");
          })
          .catch((err) => {
            delBtn.disabled = false;
            notify(`Delete artifact failed: ${errMsg(err)}`, "danger");
          });
      });
      btns.append(viewBtn, delBtn);
      row.append(meta, btns);
      list.append(row, previewSlot);
    }
    drawer.replaceChildren(list);
  } catch (err) {
    if (drawer.isConnected) {
      drawer.replaceChildren(mk("p", "muted", `Could not list artifacts: ${errMsg(err)}`));
    }
  }
}

/** @param {string} repo @param {number} runId @param {HTMLButtonElement} btn */
async function executeCancelRun(repo, runId, btn) {
  btn.disabled = true;
  try {
    const { csrf } = await ensureEntitySession();
    await apiJson("/api/hil/cancel-run", "POST", { repository: repo, runId }, csrf);
    trackedRuns = trackedRuns.map((r) =>
      r.workflowRunId === runId ? { ...r, status: "cancelled" } : r,
    );
    saveTracked();
    renderTrackedRuns();
    syncRunningPill();
    notify(`Cancelled run #${runId} on ${repo}.`, "ok");
  } catch (err) {
    btn.disabled = false;
    notify(`Cancel run failed: ${errMsg(err)}`, "danger");
  }
}

/** @param {string} repo @param {number} runId @param {HTMLButtonElement} btn @param {HTMLElement | null} card */
async function executeDeleteRun(repo, runId, btn, card) {
  btn.disabled = true;
  try {
    const { csrf } = await ensureEntitySession();
    await apiJson(
      `/api/hil/runs/${encodeURIComponent(repo)}/${encodeURIComponent(String(runId))}`,
      "DELETE",
      undefined,
      csrf,
    );
    trackedRuns = trackedRuns.filter((r) => r.workflowRunId !== runId);
    saveTracked();
    card?.remove();
    renderTrackedRuns();
    syncRunningPill();
    notify(`Deleted run #${runId} on ${repo}.`, "ok");
  } catch (err) {
    btn.disabled = false;
    notify(`Delete run failed: ${errMsg(err)}`, "danger");
  }
}

function renderTrackedRuns() {
  const sec = document.getElementById("tracked-runs-section");
  const list = document.getElementById("tracked-runs-list");
  if (!sec || !list) return;
  sec.hidden = trackedRuns.length === 0;
  if (trackedRuns.length === 0) {
    list.replaceChildren();
    return;
  }
  const frag = document.createDocumentFragment();
  for (const r of trackedRuns) {
    const card = mk("div", "live-event-item");
    const head = mk("div", "live-event-head");
    const bucket = normalizeRunStatusBucket(r.status);
    head.append(
      mk("strong", "mono", `#${r.workflowRunId}`),
      mk(
        "span",
        `badge badge-${bucket === "running" ? "info" : bucket === "completed" ? "ok" : "neutral"}`,
        r.status,
      ),
      mk("span", "note", `${r.repository} · ${r.workflow} (${r.ref})`),
    );
    const links = mk("div", "live-links");
    const drawer = mk("div", "run-artifacts-drawer");
    drawer.hidden = true;
    if (r.htmlUrl?.startsWith("https://")) {
      const a = mk("a", "btn btn-ghost btn-sm", "GitHub Run ↗");
      a.href = r.htmlUrl;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      links.appendChild(a);
    }
    links.appendChild(
      mkBtn("Artifacts", "btn btn-secondary btn-sm", () => {
        void toggleRunArtifactsDrawer(drawer, r.repository, String(r.workflowRunId));
      }),
    );
    if (bucket === "running") {
      const cancelBtn = mkBtn("Cancel run", "btn btn-secondary btn-sm", () => {
        void executeCancelRun(r.repository, r.workflowRunId, cancelBtn);
      });
      links.appendChild(cancelBtn);
    } else {
      const delBtn = mkBtn("Delete run", "btn btn-ghost btn-sm", () => {
        void executeDeleteRun(r.repository, r.workflowRunId, delBtn, card);
      });
      links.appendChild(delBtn);
    }
    card.append(head, links, drawer);
    frag.appendChild(card);
  }
  list.replaceChildren(frag);
}

function collectActiveRuns() {
  const active = new Map();
  for (const r of latestDiscoveredRuns) {
    if (normalizeRunStatusBucket(r.status) === "running") {
      active.set(String(r.runId), {
        id: String(r.runId),
        label: `${r.repository || "repo"} · ${r.stage || r.runId}`,
      });
    }
  }
  for (const r of trackedRuns) {
    if (normalizeRunStatusBucket(r.status) === "running") {
      active.set(String(r.workflowRunId), {
        id: String(r.workflowRunId),
        label: `${r.repository} · ${r.workflow}`,
      });
    }
  }
  return Array.from(active.values());
}

function syncRunningPill() {
  const items = collectActiveRuns();
  const count = items.length;
  const pill = document.getElementById("running-runs-pill");
  const label = document.getElementById("running-runs-label");
  if (pill) pill.dataset.active = String(count > 0);
  if (label) label.textContent = `${count} running`;
  const navBadge = document.getElementById("nav-count-runs");
  if (navBadge) {
    navBadge.textContent = String(count);
    navBadge.hidden = count === 0;
  }
  const popList = document.getElementById("running-runs-pop-list");
  if (!popList) return;
  if (count === 0) {
    popList.replaceChildren(mk("p", "muted", "No active runs right now."));
    return;
  }
  const frag = document.createDocumentFragment();
  for (const item of items.slice(0, 8)) {
    const row = mk("div", "running-pop-row");
    row.append(mk("span", "", item.label), mk("span", "mono muted", `#${item.id}`));
    frag.appendChild(row);
  }
  popList.replaceChildren(frag);
}

/** @param {HTMLElement} artBtn */
function openCardArtifacts(artBtn) {
  const card = artBtn.closest("[data-run-card]");
  const repo = artBtn.dataset.runRepo || "";
  const id = artBtn.dataset.toggleRunArtifacts || "";
  if (!card || !repo || !id) return;
  let drawer = /** @type {HTMLElement | null} */ (card.querySelector(".run-artifacts-drawer"));
  if (!drawer) {
    drawer = mk("div", "run-artifacts-drawer");
    drawer.hidden = true;
    card.appendChild(drawer);
  }
  void toggleRunArtifactsDrawer(drawer, repo, id);
}

/** @param {Element} t */
function handleTrackerClick(t) {
  if (t.closest("#clear-tracked-runs-btn")) {
    trackedRuns = trackedRuns.filter((r) => normalizeRunStatusBucket(r.status) === "running");
    saveTracked();
    renderTrackedRuns();
    syncRunningPill();
    return;
  }
  const cancelBtn = t.closest("[data-cancel-run]");
  if (cancelBtn instanceof HTMLButtonElement) {
    const repo = cancelBtn.dataset.runRepo || "";
    const id = Number(cancelBtn.dataset.cancelRun || "0");
    if (repo && id > 0) void executeCancelRun(repo, id, cancelBtn);
    return;
  }
  const delBtn = t.closest("[data-delete-run]");
  if (delBtn instanceof HTMLButtonElement) {
    const repo = delBtn.dataset.runRepo || "";
    const id = Number(delBtn.dataset.deleteRun || "0");
    if (repo && id > 0) void executeDeleteRun(repo, id, delBtn, delBtn.closest("[data-run-card]"));
    return;
  }
  const artBtn = t.closest("[data-toggle-run-artifacts]");
  if (artBtn instanceof HTMLElement) openCardArtifacts(artBtn);
}

/** @param {{ showToast?: (msg: string, tone: string, opts?: any) => void }} [hooks] */
export function initRunTracker(hooks = {}) {
  trackerHooks = hooks;
  trackedRuns = loadTracked();
  renderTrackedRuns();
  syncRunningPill();

  window.addEventListener("ac:run-dispatched", (ev) => {
    const detail = /** @type {CustomEvent} */ (ev).detail ?? {};
    const id = Number(detail.workflowRunId);
    if (!Number.isSafeInteger(id) || id <= 0 || !detail.repository) return;
    trackedRuns = [
      {
        workflowRunId: id,
        repository: String(detail.repository),
        workflow: String(detail.workflow || "workflow"),
        ref: String(detail.ref || "main"),
        ...(detail.htmlUrl ? { htmlUrl: String(detail.htmlUrl) } : {}),
        status: "queued",
        dispatchedAt: new Date().toISOString(),
      },
      ...trackedRuns.filter((r) => r.workflowRunId !== id),
    ].slice(0, MAX_TRACKED);
    saveTracked();
    renderTrackedRuns();
    syncRunningPill();
  });

  window.addEventListener("ac:runs-updated", (ev) => {
    const runs = /** @type {CustomEvent} */ (ev).detail?.runs;
    if (!Array.isArray(runs)) return;
    latestDiscoveredRuns = runs;
    const byId = new Map(runs.map((r) => [String(r.runId), r]));
    let changed = false;
    trackedRuns = trackedRuns.map((t) => {
      const live = byId.get(String(t.workflowRunId));
      if (live?.status && live.status !== t.status) {
        changed = true;
        return { ...t, status: String(live.status) };
      }
      return t;
    });
    if (changed) saveTracked();
    renderTrackedRuns();
    syncRunningPill();
  });

  window.addEventListener("ac:fragment-swapped", () => {
    renderTrackedRuns();
    syncRunningPill();
  });

  document.addEventListener("click", (ev) => {
    if (ev.target instanceof Element) handleTrackerClick(ev.target);
  });
}

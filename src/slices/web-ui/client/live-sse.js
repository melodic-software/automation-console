import { buildEventCard, normalizeRunStatusBucket, populateRunCard } from "./live-cards.js";
import { byId, fieldValue, makeBtn, makeEl, setHidden } from "./overlays.js";

const MAX_EVENTS = 50;
const LIFECYCLE_EVENTS =
  "stage.queued,stage.started,stage.progressed,stage.completed,stage.failed,human.action_required,signal.applied,signal.removed".split(
    ",",
  );
const CONN_BADGES = {
  connecting: ["Connecting…", "neutral"],
  connected: ["Live connected", "ok"],
  reconnecting: ["Reconnecting…", "warn"],
  offline: ["Disconnected", "danger"],
};
let sseHooks = {};
let activeRepoScope = "";
let allReposOverride = false;
let runsRefreshTimer = null;
let runsFetchController = null;
let runsSearchDebounce = null;
let replayBusyTimer = null;
let cachedRuns = [];
let cachedEvents = [];
let connectionState = "connecting";
let savedTopbarPill = null;
let pendingUnread = 0;
const stream = { paused: false, pausedBuffer: [], pendingBatch: [], rafId: 0, source: null };

function setBusy(el, busy) {
  el?.setAttribute("aria-busy", busy ? "true" : "false");
}

function matchesRepoFilter(repo) {
  return !activeRepoScope || allReposOverride || !repo || repo === activeRepoScope;
}

function syncEventEmptyMessage() {
  const list = byId("live-events-list");
  if (!list) return;
  const cards = [...list.querySelectorAll("[data-event-repo]")];
  const visible = cards.filter((c) => c instanceof HTMLElement && !c.hidden).length;
  const emptyEl = list.querySelector("[data-events-empty]");
  if (visible === 0 && cards.length > 0 && !emptyEl) {
    const p = makeEl("p", "note", "No events match the active repository filter.");
    p.dataset.eventsEmpty = "true";
    list.appendChild(p);
  } else if (visible > 0 || cards.length === 0) emptyEl?.remove();
}

function filterVisibleRuns(runs) {
  const q = (fieldValue("runs-search") ?? "").trim().toLowerCase();
  const st = (fieldValue("runs-status-filter") ?? "").trim().toLowerCase();
  return runs.filter((r) => {
    if (!matchesRepoFilter(r.repository ?? "")) return false;
    if (st) {
      const rawSt = String(r.status ?? "").toLowerCase();
      if (rawSt !== st && normalizeRunStatusBucket(rawSt) !== st) return false;
    }
    const hay = `${r.runId} ${r.repository ?? ""} ${r.stage ?? ""} ${r.model ?? ""}`.toLowerCase();
    return !q || hay.includes(q);
  });
}

function upsertRunCard(list, existing, run, idx) {
  const sig = JSON.stringify([
    run.status,
    run.stage,
    run.repository,
    run.model,
    run.recordedAt,
    run.durationMs,
    run.costUsd,
    run.hasTranscript,
    run.hasResult,
    run.runUrl,
    run.workItemRef?.url,
    run.changeRef?.url,
    run.harnessProblemsCount,
    run.harnessProblems?.length,
  ]);
  const card = existing.get(run.runId) ?? makeEl("div", "live-event-item");
  if (!card.hasAttribute("data-run-card")) card.setAttribute("data-run-card", run.runId);
  if (card.dataset.runSig !== sig) {
    populateRunCard(card, run, sseHooks.formatTimes);
    card.dataset.runSig = sig;
  }
  if (list.children[idx] !== card) list.insertBefore(card, list.children[idx] ?? null);
}

function renderRuns(runs) {
  const list = byId("runs-list");
  if (!list) return;
  const visible = filterVisibleRuns(runs);
  if (visible.length === 0) {
    const empty = runs.length ? "No runs match current filter." : "No runs discovered yet.";
    return void list.replaceChildren(makeEl("p", "note", empty));
  }
  const existing = new Map();
  for (const child of [...list.children]) {
    const id = child.getAttribute("data-run-card");
    if (id) existing.set(id, child);
    else child.remove();
  }
  const keepIds = new Set(visible.map((r) => r.runId));
  for (const [id, node] of existing) if (!keepIds.has(id)) node.remove();
  for (let i = 0; i < visible.length; i += 1) upsertRunCard(list, existing, visible[i], i);
}

function syncRunsBtn(busy) {
  const btn = byId("refresh-runs-btn");
  if (!(btn instanceof HTMLButtonElement)) return;
  btn.disabled = busy;
  setBusy(btn, busy);
}

async function refreshRunsNow() {
  const list = byId("runs-list");
  if (!list) return;
  runsFetchController?.abort();
  const controller = new AbortController();
  runsFetchController = controller;
  syncRunsBtn(true);
  try {
    const res = await fetch("/api/runs", {
      credentials: "same-origin",
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const payload = await res.json().catch(() => null);
    if (controller.signal.aborted) return;
    cachedRuns = Array.isArray(payload?.runs) ? payload.runs : [];
    renderRuns(cachedRuns);
    if (typeof window.dispatchEvent === "function") {
      window.dispatchEvent(new CustomEvent("ac:runs-updated", { detail: { runs: cachedRuns } }));
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") return;
    if (!byId("runs-list")) return;
    const wrap = makeEl("div", "live-error");
    const retry = makeBtn("Retry", "btn btn-secondary btn-sm");
    retry.addEventListener("click", () => void refreshRunsNow());
    wrap.append(makeEl("p", "danger", `Could not load recent runs (${String(err)}).`), retry);
    list.replaceChildren(wrap);
  } finally {
    if (runsFetchController === controller) {
      runsFetchController = null;
      syncRunsBtn(false);
    }
  }
}

function scheduleLoadRuns() {
  if (!byId("runs-list") || runsRefreshTimer !== null) return;
  runsRefreshTimer = window.setTimeout(() => {
    runsRefreshTimer = null;
    if (byId("runs-list")) void refreshRunsNow();
  }, 500);
}

function makeEventCard(ev) {
  return buildEventCard(ev, {
    visible: matchesRepoFilter(ev.repository ?? ""),
    onPrefillHil: sseHooks.prefillHil,
  });
}

function clearUnread() {
  pendingUnread = 0;
  setHidden("events-jump-pill", true);
}

function syncPauseButton() {
  const btn = byId("pause-events-btn");
  if (!(btn instanceof HTMLButtonElement)) return;
  btn.setAttribute("aria-pressed", String(stream.paused));
  btn.textContent = stream.paused
    ? stream.pausedBuffer.length > 0
      ? `Resume live stream (${stream.pausedBuffer.length})`
      : "Resume live stream"
    : "Pause live stream";
}

function flushEventBatch() {
  stream.rafId = 0;
  if (stream.pendingBatch.length === 0) return;
  const batch = stream.pendingBatch;
  stream.pendingBatch = [];
  const list = byId("live-events-list");
  if (!list) return;
  if (list.firstElementChild?.tagName === "P") list.replaceChildren();
  const scrolled = list.scrollTop > 16;
  const prevHeight = scrolled ? list.scrollHeight : 0;
  const frag = document.createDocumentFragment();
  for (let i = batch.length - 1; i >= 0; i -= 1) frag.appendChild(makeEventCard(batch[i]));
  list.insertBefore(frag, list.firstChild);
  while (list.children.length > MAX_EVENTS) list.lastChild?.remove();
  syncEventEmptyMessage();
  if (scrolled) {
    const delta = list.scrollHeight - prevHeight;
    if (delta > 0) list.scrollTop += delta;
    pendingUnread += batch.length;
    const jump = byId("events-jump-pill");
    if (jump instanceof HTMLElement) {
      jump.textContent = `${pendingUnread} new ${pendingUnread === 1 ? "event" : "events"} · Jump to latest`;
      jump.hidden = false;
    }
  }
  sseHooks.formatTimes?.(list);
}

function appendLiveEvent(ev) {
  if (!ev || typeof ev !== "object") return;
  if (stream.paused) {
    stream.pausedBuffer = [ev, ...stream.pausedBuffer].slice(0, MAX_EVENTS);
    return syncPauseButton();
  }
  cachedEvents = [ev, ...cachedEvents].slice(0, MAX_EVENTS);
  stream.pendingBatch.push(ev);
  if (!stream.rafId) {
    const sched =
      typeof window.requestAnimationFrame === "function"
        ? window.requestAnimationFrame
        : (cb) => window.setTimeout(cb, 0);
    stream.rafId = sched(flushEventBatch);
  }
}

function setConnectionState(next) {
  connectionState = next;
  const [text, tone] = CONN_BADGES[connectionState] ?? CONN_BADGES.connecting;
  for (const el of document.querySelectorAll("[data-sse-status],#sse-status,#live-status-badge")) {
    el.textContent = text;
    el.className = `badge badge-${tone}`;
  }
  const toggle = byId("collection-toggle");
  const label = toggle?.querySelector(".live-pill-label");
  const dot = toggle?.querySelector(".pulse-dot");
  if (!label || !dot) return;
  if (!savedTopbarPill) savedTopbarPill = [label.textContent ?? "", dot.className];
  const map = {
    reconnecting: ["Reconnecting…", "pulse-dot warn"],
    offline: ["Disconnected", "pulse-dot paused"],
    connected: savedTopbarPill,
  };
  const target = map[connectionState];
  if (target) [label.textContent, dot.className] = target;
}

function renderEventList() {
  const list = byId("live-events-list");
  if (!list) return;
  list.replaceChildren();
  clearUnread();
  if (cachedEvents.length === 0) {
    return void list.appendChild(makeEl("p", "note", "Waiting for live lifecycle events…"));
  }
  const frag = document.createDocumentFragment();
  for (const ev of cachedEvents) frag.appendChild(makeEventCard(ev));
  list.appendChild(frag);
  syncEventEmptyMessage();
  sseHooks.formatTimes?.(list);
}

function syncAllReposToggleVisibility() {
  for (const box of document.querySelectorAll("[data-live-all-repos]")) {
    const row = box.closest(".switch-row");
    if (row instanceof HTMLElement) row.hidden = !activeRepoScope;
  }
}

function hydrateLiveView() {
  activeRepoScope = sseHooks.getActiveRepoScope?.() ?? activeRepoScope;
  for (const box of document.querySelectorAll("[data-live-all-repos]")) {
    if (box instanceof HTMLInputElement) box.checked = allReposOverride;
    else box.setAttribute("aria-checked", String(allReposOverride));
  }
  syncAllReposToggleVisibility();
  syncPauseButton();
  setConnectionState(connectionState);
  renderEventList();
  if (!byId("runs-list")) return;
  if (cachedRuns.length > 0) renderRuns(cachedRuns);
  void refreshRunsNow();
}

export function syncLiveRepoScope(repo) {
  activeRepoScope = repo || "";
  syncAllReposToggleVisibility();
  const list = byId("live-events-list");
  if (list) {
    for (const c of list.querySelectorAll("[data-event-repo]")) {
      if (c instanceof HTMLElement) c.hidden = !matchesRepoFilter(c.dataset.eventRepo ?? "");
    }
    syncEventEmptyMessage();
  }
  renderRuns(cachedRuns);
}

function disconnectEventStream() {
  stream.source?.close();
  stream.source = null;
}

function connectEventStream() {
  if (typeof EventSource !== "function") return setConnectionState("offline");
  disconnectEventStream();
  setBusy(byId("live-events-list"), true);
  const clearBusy = () => {
    window.clearTimeout(replayBusyTimer ?? 0);
    replayBusyTimer = window.setTimeout(() => setBusy(byId("live-events-list"), false), 200);
  };
  const source = new EventSource("/api/events?replay=50");
  stream.source = source;
  source.addEventListener("open", () => {
    setConnectionState("connected");
    clearBusy();
  });
  source.addEventListener("error", () => {
    setConnectionState(source.readyState === EventSource.CLOSED ? "offline" : "reconnecting");
    setBusy(byId("live-events-list"), false);
  });
  source.addEventListener("snapshot.updated", () => {
    setHidden("snapshot-stale-pill", false);
    window.dispatchEvent(new CustomEvent("ac:snapshot-updated"));
    scheduleLoadRuns();
  });
  const onEvent = (ev) => {
    try {
      appendLiveEvent(JSON.parse(ev.data));
      clearBusy();
      scheduleLoadRuns();
    } catch {
      void 0;
    }
  };
  for (const name of ["message", ...LIFECYCLE_EVENTS]) source.addEventListener(name, onEvent);
}

function toggleStreamPause() {
  stream.paused = !stream.paused;
  if (!stream.paused && stream.pausedBuffer.length > 0) {
    const queued = stream.pausedBuffer.reverse();
    stream.pausedBuffer = [];
    for (const item of queued) appendLiveEvent(item);
  }
  syncPauseButton();
}

function handleLiveClick(ev) {
  const t = ev.target instanceof Element ? ev.target : null;
  if (!t) return;
  if (t.closest("#refresh-runs-btn, #live-refresh-runs")) return void refreshRunsNow();
  if (t.closest("#pause-events-btn")) return toggleStreamPause();
  if (t.closest("#clear-events-btn")) {
    cachedEvents = [];
    stream.pausedBuffer = [];
    stream.pendingBatch = [];
    syncPauseButton();
    return renderEventList();
  }
  if (!t.closest("#events-jump-pill")) return;
  const list = byId("live-events-list");
  if (list) list.scrollTop = 0;
  clearUnread();
}

export function initLiveSse(hooks = {}) {
  sseHooks = hooks;
  activeRepoScope = hooks.getActiveRepoScope?.() ?? "";
  document.addEventListener("click", handleLiveClick);
  document.addEventListener("input", (ev) => {
    if (!(ev.target instanceof HTMLElement) || ev.target.id !== "runs-search") return;
    window.clearTimeout(runsSearchDebounce ?? 0);
    runsSearchDebounce = window.setTimeout(() => renderRuns(cachedRuns), 80);
  });
  document.addEventListener("change", (ev) => {
    const t = ev.target;
    if (t instanceof HTMLElement && t.id === "runs-status-filter") renderRuns(cachedRuns);
    else if (t instanceof HTMLInputElement && t.hasAttribute("data-live-all-repos")) {
      allReposOverride = t.checked;
      syncLiveRepoScope(activeRepoScope);
    }
  });
  window.addEventListener("ac:chrome-refreshed", () => {
    savedTopbarPill = null;
    setConnectionState(connectionState);
  });
  window.addEventListener("ac:fragment-swapped", hydrateLiveView);
  window.addEventListener("pagehide", disconnectEventStream);
  window.addEventListener("pageshow", (ev) => {
    if (ev.persisted && !stream.source) connectEventStream();
  });
  hydrateLiveView();
  connectEventStream();
}

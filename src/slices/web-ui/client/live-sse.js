import { appendUniqueLinks, byId, makeBtn, makeEl, setHidden } from "./overlays.js";

const MAX_EVENTS = 50;
const LIFECYCLE_EVENTS =
  "stage.queued,stage.started,stage.progressed,stage.completed,stage.failed,human.action_required,signal.applied,signal.removed".split(
    ",",
  );
const LABEL_OVERRIDES = { "stage.progressed": "Stage progress", ok: "Healthy" };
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
let runsSearchDebounce = null;
let replayBusyTimer = null;
let cachedRuns = [];
let cachedEvents = [];
let connectionState = "connecting";
let savedTopbarPill = null;
let pendingUnread = 0;

function setBusy(el, busy) {
  el?.setAttribute("aria-busy", busy ? "true" : "false");
}

function humanLabel(raw, fallback) {
  const key = String(raw ?? "")
    .trim()
    .toLowerCase();
  if (LABEL_OVERRIDES[key]) return LABEL_OVERRIDES[key];
  const cleaned = key.replaceAll(/[-_.]+/gu, " ").trim();
  return cleaned ? `${cleaned[0].toUpperCase()}${cleaned.slice(1)}` : fallback;
}

function statusTone(status) {
  if (status === "failed" || status === "error") return "danger";
  return status === "waiting-human"
    ? "warn"
    : status === "completed" || status === "ok" || status === "pass"
      ? "ok"
      : "info";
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

function populateRunCard(card, run) {
  card.replaceChildren();
  const head = makeEl("div", "live-event-head");
  const badge = makeEl(
    "span",
    `badge badge-${statusTone(run.status)}`,
    humanLabel(run.status, "Info"),
  );
  head.append(makeEl("strong", "", run.runId), badge);
  const dur = typeof run.durationMs === "number" ? `${(run.durationMs / 1000).toFixed(1)}s` : "";
  const cost = typeof run.costUsd === "number" ? `$${run.costUsd.toFixed(2)}` : "";
  const parts = [run.stage, run.repository, run.model, dur, cost].filter(Boolean);
  if (parts.length > 0) head.appendChild(makeEl("span", "note", parts.join(" · ")));
  card.appendChild(head);
  const actions = makeEl("div", "live-links");
  for (const [mode, label, ok] of [
    ["transcript", "Transcript", Boolean(run.hasTranscript)],
    ["result", "Result", Boolean(run.hasResult)],
  ]) {
    const attrs = { "aria-label": `${label} for ${run.runId}` };
    if (ok) Object.assign(attrs, { "data-inspect-run": run.runId, "data-inspect-mode": mode });
    else attrs.title = `Local ${mode} unavailable (configure --artifacts-dir)`;
    const btn = makeBtn(label, "btn btn-secondary btn-sm", attrs);
    btn.disabled = !ok;
    actions.appendChild(btn);
  }
  appendUniqueLinks(actions, [
    ["GitHub Run", run.runUrl, `GitHub Run for ${run.runId}`],
    ["Work Item", run.workItemRef?.url, `Work Item for ${run.runId}`],
    ["PR", run.changeRef?.url, `PR for ${run.runId}`],
  ]);
  card.appendChild(actions);
}

function filterVisibleRuns(runs) {
  const q = (byId("runs-search")?.value ?? "").trim().toLowerCase();
  const st = (byId("runs-status-filter")?.value ?? "").trim().toLowerCase();
  return runs.filter((r) => {
    if (!matchesRepoFilter(r.repository ?? "")) return false;
    if (st && String(r.status ?? "").toLowerCase() !== st) return false;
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
    run.durationMs,
    run.costUsd,
    run.hasTranscript,
    run.hasResult,
    run.runUrl,
    run.workItemRef?.url,
    run.changeRef?.url,
  ]);
  const card = existing.get(run.runId) ?? makeEl("div", "live-event-item");
  if (!card.hasAttribute("data-run-card")) card.setAttribute("data-run-card", run.runId);
  if (card.dataset.runSig !== sig) {
    populateRunCard(card, run);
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

export async function refreshRunsNow() {
  const list = byId("runs-list");
  syncRunsBtn(true);
  try {
    const res = await fetch("/api/runs", { credentials: "same-origin" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const payload = await res.json().catch(() => null);
    cachedRuns = Array.isArray(payload?.runs) ? payload.runs : [];
    renderRuns(cachedRuns);
  } catch (err) {
    if (!list) return;
    const wrap = makeEl("div", "live-error");
    const retry = makeBtn("Retry", "btn btn-secondary btn-sm");
    retry.addEventListener("click", () => void refreshRunsNow());
    wrap.append(makeEl("p", "danger", `Could not load recent runs (${String(err)}).`), retry);
    list.replaceChildren(wrap);
  } finally {
    syncRunsBtn(false);
  }
}

function scheduleLoadRuns() {
  if (runsRefreshTimer !== null) return;
  runsRefreshTimer = window.setTimeout(() => {
    runsRefreshTimer = null;
    void refreshRunsNow();
  }, 500);
}

function buildEventLinks(ev) {
  const links = makeEl("div", "live-links");
  const runId = String(ev?.runRef?.id ?? "");
  const synthetic = ev?.runRef?.runner === "hil-console" || /^(?:dispatch|signal)-/u.test(runId);
  if (runId && !synthetic) {
    const attrs = { "data-inspect-run": runId, "data-inspect-mode": "transcript" };
    links.appendChild(makeBtn(`Inspect ${runId}`, "btn btn-secondary btn-sm", attrs));
  }
  if (ev.humanActionRequired) {
    const hilBtn = makeBtn("Respond in HIL →", "btn btn-primary btn-sm");
    const prefill = {
      repository: ev.repository ?? "",
      targetKind: ev.changeRef ? "pull_request" : "issue",
      targetNumber: ev.changeRef?.id ?? ev.workItemRef?.id ?? "",
    };
    hilBtn.addEventListener("click", () => sseHooks.prefillHil?.(prefill));
    links.appendChild(hilBtn);
  }
  const extra = [...(ev.humanActionRequired?.deepLinks ?? []), ...(ev.deepLinks ?? [])];
  appendUniqueLinks(links, [
    ["Work Item", ev.workItemRef?.url],
    ["PR", ev.changeRef?.url],
    ...extra.map((d) => [d?.label, d?.url]),
  ]);
  return links;
}

function buildEventCard(ev) {
  const tone = ev.status === "failed" ? "danger" : ev.status === "waiting-human" ? "warn" : "";
  const card = makeEl("div", `live-event-item${tone ? ` ${tone}` : ""}`);
  card.dataset.eventRepo = ev.repository ?? "";
  card.hidden = !matchesRepoFilter(ev.repository ?? "");
  const head = makeEl("div", "live-event-head");
  const badge = makeEl(
    "span",
    `badge badge-${statusTone(ev.status)}`,
    humanLabel(ev.status, "Info"),
  );
  head.append(makeEl("strong", "", humanLabel(ev.eventType, "Lifecycle event")), badge);
  const meta = makeEl("span", "note");
  const parts = [ev.repository, ev.stage].filter(Boolean);
  if (parts.length > 0) meta.appendChild(document.createTextNode(`${parts.join(" · ")} · `));
  const time = makeEl("time", "note", ev.timestamp || "");
  if (ev.timestamp) time.setAttribute("datetime", ev.timestamp);
  meta.appendChild(time);
  head.appendChild(meta);
  card.appendChild(head);
  if (ev.humanActionRequired?.summary) {
    const txt = `Action required (tier ${ev.humanActionRequired.tier}): ${ev.humanActionRequired.summary}`;
    card.appendChild(makeEl("div", "action-summary", txt));
  }
  const links = buildEventLinks(ev);
  if (links.childNodes.length > 0) card.appendChild(links);
  return card;
}

function appendLiveEvent(ev) {
  if (!ev || typeof ev !== "object") return;
  cachedEvents = [ev, ...cachedEvents].slice(0, MAX_EVENTS);
  const list = byId("live-events-list");
  if (!list) return;
  if (list.firstElementChild?.tagName === "P") list.replaceChildren();
  const scrolled = list.scrollTop > 16;
  const card = buildEventCard(ev);
  list.insertBefore(card, list.firstChild);
  while (list.children.length > MAX_EVENTS) list.lastChild?.remove();
  syncEventEmptyMessage();
  if (scrolled) {
    list.scrollTop += card.offsetHeight + 8;
    pendingUnread += 1;
    const jump = byId("events-jump-pill");
    if (jump instanceof HTMLElement) {
      jump.textContent = `${pendingUnread} new ${pendingUnread === 1 ? "event" : "events"} · Jump to latest`;
      jump.hidden = false;
    }
  }
  sseHooks.formatTimes?.(card);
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
  pendingUnread = 0;
  setHidden("events-jump-pill", true);
  if (cachedEvents.length === 0) {
    return void list.appendChild(makeEl("p", "note", "Waiting for live lifecycle events…"));
  }
  const frag = document.createDocumentFragment();
  for (const ev of cachedEvents) frag.appendChild(buildEventCard(ev));
  list.appendChild(frag);
  syncEventEmptyMessage();
  sseHooks.formatTimes?.(list);
}

function hydrateLiveView() {
  activeRepoScope = sseHooks.getActiveRepoScope?.() ?? activeRepoScope;
  for (const box of document.querySelectorAll("[data-live-all-repos]")) {
    if (box instanceof HTMLInputElement) box.checked = allReposOverride;
    else box.setAttribute("aria-checked", String(allReposOverride));
  }
  setConnectionState(connectionState);
  renderEventList();
  if (!byId("runs-list")) return;
  if (cachedRuns.length > 0) renderRuns(cachedRuns);
  void refreshRunsNow();
}

export function syncLiveRepoScope(repo) {
  activeRepoScope = repo || "";
  const list = byId("live-events-list");
  if (list) {
    for (const c of list.querySelectorAll("[data-event-repo]")) {
      if (c instanceof HTMLElement) c.hidden = !matchesRepoFilter(c.dataset.eventRepo ?? "");
    }
    syncEventEmptyMessage();
  }
  renderRuns(cachedRuns);
}

function connectEventStream() {
  if (typeof EventSource !== "function") return setConnectionState("offline");
  setBusy(byId("live-events-list"), true);
  const clearBusy = () => {
    window.clearTimeout(replayBusyTimer ?? 0);
    replayBusyTimer = window.setTimeout(() => setBusy(byId("live-events-list"), false), 200);
  };
  const source = new EventSource("/api/events?replay=50");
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

export function initLiveSse(hooks = {}) {
  sseHooks = hooks;
  activeRepoScope = hooks.getActiveRepoScope?.() ?? "";
  document.addEventListener("click", (ev) => {
    const t = ev.target instanceof Element ? ev.target : null;
    if (!t) return;
    if (t.closest("#refresh-runs-btn, #live-refresh-runs")) return void refreshRunsNow();
    if (!t.closest("#events-jump-pill")) return;
    const list = byId("live-events-list");
    if (list) list.scrollTop = 0;
    pendingUnread = 0;
    setHidden("events-jump-pill", true);
  });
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
  hydrateLiveView();
  connectEventStream();
}

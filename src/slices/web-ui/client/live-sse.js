const MAX_EVENTS = 50;
const LAST_EVENT_KEY = "automation-console.last-event-id";
const LIFECYCLE_EVENTS = [
  "stage.queued",
  "stage.started",
  "stage.progressed",
  "stage.completed",
  "stage.failed",
  "human.action_required",
  "signal.applied",
  "signal.removed",
];

let sseHooks = {};
let activeRepoScope = "";
let allReposOverride = false;
let runsRefreshTimer = null;
let cachedRuns = [];
let cachedEvents = [];
let sseStatus = { text: "Connecting...", tone: "neutral" };
let pendingUnread = 0;

function byId(id) {
  return document.getElementById(id);
}

function makeEl(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = String(text);
  return node;
}

function safeHttpsUrl(raw) {
  if (typeof raw !== "string") return null;
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === "https:" ? parsed.href : null;
  } catch {
    return null;
  }
}

function appendDeepLink(container, label, url, ariaLabel) {
  const safe = safeHttpsUrl(url);
  if (!safe) return;
  const a = makeEl("a", "action-link", label || safe);
  a.href = safe;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  if (ariaLabel) a.setAttribute("aria-label", ariaLabel);
  container.appendChild(a);
}

function isSyntheticHilRun(ev) {
  const id = String(ev?.runRef?.id ?? "");
  return (
    ev?.runRef?.runner === "hil-console" || id.startsWith("dispatch-") || id.startsWith("signal-")
  );
}

function matchesRepoFilter(repo) {
  if (!activeRepoScope || allReposOverride) return true;
  return !repo || repo === activeRepoScope;
}

function applyRepoFilterToCards() {
  const list = byId("live-events-list");
  if (list) {
    for (const card of list.querySelectorAll("[data-event-repo]")) {
      if (card instanceof HTMLElement) {
        card.hidden = !matchesRepoFilter(card.dataset.eventRepo ?? "");
      }
    }
  }
  renderRuns(cachedRuns);
}

function makeRunArtifactButton(runId, mode, label, available) {
  const btn = makeEl("button", "btn-secondary", label);
  btn.type = "button";
  btn.disabled = !available;
  btn.setAttribute("aria-label", `${label} for ${runId}`);
  if (available) {
    btn.setAttribute("data-inspect-run", runId);
    btn.setAttribute("data-inspect-mode", mode);
  } else {
    btn.title = `Local ${mode} unavailable (configure --artifacts-dir)`;
  }
  return btn;
}

function buildRunCard(run) {
  const card = makeEl("div", "live-event-item");
  card.setAttribute("data-run-card", run.runId);
  const head = makeEl("div", "live-event-head");
  head.appendChild(
    makeEl("strong", "", `${run.runId} (${run.stage || "unknown"} / ${run.status || "unknown"})`),
  );
  const parts = [];
  if (run.repository) parts.push(run.repository);
  if (run.model) parts.push(run.model);
  if (typeof run.durationMs === "number") parts.push(`${(run.durationMs / 1000).toFixed(1)}s`);
  if (typeof run.costUsd === "number") parts.push(`$${run.costUsd.toFixed(2)}`);
  if (parts.length > 0) head.appendChild(makeEl("span", "note", parts.join(" · ")));
  card.appendChild(head);

  const actions = makeEl("div", "live-links");
  actions.append(
    makeRunArtifactButton(run.runId, "transcript", "Transcript", Boolean(run.hasTranscript)),
    makeRunArtifactButton(run.runId, "result", "Result", Boolean(run.hasResult)),
  );
  if (run.runUrl) appendDeepLink(actions, "GitHub Run", run.runUrl, `GitHub Run for ${run.runId}`);
  if (run.workItemRef?.url) {
    appendDeepLink(actions, "Work Item", run.workItemRef.url, `Work Item for ${run.runId}`);
  }
  if (run.changeRef?.url) {
    appendDeepLink(actions, "PR", run.changeRef.url, `PR for ${run.runId}`);
  }
  card.appendChild(actions);
  return card;
}

function renderRuns(runs) {
  const list = byId("runs-list");
  if (!list) return;
  const search = (byId("runs-search")?.value ?? "").trim().toLowerCase();
  const statusFilter = (byId("runs-status-filter")?.value ?? "").trim().toLowerCase();
  const visible = runs.filter((r) => {
    if (!matchesRepoFilter(r.repository ?? "")) return false;
    if (statusFilter && String(r.status ?? "").toLowerCase() !== statusFilter) return false;
    if (search) {
      const hay =
        `${r.runId} ${r.repository ?? ""} ${r.stage ?? ""} ${r.model ?? ""}`.toLowerCase();
      if (!hay.includes(search)) return false;
    }
    return true;
  });
  list.replaceChildren();
  if (visible.length === 0) {
    list.appendChild(
      makeEl(
        "p",
        "note",
        runs.length ? "No runs match current filter." : "No runs discovered yet.",
      ),
    );
    return;
  }
  const frag = document.createDocumentFragment();
  for (const run of visible) frag.appendChild(buildRunCard(run));
  list.appendChild(frag);
}

export async function refreshRunsNow() {
  const list = byId("runs-list");
  try {
    const res = await fetch("/api/runs", { credentials: "same-origin" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const payload = await res.json();
    cachedRuns = Array.isArray(payload?.runs) ? payload.runs : [];
    renderRuns(cachedRuns);
  } catch (err) {
    if (!list) return;
    list.replaceChildren();
    const wrap = makeEl("div", "live-error");
    wrap.appendChild(makeEl("p", "danger", `Could not load recent runs (${String(err)}).`));
    const retry = makeEl("button", "btn-secondary", "Retry");
    retry.type = "button";
    retry.addEventListener("click", () => void refreshRunsNow());
    wrap.appendChild(retry);
    list.appendChild(wrap);
  }
}

function scheduleLoadRuns() {
  if (runsRefreshTimer !== null) return;
  runsRefreshTimer = window.setTimeout(() => {
    runsRefreshTimer = null;
    void refreshRunsNow();
  }, 500);
}

function appendHumanActionBlock(card, ev) {
  const action = ev.humanActionRequired;
  if (!action?.summary) return;
  card.appendChild(
    makeEl("div", "action-summary", `Action required (tier ${action.tier}): ${action.summary}`),
  );
  if (Array.isArray(action.options) && action.options.length > 0) {
    const row = makeEl("div", "live-links");
    for (const opt of action.options) {
      row.appendChild(makeEl("span", "badge badge-warn", opt));
    }
    card.appendChild(row);
  }
}

function buildEventLinks(ev) {
  const links = makeEl("div", "live-links");
  if (ev.runRef?.id && !isSyntheticHilRun(ev)) {
    const btn = makeEl("button", "btn-secondary", `Inspect ${ev.runRef.id}`);
    btn.type = "button";
    btn.setAttribute("data-inspect-run", ev.runRef.id);
    btn.setAttribute("data-inspect-mode", "transcript");
    links.appendChild(btn);
  }
  if (ev.humanActionRequired) {
    const hilBtn = makeEl("button", "btn-primary", "Respond in HIL ->");
    hilBtn.type = "button";
    hilBtn.addEventListener("click", () => {
      sseHooks.prefillHil?.({
        repository: ev.repository ?? "",
        targetKind: ev.changeRef ? "pull_request" : "issue",
        targetNumber: ev.changeRef?.id ?? ev.workItemRef?.id ?? "",
      });
    });
    links.appendChild(hilBtn);
  }
  if (ev.workItemRef?.url) appendDeepLink(links, "Work Item", ev.workItemRef.url);
  if (ev.changeRef?.url) appendDeepLink(links, "PR", ev.changeRef.url);
  for (const dl of [...(ev.humanActionRequired?.deepLinks ?? []), ...(ev.deepLinks ?? [])]) {
    if (dl?.url) appendDeepLink(links, dl.label || "Link", dl.url);
  }
  return links;
}

function buildEventCard(ev) {
  const tone = ev.status === "failed" ? "danger" : ev.status === "waiting-human" ? "warn" : "";
  const card = makeEl("div", `live-event-item${tone ? ` ${tone}` : ""}`);
  card.dataset.eventRepo = ev.repository ?? "";
  card.hidden = !matchesRepoFilter(ev.repository ?? "");

  const head = makeEl("div", "live-event-head");
  head.appendChild(makeEl("strong", "", `${ev.eventType || "event"} [${ev.status || "info"}]`));
  const time = makeEl("time", "note", ev.timestamp || "");
  if (ev.timestamp) time.setAttribute("datetime", ev.timestamp);
  const meta = makeEl("span", "note", `${ev.repository || ""} · ${ev.stage || ""} · `);
  meta.appendChild(time);
  head.appendChild(meta);
  card.appendChild(head);

  appendHumanActionBlock(card, ev);
  const links = buildEventLinks(ev);
  if (links.childNodes.length > 0) card.appendChild(links);
  return card;
}

function renderCachedEvents() {
  const list = byId("live-events-list");
  if (!list) return;
  list.replaceChildren();
  pendingUnread = 0;
  const jump = byId("events-jump-pill");
  if (jump instanceof HTMLElement) jump.hidden = true;
  if (cachedEvents.length === 0) {
    list.appendChild(makeEl("p", "note", "Waiting for live lifecycle events..."));
    return;
  }
  const frag = document.createDocumentFragment();
  for (const ev of cachedEvents) frag.appendChild(buildEventCard(ev));
  list.appendChild(frag);
  sseHooks.formatTimes?.(list);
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
  if (scrolled) {
    list.scrollTop += card.offsetHeight + 8;
    pendingUnread += 1;
    const jump = byId("events-jump-pill");
    if (jump instanceof HTMLElement) {
      jump.textContent = `${pendingUnread} new ${pendingUnread === 1 ? "event" : "events"} - Jump to latest`;
      jump.hidden = false;
    }
  }
  sseHooks.formatTimes?.(card);
}

function applySseBadge() {
  for (const el of document.querySelectorAll(
    "[data-sse-status], #sse-status, #live-status-badge",
  )) {
    el.textContent = sseStatus.text;
    el.className = `badge badge-${sseStatus.tone}`;
  }
}

function updateSseBadge(text, tone) {
  sseStatus = { text, tone };
  applySseBadge();
}

function hydrateLiveView() {
  activeRepoScope = sseHooks.getActiveRepoScope?.() ?? activeRepoScope;
  for (const box of document.querySelectorAll("[data-live-all-repos]")) {
    if (box instanceof HTMLInputElement) box.checked = allReposOverride;
  }
  applySseBadge();
  renderCachedEvents();
  if (byId("runs-list")) {
    if (cachedRuns.length > 0) renderRuns(cachedRuns);
    void refreshRunsNow();
  }
}

export function syncLiveRepoScope(repo) {
  activeRepoScope = repo || "";
  applyRepoFilterToCards();
}

function bindLiveDomDelegates() {
  document.addEventListener("click", (ev) => {
    const target = ev.target instanceof Element ? ev.target : null;
    if (!target) return;
    if (target.closest("#refresh-runs-btn, #live-refresh-runs")) {
      void refreshRunsNow();
      return;
    }
    if (target.closest("#events-jump-pill")) {
      const list = byId("live-events-list");
      if (list) list.scrollTop = 0;
      pendingUnread = 0;
      const jump = byId("events-jump-pill");
      if (jump instanceof HTMLElement) jump.hidden = true;
    }
  });
  document.addEventListener("input", (ev) => {
    if (ev.target instanceof HTMLElement && ev.target.id === "runs-search") renderRuns(cachedRuns);
  });
  document.addEventListener("change", (ev) => {
    const target = ev.target;
    if (target instanceof HTMLElement && target.id === "runs-status-filter") {
      renderRuns(cachedRuns);
      return;
    }
    if (target instanceof HTMLInputElement && target.hasAttribute("data-live-all-repos")) {
      allReposOverride = target.checked;
      applyRepoFilterToCards();
    }
  });
  window.addEventListener("ac:fragment-swapped", () => hydrateLiveView());
}

export function initLiveSse(hooks = {}) {
  sseHooks = hooks;
  activeRepoScope = hooks.getActiveRepoScope?.() ?? "";
  bindLiveDomDelegates();
  hydrateLiveView();

  if (typeof EventSource !== "function") {
    updateSseBadge("Live stream unavailable", "neutral");
    return;
  }

  const source = new EventSource("/api/events?replay=50");
  source.addEventListener("open", () => updateSseBadge("Live connected", "ok"));
  source.addEventListener("error", () => updateSseBadge("Reconnecting...", "warn"));
  source.addEventListener("snapshot.updated", () => {
    const pill = byId("snapshot-stale-pill");
    if (pill instanceof HTMLElement) pill.hidden = false;
    scheduleLoadRuns();
  });

  const onEvent = (ev) => {
    if (ev.lastEventId) {
      try {
        window.sessionStorage.setItem(LAST_EVENT_KEY, ev.lastEventId);
      } catch {
        void 0;
      }
    }
    try {
      appendLiveEvent(JSON.parse(ev.data));
      scheduleLoadRuns();
    } catch {
      void 0;
    }
  };
  source.addEventListener("message", onEvent);
  for (const name of LIFECYCLE_EVENTS) source.addEventListener(name, onEvent);
}

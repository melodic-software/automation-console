import { getSessionCsrfToken } from "./hil.js";
import { buildInspectorResultSummary, RUN_SOURCE_LABELS } from "./live-cards.js";
import { byId, closeOverlay, makeEl, openOverlay, setHidden } from "./overlays.js";

let inspectorHooks = {};
let activeAbort = null;
let skeletonTimer = null;
let searchDebounce = null;
let state = { status: "idle", runId: "", repo: "", tab: "transcript" };
let currentLines = [];
let currentResult = null;
let currentKindFilter = "all";
let currentSearch = "";

function classifyLineKind(line) {
  const kind = String(line?.kind ?? "").toLowerCase();
  if (kind.includes("error") || kind.includes("fail")) return "error";
  if (line?.toolName || kind.includes("tool")) return "tool";
  return "message";
}

function formatTranscriptLine(line, idx) {
  const seq = line?.sequence ?? idx;
  const kind = line?.kind ?? "entry";
  const prefix = `[${seq}] ${kind}`;
  if (typeof line?.text === "string" && line.text.trim()) return `${prefix}: ${line.text}`;
  if (line?.toolName) {
    const rest = line.arguments ?? line.input ?? line.output ?? "";
    const detail = rest ? ` ${typeof rest === "string" ? rest : JSON.stringify(rest)}` : "";
    const label = kind === "tool" ? line.toolName : `tool ${line.toolName}`;
    return `${prefix}: ${label}${detail}`;
  }
  return `${prefix}: ${JSON.stringify(line)}`;
}

function markChosenRun(runId) {
  for (const el of document.querySelectorAll("[data-run-card]")) {
    el.classList.toggle("chosen", el.getAttribute("data-run-card") === runId);
  }
}

function resetRunView() {
  if (searchDebounce !== null) window.clearTimeout(searchDebounce);
  searchDebounce = null;
  currentLines = [];
  currentResult = null;
  currentSearch = "";
  currentKindFilter = "all";
  const searchEl = byId("inspector-search");
  if (searchEl instanceof HTMLInputElement) searchEl.value = "";
  for (const pill of document.querySelectorAll("[data-tx-kind]")) {
    pill.setAttribute("aria-pressed", String(pill.getAttribute("data-tx-kind") === "all"));
  }
}

function syncTabButtons() {
  for (const name of ["transcript", "result"]) {
    const tab = byId(`inspector-tab-${name}`);
    tab?.setAttribute("aria-selected", String(state.tab === name));
    tab?.setAttribute("tabindex", state.tab === name ? "0" : "-1");
  }
  byId("inspector-body")?.setAttribute("aria-labelledby", `inspector-tab-${state.tab}`);
  setHidden("inspector-filter-bar", state.tab !== "transcript");
}

function renderSkeleton() {
  const body = byId("inspector-body");
  if (!body) return;
  const wrap = makeEl("div", "skeleton-stack");
  for (let i = 0; i < 4; i += 1) wrap.appendChild(makeEl("div", "skeleton-line"));
  body.replaceChildren(wrap);
}

function clearSkeletonTimer() {
  if (skeletonTimer !== null) {
    window.clearTimeout(skeletonTimer);
    skeletonTimer = null;
  }
}

function getFilteredTranscript() {
  const query = currentSearch.trim().toLowerCase();
  const matched = [];
  for (let i = 0; i < currentLines.length; i += 1) {
    const line = currentLines[i];
    if (currentKindFilter !== "all" && classifyLineKind(line) !== currentKindFilter) continue;
    const formatted = formatTranscriptLine(line, i);
    if (query && !formatted.toLowerCase().includes(query)) continue;
    matched.push({ line, formatted });
  }
  return matched;
}

function renderFilteredTranscript() {
  const body = byId("inspector-body");
  if (!body) return;
  body.replaceChildren();
  const matched = getFilteredTranscript();
  if (matched.length === 0) {
    state = { ...state, status: "empty" };
    const msg =
      currentLines.length === 0
        ? "No transcript lines recorded for this run yet."
        : currentKindFilter === "error" && !currentSearch.trim()
          ? "No error lines in this run."
          : "No transcript lines match the current filter.";
    body.appendChild(makeEl("p", "note", msg));
    return;
  }
  state = { ...state, status: "ready" };
  const frag = document.createDocumentFragment();
  for (const item of matched) {
    frag.appendChild(makeEl("pre", `tx-line tx-${classifyLineKind(item.line)}`, item.formatted));
  }
  body.appendChild(frag);
}

function applyTranscriptFilter() {
  const loaded = state.status === "ready" || state.status === "empty";
  if (loaded && state.tab === "transcript") renderFilteredTranscript();
}

function renderResultBody(resObj) {
  const body = byId("inspector-body");
  if (!body) return;
  currentResult = resObj ?? null;
  body.replaceChildren();
  if (!resObj || typeof resObj !== "object") {
    state = { ...state, status: "empty" };
    body.appendChild(makeEl("p", "note", "No run result payload recorded yet."));
    return;
  }
  state = { ...state, status: "ready" };
  const { summary, links } = buildInspectorResultSummary(resObj);
  body.appendChild(summary);
  if (links.childNodes.length > 0) body.appendChild(links);
  const rawWrap = document.createElement("details");
  rawWrap.append(
    makeEl("summary", "", "Raw JSON"),
    makeEl("pre", "", JSON.stringify(resObj, null, 2)),
  );
  body.appendChild(rawWrap);
}

function renderMetaBadges(items) {
  const meta = byId("inspector-meta");
  if (!meta) return;
  meta.replaceChildren();
  for (const text of items.filter(Boolean)) meta.appendChild(makeEl("span", "meta-chip", text));
}

function buildCopyText() {
  if (state.tab === "result") {
    return currentResult ? JSON.stringify(currentResult, null, 2) : "";
  }
  return getFilteredTranscript()
    .map((item) => item.formatted)
    .join("\n");
}

function extractTranscriptLines(data) {
  const rawTx = Array.isArray(data?.transcript) ? data.transcript : [];
  if (rawTx.length > 0) return rawTx;
  const rawEv = Array.isArray(data?.lifecycleEvents) ? data.lifecycleEvents : [];
  return rawEv.map((ev, idx) => ({
    sequence: idx + 1,
    kind: ev?.status === "failed" ? "error" : "message",
    text: `${ev?.eventType ?? "event"} (${ev?.repository ?? ""} ${ev?.stage ?? ""} · ${ev?.status ?? ""})`,
  }));
}

function buildRunEndpointSuffix(mode, tail, repo) {
  const params = new URLSearchParams();
  if (mode !== "result") params.set("tail", tail ? "1" : "0");
  if (repo) params.set("repo", repo);
  const qs = params.toString();
  return `${mode === "result" ? "result" : "transcript"}${qs ? `?${qs}` : ""}`;
}

function renderRunFetchOutcome(res, data, mode, tail, body) {
  setHidden("inspector-load-head-btn", true);
  if (!res.ok) {
    state = { ...state, status: "error" };
    renderMetaBadges([`HTTP ${res.status}`]);
    body.replaceChildren(
      makeEl("p", "danger", data?.error || `Failed to load run details (HTTP ${res.status}).`),
    );
    return;
  }
  const sourceChip = data?.source ? (RUN_SOURCE_LABELS[data.source] ?? data.source) : "";
  if (mode === "result") {
    renderMetaBadges(["Structured result", sourceChip]);
    const events = Array.isArray(data?.lifecycleEvents) ? data.lifecycleEvents : [];
    renderResultBody(data?.result ?? events.at(-1) ?? null);
    return;
  }
  currentLines = extractTranscriptLines(data);
  const lineCountLabel = `${currentLines.length} ${currentLines.length === 1 ? "line" : "lines"}`;
  const badges = [lineCountLabel, sourceChip];
  if (data?.truncated) badges.push(tail ? "Showing tail (truncated)" : "Showing head (truncated)");
  renderMetaBadges(badges);
  setHidden("inspector-load-head-btn", !(data?.truncated && tail));
  renderFilteredTranscript();
}

async function fetchRunData(runId, mode, tail = true, repo = "") {
  const drawer = byId("run-inspector-drawer");
  const title = byId("inspector-title");
  const body = byId("inspector-body");
  if (!drawer || !title || !body) return;

  activeAbort?.abort();
  const controller = new AbortController();
  activeAbort = controller;
  clearSkeletonTimer();

  const effectiveRepo = repo || (runId === state.runId ? state.repo : "");
  if (runId !== state.runId) resetRunView();
  state = { status: "loading", runId, repo: effectiveRepo, tab: mode };
  syncTabButtons();
  markChosenRun(runId);

  title.textContent = mode === "result" ? `Run Result: ${runId}` : `Transcript: ${runId}`;
  setHidden("inspector-load-head-btn", true);
  renderMetaBadges(["Loading…"]);
  drawer.setAttribute("aria-busy", "true");
  skeletonTimer = window.setTimeout(() => {
    skeletonTimer = null;
    if (state.status === "loading" && !controller.signal.aborted) renderSkeleton();
  }, 150);

  const suffix = buildRunEndpointSuffix(mode, tail, effectiveRepo);
  const csrf = getSessionCsrfToken();
  try {
    const res = await fetch(`/api/runs/${encodeURIComponent(runId)}/${suffix}`, {
      credentials: "same-origin",
      headers: csrf ? { "X-Console-Token": csrf } : undefined,
      signal: controller.signal,
    });
    const data = await res.json().catch(() => null);
    if (controller.signal.aborted) return;
    clearSkeletonTimer();
    drawer.setAttribute("aria-busy", "false");
    renderRunFetchOutcome(res, data, mode, tail, body);
  } catch (err) {
    if (controller.signal.aborted) return;
    clearSkeletonTimer();
    state = { ...state, status: "error" };
    drawer.setAttribute("aria-busy", "false");
    renderMetaBadges(["Request failed"]);
    body.replaceChildren(makeEl("p", "danger", String(err)));
  }
}

function openRunInspector(runId, mode = "transcript", triggerEl = null, repo = "") {
  const drawer = byId("run-inspector-drawer");
  const title = byId("inspector-title");
  if (!runId || !(drawer instanceof HTMLElement)) return;
  if (title instanceof HTMLElement) title.setAttribute("tabindex", "-1");
  openOverlay({
    id: "run-inspector",
    el: drawer,
    backdrop: byId("drawer-backdrop"),
    modal: true,
    trigger: triggerEl,
    initialFocus: title instanceof HTMLElement ? title : null,
    onClose: () => {
      activeAbort?.abort();
      clearSkeletonTimer();
      markChosenRun("");
      state = { status: "idle", runId: "", repo: "", tab: "transcript" };
    },
  });
  void fetchRunData(runId, mode, true, repo);
}

function handleTabKeydown(ev) {
  const keys = ["ArrowLeft", "ArrowRight", "Home", "End"];
  if (!keys.includes(ev.key)) return;
  const tabs = [byId("inspector-tab-transcript"), byId("inspector-tab-result")].filter(Boolean);
  if (tabs.length < 2) return;
  ev.preventDefault();
  const idx = tabs.indexOf(ev.currentTarget);
  const nextIdx =
    ev.key === "Home" ? 0 : ev.key === "End" ? tabs.length - 1 : (idx + 1) % tabs.length;
  const nextTab = tabs[nextIdx];
  if (nextTab instanceof HTMLElement) {
    nextTab.focus();
    nextTab.click();
  }
}

function selectTranscriptKind(kindBtn) {
  currentKindFilter = kindBtn.getAttribute("data-tx-kind") || "all";
  for (const pill of document.querySelectorAll("[data-tx-kind]")) {
    pill.setAttribute("aria-pressed", String(pill === kindBtn));
  }
  applyTranscriptFilter();
}

function handleInspectorClick(ev) {
  const target = ev.target instanceof Element ? ev.target : null;
  if (!target) return;
  const inspectBtn = target.closest("[data-inspect-run]");
  if (inspectBtn) {
    openRunInspector(
      inspectBtn.getAttribute("data-inspect-run") ?? "",
      inspectBtn.getAttribute("data-inspect-mode") || "transcript",
      inspectBtn,
      inspectBtn.getAttribute("data-inspect-repo") ?? "",
    );
    return;
  }
  const kindBtn = target.closest("[data-tx-kind]");
  if (kindBtn) selectTranscriptKind(kindBtn);
}

export function initInspector(hooks = {}) {
  inspectorHooks = hooks;
  byId("inspector-close-btn")?.addEventListener("click", () => closeOverlay("run-inspector"));
  const txTab = byId("inspector-tab-transcript");
  const resTab = byId("inspector-tab-result");
  txTab?.addEventListener("click", () => {
    if (state.runId) void fetchRunData(state.runId, "transcript", true, state.repo);
  });
  resTab?.addEventListener("click", () => {
    if (state.runId) void fetchRunData(state.runId, "result", true, state.repo);
  });
  txTab?.addEventListener("keydown", handleTabKeydown);
  resTab?.addEventListener("keydown", handleTabKeydown);
  byId("inspector-load-head-btn")?.addEventListener("click", () => {
    if (state.runId) void fetchRunData(state.runId, "transcript", false, state.repo);
  });
  byId("inspector-copy-btn")?.addEventListener("click", async () => {
    const text = buildCopyText();
    if (!text) return;
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard API unavailable");
      await navigator.clipboard.writeText(text);
      inspectorHooks.showToast?.("Copied to clipboard.", "ok");
    } catch {
      inspectorHooks.showToast?.("Clipboard write unavailable.", "warn");
    }
  });
  byId("inspector-search")?.addEventListener("input", (ev) => {
    const val = ev.target instanceof HTMLInputElement ? ev.target.value : "";
    if (searchDebounce !== null) window.clearTimeout(searchDebounce);
    searchDebounce = window.setTimeout(() => {
      searchDebounce = null;
      currentSearch = val;
      applyTranscriptFilter();
    }, 80);
  });
  document.addEventListener("click", handleInspectorClick);
}

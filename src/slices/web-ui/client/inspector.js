import { byId, closeOverlay, makeEl, openOverlay, safeHttpsUrl } from "./overlays.js";

let inspectorHooks = {};
let activeAbort = null;
let skeletonTimer = null;
let searchDebounce = null;
let state = { status: "idle", runId: "", tab: "transcript" };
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
    return `${prefix}: tool ${line.toolName}${detail}`;
  }
  return `${prefix}: ${JSON.stringify(line)}`;
}

function markChosenRun(runId) {
  for (const el of document.querySelectorAll("[data-run-card]")) {
    el.classList.toggle("chosen", el.getAttribute("data-run-card") === runId);
  }
}

function resetFilters() {
  currentSearch = "";
  currentKindFilter = "all";
  const searchEl = byId("inspector-search");
  if (searchEl instanceof HTMLInputElement) searchEl.value = "";
  for (const pill of document.querySelectorAll("[data-tx-kind]")) {
    pill.setAttribute("aria-pressed", String(pill.getAttribute("data-tx-kind") === "all"));
  }
}

function syncTabButtons() {
  const txTab = byId("inspector-tab-transcript");
  const resTab = byId("inspector-tab-result");
  const isTx = state.tab === "transcript";
  if (txTab) {
    txTab.setAttribute("aria-selected", String(isTx));
    txTab.setAttribute("tabindex", isTx ? "0" : "-1");
  }
  if (resTab) {
    resTab.setAttribute("aria-selected", String(!isTx));
    resTab.setAttribute("tabindex", isTx ? "-1" : "0");
  }
  const body = byId("inspector-body");
  if (body)
    body.setAttribute(
      "aria-labelledby",
      isTx ? "inspector-tab-transcript" : "inspector-tab-result",
    );
  const filterBar = byId("inspector-filter-bar");
  if (filterBar instanceof HTMLElement) filterBar.hidden = !isTx;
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
    body.appendChild(makeEl("p", "note", "No transcript lines match the current filter."));
    return;
  }
  state = { ...state, status: "ready" };
  const frag = document.createDocumentFragment();
  for (const item of matched) {
    frag.appendChild(makeEl("pre", `tx-line tx-${classifyLineKind(item.line)}`, item.formatted));
  }
  body.appendChild(frag);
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
  const summary = makeEl("dl", "inspector-summary");
  const facts = [
    ["Status", resObj.status ?? "Unknown"],
    ["Stage", resObj.stage ?? "Unknown"],
    ["Model", resObj.model ?? "Not reported"],
    [
      "Duration",
      typeof resObj.durationMs === "number"
        ? `${(resObj.durationMs / 1000).toFixed(1)}s`
        : "Not reported",
    ],
    [
      "Cost",
      typeof resObj.cost?.amountUsd === "number"
        ? `$${resObj.cost.amountUsd.toFixed(2)}`
        : "Not reported",
    ],
  ];
  for (const [k, v] of facts) {
    const pair = makeEl("div", "kv-pair");
    pair.append(makeEl("dt", "", k), makeEl("dd", "", v));
    summary.appendChild(pair);
  }
  body.appendChild(summary);

  const links = makeEl("div", "live-links");
  for (const [label, ref] of [
    ["Work Item", resObj.workItemRef],
    ["Change / PR", resObj.changeRef],
  ]) {
    const safe = safeHttpsUrl(ref?.url);
    if (!safe) continue;
    const a = makeEl("a", "action-link", label);
    a.href = safe;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    links.appendChild(a);
  }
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

function renderRunFetchOutcome(res, data, mode, tail, body) {
  if (!res.ok) {
    state = { ...state, status: "error" };
    renderMetaBadges([`HTTP ${res.status}`]);
    body.replaceChildren(
      makeEl("p", "danger", data?.error || `Failed to load run details (HTTP ${res.status}).`),
    );
    return;
  }
  if (mode === "result") {
    renderMetaBadges(["Structured result"]);
    renderResultBody(data?.result);
    return;
  }
  currentLines = Array.isArray(data?.transcript) ? data.transcript : [];
  const badges = [`${currentLines.length} lines`];
  if (data?.truncated) badges.push(tail ? "Showing tail (truncated)" : "Showing head (truncated)");
  renderMetaBadges(badges);
  const earlierBtn = byId("inspector-load-head-btn");
  if (earlierBtn instanceof HTMLElement) earlierBtn.hidden = !(data?.truncated && tail);
  renderFilteredTranscript();
}

async function fetchRunData(runId, mode, tail = true) {
  const drawer = byId("run-inspector-drawer");
  const title = byId("inspector-title");
  const body = byId("inspector-body");
  if (!drawer || !title || !body) return;

  activeAbort?.abort();
  const controller = new AbortController();
  activeAbort = controller;
  clearSkeletonTimer();

  if (runId !== state.runId) resetFilters();
  state = { status: "loading", runId, tab: mode };
  syncTabButtons();
  markChosenRun(runId);

  title.textContent = mode === "result" ? `Run Result: ${runId}` : `Transcript: ${runId}`;
  renderMetaBadges(["Loading…"]);
  drawer.setAttribute("aria-busy", "true");
  skeletonTimer = window.setTimeout(() => {
    skeletonTimer = null;
    if (state.status === "loading" && !controller.signal.aborted) renderSkeleton();
  }, 150);

  const suffix = mode === "result" ? "result" : `transcript?tail=${tail ? "1" : "0"}`;
  try {
    const res = await fetch(`/api/runs/${encodeURIComponent(runId)}/${suffix}`, {
      credentials: "same-origin",
      signal: controller.signal,
    });
    const data = await res.json().catch(() => null);
    if (controller.signal.aborted) return;
    clearSkeletonTimer();
    drawer.setAttribute("aria-busy", "false");
    renderRunFetchOutcome(res, data, mode, tail, body);
  } catch (err) {
    clearSkeletonTimer();
    if (err instanceof DOMException && err.name === "AbortError") return;
    state = { ...state, status: "error" };
    drawer.setAttribute("aria-busy", "false");
    renderMetaBadges(["Request failed"]);
    body.replaceChildren(makeEl("p", "danger", String(err)));
  }
}

export function openRunInspector(runId, mode = "transcript", triggerEl = null) {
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
      state = { status: "idle", runId: "", tab: "transcript" };
    },
  });
  void fetchRunData(runId, mode, true);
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
  if (state.tab === "transcript") renderFilteredTranscript();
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
    if (state.runId) void fetchRunData(state.runId, "transcript", true);
  });
  resTab?.addEventListener("click", () => {
    if (state.runId) void fetchRunData(state.runId, "result", true);
  });
  txTab?.addEventListener("keydown", handleTabKeydown);
  resTab?.addEventListener("keydown", handleTabKeydown);
  byId("inspector-load-head-btn")?.addEventListener("click", () => {
    if (state.runId) void fetchRunData(state.runId, "transcript", false);
  });
  byId("inspector-copy-btn")?.addEventListener("click", async () => {
    const text = buildCopyText();
    if (!text) return;
    try {
      await navigator.clipboard?.writeText(text);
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
      if (state.tab === "transcript") renderFilteredTranscript();
    }, 80);
  });
  document.addEventListener("click", handleInspectorClick);
}

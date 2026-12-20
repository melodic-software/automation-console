let activeAbort = null;
let lastTriggerEl = null;
let currentRunId = "";
let currentMode = "transcript";
let currentLines = [];
let currentKindFilter = "all";
let currentSearch = "";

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
  if (typeof line?.text === "string" && line.text.trim()) {
    return `${prefix}: ${line.text}`;
  }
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

function syncTabButtons() {
  const txTab = byId("inspector-tab-transcript");
  const resTab = byId("inspector-tab-result");
  if (txTab) txTab.setAttribute("aria-selected", String(currentMode === "transcript"));
  if (resTab) resTab.setAttribute("aria-selected", String(currentMode === "result"));
  const filterBar = byId("inspector-filter-bar");
  if (filterBar instanceof HTMLElement) filterBar.hidden = currentMode !== "transcript";
}

function renderFilteredTranscript() {
  const body = byId("inspector-body");
  if (!body) return;
  body.replaceChildren();
  const query = currentSearch.trim().toLowerCase();
  const matched = [];
  for (let i = 0; i < currentLines.length; i += 1) {
    const line = currentLines[i];
    if (currentKindFilter !== "all" && classifyLineKind(line) !== currentKindFilter) continue;
    const formatted = formatTranscriptLine(line, i);
    if (query && !formatted.toLowerCase().includes(query)) continue;
    matched.push({ line, formatted });
  }
  if (matched.length === 0) {
    body.appendChild(makeEl("p", "note", "No transcript lines match the current filter."));
    return;
  }
  const frag = document.createDocumentFragment();
  for (const item of matched) {
    const kind = classifyLineKind(item.line);
    frag.appendChild(makeEl("pre", `tx-line tx-${kind}`, item.formatted));
  }
  body.appendChild(frag);
}

function renderResultBody(resObj) {
  const body = byId("inspector-body");
  if (!body) return;
  body.replaceChildren();
  if (!resObj || typeof resObj !== "object") {
    body.appendChild(makeEl("p", "note", "No run result payload recorded yet."));
    return;
  }
  const summary = makeEl("dl", "inspector-summary");
  const facts = [
    ["Status", resObj.status ?? "Unknown"],
    ["Stage", resObj.stage ?? "Unknown"],
    ["Model", resObj.model ?? "Not reported"],
    [
      "Duration",
      typeof resObj.durationMs === "number" ? `${(resObj.durationMs / 1000).toFixed(1)}s` : "n/a",
    ],
    [
      "Cost",
      typeof resObj.cost?.amountUsd === "number" ? `$${resObj.cost.amountUsd.toFixed(2)}` : "n/a",
    ],
  ];
  for (const [k, v] of facts) {
    summary.append(makeEl("dt", "", k), makeEl("dd", "", v));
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
  for (const text of items.filter(Boolean)) {
    meta.appendChild(makeEl("span", "meta-chip", text));
  }
}

function renderTranscriptPayload(data, tail) {
  currentLines = Array.isArray(data?.transcript) ? data.transcript : [];
  const badges = [`${currentLines.length} lines`];
  if (data?.truncated) {
    badges.push(tail ? "Showing tail (truncated)" : "Showing head (truncated)");
  }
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

  currentRunId = runId;
  currentMode = mode;
  syncTabButtons();
  markChosenRun(runId);

  title.textContent = mode === "result" ? `Run Result: ${runId}` : `Transcript: ${runId}`;
  renderMetaBadges(["Loading..."]);
  body.replaceChildren(makeEl("p", "note", "Fetching run artifacts..."));
  drawer.setAttribute("aria-busy", "true");
  drawer.hidden = false;

  const suffix = mode === "result" ? "result" : `transcript?tail=${tail ? "1" : "0"}`;
  try {
    const res = await fetch(`/api/runs/${encodeURIComponent(runId)}/${suffix}`, {
      credentials: "same-origin",
      signal: controller.signal,
    });
    const data = await res.json();
    drawer.setAttribute("aria-busy", "false");
    if (!res.ok) {
      renderMetaBadges([`HTTP ${res.status}`]);
      body.replaceChildren(makeEl("p", "danger", data?.error || "Failed to load run details."));
      return;
    }
    if (mode === "result") {
      renderMetaBadges(["Structured result"]);
      renderResultBody(data?.result);
      return;
    }
    renderTranscriptPayload(data, tail);
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") return;
    drawer.setAttribute("aria-busy", "false");
    renderMetaBadges(["Request failed"]);
    body.replaceChildren(makeEl("p", "danger", String(err)));
  }
}

export function openRunInspector(runId, mode = "transcript", triggerEl = null) {
  if (!runId) return;
  lastTriggerEl = triggerEl instanceof HTMLElement ? triggerEl : document.activeElement;
  void fetchRunData(runId, mode, true);
  const title = byId("inspector-title");
  if (title instanceof HTMLElement) {
    title.setAttribute("tabindex", "-1");
    title.focus();
  }
}

export function closeRunInspector() {
  const drawer = byId("run-inspector-drawer");
  if (!drawer || drawer.hidden) return;
  if (activeAbort) activeAbort.abort();
  drawer.hidden = true;
  markChosenRun("");
  if (lastTriggerEl instanceof HTMLElement && lastTriggerEl.isConnected) {
    lastTriggerEl.focus();
  }
  lastTriggerEl = null;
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
  if (kindBtn) {
    currentKindFilter = kindBtn.getAttribute("data-tx-kind") || "all";
    for (const pill of document.querySelectorAll("[data-tx-kind]")) {
      pill.setAttribute("aria-pressed", String(pill === kindBtn));
    }
    if (currentMode === "transcript") renderFilteredTranscript();
  }
}

export function initInspector() {
  byId("inspector-close-btn")?.addEventListener("click", closeRunInspector);
  byId("inspector-tab-transcript")?.addEventListener("click", () => {
    if (currentRunId) void fetchRunData(currentRunId, "transcript", true);
  });
  byId("inspector-tab-result")?.addEventListener("click", () => {
    if (currentRunId) void fetchRunData(currentRunId, "result", true);
  });
  byId("inspector-load-head-btn")?.addEventListener("click", () => {
    if (currentRunId) void fetchRunData(currentRunId, "transcript", false);
  });
  byId("inspector-copy-btn")?.addEventListener("click", () => {
    const text = byId("inspector-body")?.textContent ?? "";
    if (text && navigator.clipboard?.writeText) void navigator.clipboard.writeText(text);
  });
  byId("inspector-search")?.addEventListener("input", (ev) => {
    currentSearch = ev.target instanceof HTMLInputElement ? ev.target.value : "";
    if (currentMode === "transcript") renderFilteredTranscript();
  });
  document.addEventListener("click", handleInspectorClick);
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") closeRunInspector();
  });
}

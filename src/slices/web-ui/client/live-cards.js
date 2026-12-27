import { appendUniqueLinks, makeBtn, makeEl, makeExternalLink, safeHttpsUrl } from "./overlays.js";

export const RUN_SOURCE_LABELS = Object.freeze({
  "local-artifact": "Local artifact",
  "github-actions": "GitHub Actions + telemetry",
  "snapshot-telemetry": "Telemetry snapshot",
  "lifecycle-event": "Lifecycle event",
});

function formatInspectorDuration(ms) {
  return typeof ms === "number" ? `${(ms / 1000).toFixed(1)}s` : "Not reported";
}

function appendInspectorDurationFacts(facts, resObj) {
  const durBase = formatInspectorDuration(resObj.durationMs);
  const hasJobs = typeof resObj.jobCount === "number" && resObj.jobCount > 0;
  const dur =
    typeof resObj.durationMs === "number" && hasJobs
      ? `${durBase} (${resObj.jobCount} jobs)`
      : durBase;
  facts.push(["Duration", dur]);
  if (
    typeof resObj.spanDurationMs === "number" &&
    typeof resObj.durationMs === "number" &&
    Math.abs(resObj.spanDurationMs - resObj.durationMs) >= 1000
  ) {
    facts.push(["Trace Span Duration", formatInspectorDuration(resObj.spanDurationMs)]);
  }
}

function trimmedStr(val) {
  return typeof val === "string" ? val.trim() : "";
}

function resolveElapsedMs(resObj, startMs) {
  const dur = resObj?.durationMs;
  if (typeof dur === "number" && Number.isFinite(dur) && dur >= 0) return dur;
  const recStr = trimmedStr(resObj?.recordedAt);
  const recMs = recStr ? Date.parse(recStr) : Number.NaN;
  return Number.isFinite(recMs) && recMs >= startMs ? recMs - startMs : null;
}

function formatWallClockSpan(discloseLimits, resObj) {
  const startedAt = trimmedStr(discloseLimits.startedAt);
  const deadlineAt = trimmedStr(discloseLimits.deadlineAt);
  const startMs = startedAt ? Date.parse(startedAt) : Number.NaN;
  const deadlineMs = deadlineAt ? Date.parse(deadlineAt) : Number.NaN;
  if (!Number.isFinite(startMs) || !Number.isFinite(deadlineMs) || deadlineMs <= startMs) {
    return [startedAt && `started: ${startedAt}`, deadlineAt && `deadline: ${deadlineAt}`].filter(
      Boolean,
    );
  }
  const budgetMs = deadlineMs - startMs;
  const elapsedMs = resolveElapsedMs(resObj, startMs);
  const progress =
    elapsedMs === null
      ? `budget: ${formatInspectorDuration(budgetMs)}`
      : `elapsed ${formatInspectorDuration(elapsedMs)} / ${formatInspectorDuration(budgetMs)} (${Math.round((elapsedMs / budgetMs) * 100)}%${elapsedMs > budgetMs ? ", exceeded" : ""})`;
  return [progress, `deadline: ${deadlineAt}`];
}

export function formatDiscloseLimitsSummary(discloseLimits, resObj = null) {
  if (!discloseLimits || typeof discloseLimits !== "object") return "";
  const parts = [];
  if (typeof discloseLimits.maxTurns === "boolean") {
    parts.push(`maxTurns: ${discloseLimits.maxTurns ? "on" : "off"}`);
  }
  if (typeof discloseLimits.timeoutMs === "number" && Number.isFinite(discloseLimits.timeoutMs)) {
    parts.push(`timeout: ${formatInspectorDuration(discloseLimits.timeoutMs)}`);
  }
  parts.push(...formatWallClockSpan(discloseLimits, resObj));
  if (typeof discloseLimits.notice === "string" && discloseLimits.notice.trim()) {
    parts.push(discloseLimits.notice.trim());
  }
  return parts.join(" · ");
}

function formatProblemListItem(item) {
  if (typeof item === "string") return item.trim();
  if (!item || typeof item !== "object") return "";
  const summary = typeof item.summary === "string" ? item.summary.trim() : "";
  if (!summary) return "";
  const cat =
    typeof item.category === "string" && item.category.trim() ? item.category.trim() : "other";
  const tool = typeof item.tool === "string" && item.tool.trim() ? item.tool.trim() : "";
  const prefix = tool ? `[${cat}/${tool}]` : `[${cat}]`;
  const suffix = item.silentFailure ? " (silent failure)" : "";
  return `${prefix} ${summary}${suffix}`;
}

function appendHarnessResultFacts(facts, resObj) {
  const problems = Array.isArray(resObj.harnessProblems)
    ? resObj.harnessProblems.map(formatProblemListItem).filter(Boolean)
    : [];
  const count =
    typeof resObj.harnessProblemsCount === "number" && Number.isFinite(resObj.harnessProblemsCount)
      ? Math.max(problems.length, resObj.harnessProblemsCount)
      : problems.length;
  if (count > 0) {
    facts.push([
      "Harness problems",
      problems.length > 0
        ? `${count}: ${problems.join(" · ")}`
        : `${count} (contract violation: count reported without problem text)`,
    ]);
  }
  const limitsText = formatDiscloseLimitsSummary(resObj.discloseLimits, resObj);
  if (limitsText) facts.push(["Limit disclosure", limitsText]);
}

export function buildInspectorResultSummary(resObj) {
  const cost =
    typeof resObj.cost?.amountUsd === "number"
      ? `$${resObj.cost.amountUsd.toFixed(2)}`
      : "Not reported";
  const facts = [
    ["Status", humanLabel(resObj.status, "Unknown")],
    ["Stage", resObj.stage ?? "Unknown"],
  ];
  if (resObj.repository) facts.push(["Repository", resObj.repository]);
  if (resObj.source) facts.push(["Source", RUN_SOURCE_LABELS[resObj.source] ?? resObj.source]);
  facts.push(["Model", resObj.modelsUsed?.[0] ?? resObj.model ?? "Not reported"]);
  appendInspectorDurationFacts(facts, resObj);
  facts.push(["Cost", cost]);
  if (typeof resObj.jobCount === "number") facts.push(["GitHub Jobs", String(resObj.jobCount)]);
  if (typeof resObj.spanCount === "number") facts.push(["Trace Spans", String(resObj.spanCount)]);
  appendHarnessResultFacts(facts, resObj);
  const summary = makeEl("dl", "inspector-summary");
  for (const [k, v] of facts) {
    const pair = makeEl("div", "kv-pair");
    pair.append(makeEl("dt", "", k), makeEl("dd", "", v));
    summary.appendChild(pair);
  }
  const links = makeEl("div", "live-links");
  for (const [label, url] of [
    ["GitHub Run", resObj.runUrl],
    ["Work Item", resObj.workItemRef?.url],
    ["Change / PR", resObj.changeRef?.url],
  ]) {
    const safe = safeHttpsUrl(url);
    if (safe) links.appendChild(makeExternalLink(label, safe));
  }
  return { summary, links };
}

const LABEL_OVERRIDES = { "stage.progressed": "Stage progress", ok: "Healthy" };
const STALE_TRANSITION_MS = 300_000;
const FAILED_STATUSES = new Set([
  "failed",
  "failure",
  "fail",
  "error",
  "errored",
  "timeout",
  "timed_out",
  "timed-out",
  "startup_failure",
  "action_required",
]);
const COMPLETED_STATUSES = new Set(["completed", "success", "ok", "pass", "passed"]);
const RUNNING_STATUSES = new Set([
  "running",
  "in_progress",
  "in-progress",
  "queued",
  "pending",
  "requested",
  "waiting",
]);
const WAITING_HUMAN_STATUSES = new Set([
  "waiting-human",
  "waiting_human",
  "needs-human",
  "blocked",
  "hold",
]);
const SKIPPED_STATUSES = new Set(["skip", "skipped"]);
const CANCELLED_STATUSES = new Set(["cancel", "cancelled", "canceled", "cancellation"]);

export function normalizeRunStatusBucket(status) {
  const key = String(status ?? "")
    .trim()
    .toLowerCase();
  if (FAILED_STATUSES.has(key)) return "failed";
  if (WAITING_HUMAN_STATUSES.has(key)) return "waiting-human";
  if (COMPLETED_STATUSES.has(key)) return "completed";
  if (RUNNING_STATUSES.has(key)) return "running";
  if (SKIPPED_STATUSES.has(key)) return "skipped";
  if (CANCELLED_STATUSES.has(key)) return "cancelled";
  return key;
}

export function humanLabel(raw, fallback) {
  const key = String(raw ?? "")
    .trim()
    .toLowerCase();
  if (LABEL_OVERRIDES[key]) return LABEL_OVERRIDES[key];
  const cleaned = key.replaceAll(/[-_.]+/gu, " ").trim();
  return cleaned ? `${cleaned[0].toUpperCase()}${cleaned.slice(1)}` : fallback;
}

export function statusTone(status) {
  const bucket = normalizeRunStatusBucket(status);
  if (bucket === "failed") return "danger";
  if (bucket === "waiting-human") return "warn";
  if (bucket === "completed") return "ok";
  if (bucket === "skipped" || bucket === "cancelled") return "neutral";
  return "info";
}

export function isStaleActiveTransition(ev, nowMs = Date.now()) {
  if (ev.status !== "running" && ev.status !== "waiting-human") return false;
  const ts = Date.parse(ev.timestamp ?? "");
  return Number.isFinite(ts) && nowMs - ts > STALE_TRANSITION_MS;
}

export function describeTransitionBadge(ev, nowMs = Date.now()) {
  const stale = isStaleActiveTransition(ev, nowMs);
  if (!stale) return { tone: statusTone(ev.status), label: humanLabel(ev.status, "Info"), stale };
  return {
    tone: "neutral",
    label: ev.status === "waiting-human" ? "Held (past)" : "Started (past)",
    stale,
  };
}

function appendRunArtifactButtons(actions, run) {
  for (const [mode, label, ok] of [
    ["transcript", "Transcript", Boolean(run.hasTranscript)],
    ["result", "Result", Boolean(run.hasResult)],
  ]) {
    const attrs = { "aria-label": `${label} for ${run.runId}` };
    if (ok) {
      Object.assign(attrs, {
        "data-inspect-run": run.runId,
        "data-inspect-mode": mode,
        ...(run.repository ? { "data-inspect-repo": run.repository } : {}),
      });
    }
    const btn = makeBtn(label, "btn btn-secondary btn-sm", attrs);
    btn.disabled = !ok;
    if (ok) {
      actions.appendChild(btn);
    } else {
      const wrap = makeEl("span", "", "");
      wrap.title = `Local ${mode} unavailable (start server with --artifacts-dir)`;
      wrap.appendChild(btn);
      actions.appendChild(wrap);
    }
  }
}

function appendRunControlButtons(actions, run) {
  if (!run.repository || !/^\d{1,20}$/u.test(String(run.runId ?? ""))) return;
  actions.appendChild(
    makeBtn("Artifacts", "btn btn-secondary btn-sm", {
      "data-toggle-run-artifacts": String(run.runId),
      "data-run-repo": run.repository,
    }),
  );
  const running = normalizeRunStatusBucket(run.status) === "running";
  actions.appendChild(
    makeBtn(running ? "Cancel" : "Delete", "btn btn-ghost btn-sm", {
      [running ? "data-cancel-run" : "data-delete-run"]: String(run.runId),
      "data-run-repo": run.repository,
    }),
  );
}

export function populateRunCard(card, run, formatTimes) {
  card.replaceChildren();
  const head = makeEl("div", "live-event-head");
  head.append(
    makeEl("strong", "", run.runId),
    makeEl("span", `badge badge-${statusTone(run.status)}`, humanLabel(run.status, "Info")),
  );
  const problemCount = Math.max(
    Array.isArray(run.harnessProblems) ? run.harnessProblems.length : 0,
    typeof run.harnessProblemsCount === "number" ? run.harnessProblemsCount : 0,
  );
  if (problemCount > 0) {
    const label = problemCount === 1 ? "1 harness problem" : `${problemCount} harness problems`;
    head.appendChild(makeEl("span", "badge badge-warn", label));
  }
  const dur = typeof run.durationMs === "number" ? `${(run.durationMs / 1000).toFixed(1)}s` : "";
  const cost = typeof run.costUsd === "number" ? `$${run.costUsd.toFixed(2)}` : "";
  const parts = [run.stage, run.repository, run.model, dur, cost].filter(Boolean);
  const meta = makeEl("span", "note");
  for (let i = 0; i < parts.length; i += 1) {
    if (i > 0) meta.appendChild(document.createTextNode(" · "));
    meta.appendChild(makeEl("span", "live-meta-token", parts[i]));
  }
  if (run.recordedAt) {
    if (parts.length > 0) meta.appendChild(document.createTextNode(" · "));
    const timeEl = makeEl("time", "note live-meta-token", run.recordedAt);
    timeEl.setAttribute("datetime", run.recordedAt);
    meta.appendChild(timeEl);
  }
  if (meta.childNodes.length > 0) head.appendChild(meta);
  card.appendChild(head);
  const actions = makeEl("div", "live-links");
  appendRunArtifactButtons(actions, run);
  appendRunControlButtons(actions, run);
  appendUniqueLinks(actions, [
    ["GitHub Run", run.runUrl, `GitHub Run for ${run.runId}`],
    ["Work Item", run.workItemRef?.url, `Work Item for ${run.runId}`],
    ["PR", run.changeRef?.url, `PR for ${run.runId}`],
  ]);
  card.appendChild(actions);
  formatTimes?.(card);
}

function extractPrefillNumber(ev) {
  const raw = String(ev.changeRef?.id ?? ev.workItemRef?.id ?? "");
  return raw.includes("#") ? (raw.split("#").at(-1) ?? "") : raw;
}

function buildEventLinks(ev, onPrefillHil) {
  const links = makeEl("div", "live-links");
  const runId = String(ev?.runRef?.id ?? "");
  const synthetic = ev?.runRef?.runner === "hil-console" || /^(?:dispatch|signal)-/u.test(runId);
  if (runId && !synthetic) {
    const attrs = {
      "data-inspect-run": runId,
      "data-inspect-mode": "transcript",
      ...(ev.repository ? { "data-inspect-repo": ev.repository } : {}),
      "aria-label": `Inspect run ${runId}`,
      title: `Inspect ${runId}`,
    };
    links.appendChild(makeBtn("Inspect run", "btn btn-secondary btn-sm", attrs));
  }
  if (ev.humanActionRequired) {
    const hilBtn = makeBtn("Respond in HIL →", "btn btn-primary btn-sm");
    const prefill = {
      repository: ev.repository ?? "",
      targetKind: ev.changeRef ? "pull_request" : "issue",
      targetNumber: extractPrefillNumber(ev),
    };
    hilBtn.addEventListener("click", () => onPrefillHil?.(prefill));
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

export function buildEventCard(ev, { visible, onPrefillHil }) {
  const badgeInfo = describeTransitionBadge(ev);
  const tone =
    normalizeRunStatusBucket(ev.status) === "failed"
      ? "danger"
      : ev.status === "waiting-human" && !badgeInfo.stale
        ? "warn"
        : "";
  const card = makeEl("div", `live-event-item${tone ? ` ${tone}` : ""}`);
  card.dataset.eventRepo = ev.repository ?? "";
  card.hidden = !visible;
  const head = makeEl("div", "live-event-head");
  head.append(
    makeEl("strong", "", humanLabel(ev.eventType, "Lifecycle event")),
    makeEl("span", `badge badge-${badgeInfo.tone}`, badgeInfo.label),
  );
  const meta = makeEl("span", "note");
  const parts = [ev.repository, ev.stage].filter(Boolean);
  if (parts.length > 0) meta.appendChild(document.createTextNode(`${parts.join(" · ")} · `));
  const time = makeEl("time", "note live-meta-token", ev.timestamp || "");
  if (ev.timestamp) time.setAttribute("datetime", ev.timestamp);
  meta.appendChild(time);
  head.appendChild(meta);
  card.appendChild(head);
  if (ev.humanActionRequired?.summary) {
    const txt = `Action required (tier ${ev.humanActionRequired.tier}): ${ev.humanActionRequired.summary}`;
    card.appendChild(makeEl("div", "action-summary", txt));
  }
  const links = buildEventLinks(ev, onPrefillHil);
  if (links.childNodes.length > 0) card.appendChild(links);
  return card;
}

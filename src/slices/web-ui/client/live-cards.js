import { appendUniqueLinks, makeBtn, makeEl } from "./overlays.js";

const LABEL_OVERRIDES = { "stage.progressed": "Stage progress", ok: "Healthy" };
const STALE_TRANSITION_MS = 300_000;

export function humanLabel(raw, fallback) {
  const key = String(raw ?? "")
    .trim()
    .toLowerCase();
  if (LABEL_OVERRIDES[key]) return LABEL_OVERRIDES[key];
  const cleaned = key.replaceAll(/[-_.]+/gu, " ").trim();
  return cleaned ? `${cleaned[0].toUpperCase()}${cleaned.slice(1)}` : fallback;
}

export function statusTone(status) {
  if (status === "failed" || status === "error") return "danger";
  if (status === "waiting-human") return "warn";
  return status === "completed" || status === "ok" || status === "pass" ? "ok" : "info";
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

export function populateRunCard(card, run, formatTimes) {
  card.replaceChildren();
  const head = makeEl("div", "live-event-head");
  head.append(
    makeEl("strong", "", run.runId),
    makeEl("span", `badge badge-${statusTone(run.status)}`, humanLabel(run.status, "Info")),
  );
  const dur = typeof run.durationMs === "number" ? `${(run.durationMs / 1000).toFixed(1)}s` : "";
  const cost = typeof run.costUsd === "number" ? `$${run.costUsd.toFixed(2)}` : "";
  const parts = [run.stage, run.repository, run.model, dur, cost].filter(Boolean);
  const meta = makeEl("span", "note");
  if (parts.length > 0) meta.appendChild(document.createTextNode(parts.join(" · ")));
  if (run.recordedAt) {
    if (parts.length > 0) meta.appendChild(document.createTextNode(" · "));
    const timeEl = makeEl("time", "note", run.recordedAt);
    timeEl.setAttribute("datetime", run.recordedAt);
    meta.appendChild(timeEl);
  }
  if (meta.childNodes.length > 0) head.appendChild(meta);
  card.appendChild(head);
  const actions = makeEl("div", "live-links");
  for (const [mode, label, ok] of [
    ["transcript", "Transcript", Boolean(run.hasTranscript)],
    ["result", "Result", Boolean(run.hasResult)],
  ]) {
    const tip = `Local ${mode} unavailable (start server with --artifacts-dir)`;
    const attrs = { "aria-label": `${label} for ${run.runId}` };
    if (ok) Object.assign(attrs, { "data-inspect-run": run.runId, "data-inspect-mode": mode });
    const btn = makeBtn(label, "btn btn-secondary btn-sm", attrs);
    btn.disabled = !ok;
    if (ok) {
      actions.appendChild(btn);
    } else {
      const wrap = makeEl("span", "", "");
      wrap.title = tip;
      wrap.appendChild(btn);
      actions.appendChild(wrap);
    }
  }
  appendUniqueLinks(actions, [
    ["GitHub Run", run.runUrl, `GitHub Run for ${run.runId}`],
    ["Work Item", run.workItemRef?.url, `Work Item for ${run.runId}`],
    ["PR", run.changeRef?.url, `PR for ${run.runId}`],
  ]);
  card.appendChild(actions);
  formatTimes?.(card);
}

function buildEventLinks(ev, onPrefillHil) {
  const links = makeEl("div", "live-links");
  const runId = String(ev?.runRef?.id ?? "");
  const synthetic = ev?.runRef?.runner === "hil-console" || /^(?:dispatch|signal)-/u.test(runId);
  if (runId && !synthetic) {
    const attrs = {
      "data-inspect-run": runId,
      "data-inspect-mode": "transcript",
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
      targetNumber: ev.changeRef?.id ?? ev.workItemRef?.id ?? "",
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
    ev.status === "failed"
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
  const time = makeEl("time", "note", ev.timestamp || "");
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

/**
 * Hub 7 (Diagnostics): collection health, correlated traces, local worktrees, and data sources.
 */

import type { DashboardViewModel as Model } from "./dashboard-model.ts";
import { attributedRepository, shortName } from "./evidence.ts";
import { formatDurationMs as duration } from "./formatters.ts";
import { type Query, target } from "./query.ts";
import { badge, type Listing, type Row, rawCell, renderListing } from "./records.ts";
import { escapeHtml as esc, tonePillClass } from "./section-renderers.ts";

const FAIL_SPAN_STATUSES = new Set([
  "failure",
  "fail",
  "failed",
  "error",
  "errored",
  "timeout",
  "timed_out",
  "timed-out",
]);
const OK_SPAN_STATUSES = new Set(["success", "pass", "passed", "ok", "completed"]);

function spanTone(status: string): "ok" | "danger" | "neutral" {
  const lower = status.trim().toLowerCase();
  if (FAIL_SPAN_STATUSES.has(lower)) return "danger";
  return OK_SPAN_STATUSES.has(lower) ? "ok" : "neutral";
}

function buildTraceSpanRow(
  q: Query,
  trace: Model["snapshot"]["traces"]["traces"][number],
  s: Model["snapshot"]["traces"]["traces"][number]["spans"][number],
  assigned: string | undefined,
): Row {
  const entityKind = s.entityKind && s.entityId ? s.entityKind : trace.entityKind;
  const entityId = s.entityKind && s.entityId ? s.entityId : trace.entityId;
  const entity = entityKind && entityId ? `${entityKind} #${entityId}` : "Not reported";
  const inspectBtn = s.runId
    ? `<button type="button" class="btn-secondary btn-sm" data-inspect-run="${esc(s.runId)}" data-inspect-mode="transcript">Inspect</button>`
    : '<span class="muted">-</span>';
  return {
    id: `${trace.traceId}/${s.spanId}`,
    filter: s.status,
    group: [s.lane, ...(assigned ? [] : ["Unattributed"])],
    cells: [
      s.name,
      badge(s.status, spanTone(s.status)),
      entity,
      duration(s.durationMs),
      rawCell(inspectBtn, s.runId ?? ""),
    ],
    fields: {
      Recorded: s.recordedAt,
      Repository: assigned ?? "Unattributed",
      Entity: entity,
      Stage: s.stage,
      Workflow: s.lane,
      Outcome: s.status,
      Duration: duration(s.durationMs),
      "Trace ID": trace.traceId,
      "Span ID": s.spanId,
      Parent: s.parentSpanId ?? "Root",
    },
    links: `<a href="${target(q, "diagnostics", { tab: "traces", q: trace.traceId })}">Same trace</a>`,
  };
}

function traces(vm: Model, q: Query): Listing {
  const rows: Row[] = [];
  const data = vm.snapshot.traces.traces;
  let unattributed = 0;
  for (const trace of data) {
    for (const s of trace.spans) {
      const assigned = attributedRepository(vm, trace, s);
      if (!assigned) unattributed++;
      if (!q.repo || assigned === q.repo) {
        rows.push(buildTraceSpanRow(q, trace, s, assigned));
      }
    }
  }
  rows.sort((a, b) => String(b.fields.Recorded).localeCompare(String(a.fields.Recorded)));
  return {
    title: "Correlated traces",
    columns: [
      "Span",
      "Outcome",
      "Entity",
      { label: "Elapsed", align: "end" },
      { label: "Run", align: "end" },
    ],
    filter: "Outcome",
    group: "Workflow or attribution",
    rows,
    note: q.repo
      ? `${rows.length} spans explicitly name this repository. Unattributed spans are excluded.`
      : `${data.length} traces · ${rows.length} spans · ${unattributed} unattributed · newest first`,
    empty: "No matching trace spans were reported.",
  };
}

function matchesPath(vm: Model, rawPath: string, repo: string): boolean {
  const p = rawPath.replaceAll("\\", "/");
  const short = shortName(vm, repo);
  return (
    p.endsWith(`/${repo}`) ||
    p.includes(`/worktrees/${short}/`) ||
    p.includes(`/worktrees/${repo.replaceAll("/", "-")}-`)
  );
}

function detectWorktreeFlags(
  t: NonNullable<Model["snapshot"]["worktrees"]>["entries"][number],
): string[] {
  const flags: string[] = [];
  if (t.dirty) flags.push("dirty");
  if (t.locked) flags.push("locked");
  if (t.reasons.some((r) => r.includes("prunable") || r.includes("missing"))) {
    flags.push("prunable");
  }
  if (t.stale) flags.push("stale");
  if (t.detached) flags.push("detached");
  return flags;
}

function worktreeTone(
  dirty: boolean,
  hasFlags: boolean,
  unchecked: boolean,
): "ok" | "warn" | "danger" | "neutral" {
  if (dirty) return "danger";
  if (hasFlags) return "warn";
  return unchecked ? "neutral" : "ok";
}

function buildWorktreeRow(t: NonNullable<Model["snapshot"]["worktrees"]>["entries"][number]): Row {
  const flags = detectWorktreeFlags(t);
  const statusUnchecked = typeof t.statusChecked === "boolean" && !t.statusChecked;
  const fallback = statusUnchecked ? "Unchecked" : "Clean";
  const normalizedPath = t.path.replaceAll("\\", "/");
  const tone = worktreeTone(t.dirty, flags.length > 0, statusUnchecked);
  return {
    id: t.path,
    filter: flags.length > 0 ? flags : [fallback],
    cells: [
      t.branch || "Detached",
      badge(flags[0] ?? fallback, tone),
      normalizedPath.split("/").at(-1) ?? normalizedPath,
      t.headSha.slice(0, 8),
    ],
    fields: {
      Path: t.path,
      Branch: t.branch || "Detached",
      Commit: t.headSha,
      State: flags.join(", ") || fallback,
      Repository: t.repository ?? "Unreported",
      "Git status": statusUnchecked ? "Unknown" : t.dirty ? "Dirty" : "Clean",
      Details: t.reasons.join(" · ") || "None",
    },
  };
}

function worktrees(vm: Model, q: Query): Listing {
  const entries = vm.snapshot.worktrees?.entries ?? [];
  return {
    title: "Local worktrees",
    columns: ["Branch", "State", "Directory", { label: "Commit", align: "end" }],
    filter: "State",
    note: q.repo
      ? "Worktrees matching this repository."
      : "Local worktree paths reported by this machine.",
    empty: vm.snapshot.worktrees
      ? "No matching worktrees."
      : "The collector did not provide a worktree report.",
    rows: entries
      .filter(
        (t) =>
          !q.repo || (t.repository ? t.repository === q.repo : matchesPath(vm, t.path, q.repo)),
      )
      .map(buildWorktreeRow),
  };
}

function summarizeCoverageGaps(
  gaps: ReadonlyArray<{ readonly source: string; readonly pr?: number; readonly reason: string }>,
): string {
  if (gaps.length <= 2) {
    return gaps.map((g) => `${g.source}${g.pr ? ` #${g.pr}` : ""} · ${g.reason}`).join(" · ");
  }
  const grouped = new Map<
    string,
    { source: string; reason: string; prCount: number; count: number }
  >();
  for (const g of gaps) {
    const key = `${g.source}\0${g.reason}`;
    const entry = grouped.get(key) ?? { source: g.source, reason: g.reason, prCount: 0, count: 0 };
    entry.count++;
    if (g.pr !== undefined) entry.prCount++;
    grouped.set(key, entry);
  }
  const summaries = [...grouped.values()].map((entry) => {
    const scope =
      entry.prCount > 0
        ? `${entry.prCount} PR${entry.prCount === 1 ? "" : "s"}`
        : `${entry.count}x`;
    return `${entry.source} (${scope}) · ${entry.reason}`;
  });
  return summaries.length <= 2
    ? summaries.join(" · ")
    : `${summaries.slice(0, 2).join(" · ")} · +${summaries.length - 2} more`;
}

function formatDurationFields(
  durationsMs: Readonly<Record<string, number>> | undefined,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(durationsMs ?? {}).map(([key, n]) => [key, duration(n)]),
  );
}

function buildCoverageRecord(r: Model["snapshot"]["status"]["repositories"][number]): Row {
  const cellEvidence = r.stale
    ? "Using saved data"
    : r.gaps?.length
      ? summarizeCoverageGaps(r.gaps)
      : "Incomplete";
  return {
    id: `coverage/${r.repository}`,
    filter: "Incomplete",
    cells: [
      r.repository,
      badge(r.stale ? "Stale" : "Partial", "warn"),
      `${r.prCount} PRs`,
      cellEvidence,
    ],
    fields: {
      Repository: r.repository,
      Observed: r.observedAt,
      "Last complete read": r.lastSuccessAt ?? "Unknown",
      Details: r.gaps?.map((g) => `${g.source}: ${g.reason}`).join(" · ") || "Request failed",
    },
  };
}

function collection(vm: Model): Listing {
  const c = vm.snapshot.collector;
  const records: Row[] = [];
  if (c?.completedAt) {
    records.push({
      id: "collection-time",
      filter: "Timing",
      cells: [
        "Last collection",
        badge("Timing"),
        duration(c.durationsMs?.Total ?? null),
        c.completedAt,
      ],
      fields: {
        Started: c.startedAt ?? vm.observedAt,
        Completed: c.completedAt,
        "Last successful collection": c.lastSuccessAt ?? "Unknown",
        ...formatDurationFields(c.durationsMs),
      },
    });
  }
  for (const r of vm.snapshot.status.repositories) {
    if (r.stale || r.gaps?.length) records.push(buildCoverageRecord(r));
  }
  for (const e of c?.errors ?? []) {
    records.push({
      id: `error/${e.repository}/${records.length}`,
      filter: "Incomplete",
      cells: [e.repository, badge("Error", "danger"), "Collection", e.message],
      fields: { Repository: e.repository, Details: e.message },
    });
  }
  return {
    title: "Collection health",
    columns: ["Check", "Result", "Value", "Evidence"],
    filter: "Result",
    note: "Collection checks describe data availability. Delivery targets are measured separately.",
    rows: [
      ...records,
      ...vm.validationChecks.map((check) => ({
        id: check.id,
        cells: [check.label, badge(check.status, check.tone), check.value, check.detail],
        filter: check.status,
        fields: {
          Check: check.id,
          Value: check.value,
          Details: check.detail,
          Observed: vm.observedAt,
        },
      })),
    ],
  };
}

function sources(): Listing {
  const endpoints = [
    ["/api/state", "All reports, scores, credential labels, trace IDs and local paths"],
    ["/api/status", "Repository and pull request status"],
    ["/api/bottlenecks", "Alerts and costs"],
    ["/api/traces", "Trace spans and outcomes"],
    ["/api/worktrees", "Local worktree paths, branches and commits"],
    ["/api/events", "Real-time SSE lifecycle stream with replay"],
    ["/api/runs", "Discovered run artifacts and transcripts"],
    ["/report", "Standalone self-contained HTML export"],
    ["/healthz", "Collector health, timings and budget"],
  ];
  return {
    title: "Data sources",
    columns: ["Endpoint", "Format", "Contents"],
    note: "Opening a JSON endpoint displays its unfiltered payload.",
    rows: endpoints.map(([route = "", label = ""]) => ({
      id: route,
      cells: [
        route,
        route === "/report" ? "HTML" : route === "/api/events" ? "SSE" : "JSON",
        label,
      ],
      fields: { Endpoint: route, Methods: "GET, HEAD", Contents: label },
      links: `<a href="${route}" data-no-spa>Open ${route}</a>`,
    })),
  };
}

function renderHealthSummaryGrid(vm: Model): string {
  const cards = vm.validationChecks
    .slice(0, 6)
    .map(
      (check) =>
        `<article class="card stack-sm"><div class="between"><h3>${esc(check.label)}</h3><span class="${tonePillClass(check.tone)}">${esc(check.status)}</span></div><strong>${esc(check.value)}</strong><p class="muted">${esc(check.detail)}</p></article>`,
    )
    .join("");
  return `<div class="cards-grid-6">${cards}</div>`;
}

export function renderDiagnosticsHub(vm: Model, q: Query): string {
  const tabs = [
    { id: "collection", label: "Collection health" },
    { id: "traces", label: "Correlated traces" },
    { id: "worktrees", label: "Local worktrees" },
    { id: "sources", label: "Data sources" },
  ];
  const tabBar = `<div class="tabs" role="tablist" aria-label="Diagnostics tabs">${tabs
    .map(
      (t) =>
        `<a class="tab-btn" role="tab" href="${target(q, "diagnostics", { tab: t.id })}" aria-selected="${q.tab === t.id}">${esc(t.label)}</a>`,
    )
    .join("")}</div>`;
  const scopeBadge =
    q.repo && (q.tab === "collection" || q.tab === "sources")
      ? `<span class="badge badge-neutral">Fleet-wide view · scope preserved (${esc(shortName(vm, q.repo))})</span>`
      : "";
  const listing =
    q.tab === "traces"
      ? traces(vm, q)
      : q.tab === "worktrees"
        ? worktrees(vm, q)
        : q.tab === "sources"
          ? sources()
          : collection(vm);
  const topGrid = q.tab === "collection" ? renderHealthSummaryGrid(vm) : "";
  return `<div class="between"><div><h1>Diagnostics</h1><div class="badge-strip"><span class="muted">Collector health, traces, local worktrees, and data endpoints</span> ${scopeBadge}</div></div>${tabBar}</div>${topGrid}${renderListing(q, listing)}`;
}

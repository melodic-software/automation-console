/**
 * Local worktree and correlated trace table builders for Hub 7 (Diagnostics).
 */

import type { DashboardViewModel as Model } from "./dashboard-model.ts";
import { attributedRepository, shortName } from "./evidence.ts";
import { formatDurationMs as duration } from "./formatters.ts";
import { type Query, target } from "./query.ts";
import { badge, type Listing, type Row, rawCell } from "./records.ts";
import { escapeHtml as esc } from "./section-renderers.ts";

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
      Workflow: s.lane,
      Stage: s.stage,
      Repository: assigned ?? "Not attributed to a repository",
      "Trace ID": trace.traceId,
      "Span ID": s.spanId,
      "Run ID": s.runId ?? "Not reported",
      Entity: entity,
      Recorded: s.recordedAt,
      Elapsed: duration(s.durationMs),
    },
    links: `<a href="${target(q, "diagnostics", { tab: "traces", q: trace.traceId })}">Same trace</a>`,
  };
}

export function tracesListing(vm: Model, q: Query): Listing {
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

export function worktreesListing(vm: Model, q: Query): Listing {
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
      .filter((t) =>
        q.repo ? (t.repository ? t.repository === q.repo : matchesPath(vm, t.path, q.repo)) : true,
      )
      .map(buildWorktreeRow),
  };
}

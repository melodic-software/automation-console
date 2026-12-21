/**
 * Local worktree and correlated trace table builders for Hub 7 (Diagnostics).
 */

import { renderTimeTag, statusBadgeLabel } from "./copy-vocabulary.ts";
import type { DashboardViewModel as Model } from "./dashboard-model.ts";
import { attributedRepository, shortName } from "./evidence.ts";
import { formatDurationMs as duration, type MetricTone } from "./formatters.ts";
import { renderProportionalBarSvg } from "./micro-viz.ts";
import { type Query, target } from "./query.ts";
import { type Listing, type Row, rawCell } from "./records.ts";
import { escapeHtml as esc } from "./section-renderers.ts";
import { renderBadge } from "./ui-primitives.ts";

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
const SKIP_SPAN_STATUSES = new Set(["skip", "skipped"]);
const CANCEL_SPAN_STATUSES = new Set(["cancel", "cancelled", "canceled", "cancellation"]);

function normalizeTraceOutcomeLabel(status: string): string {
  const lower = status.trim().toLowerCase();
  if (OK_SPAN_STATUSES.has(lower)) return "Success";
  if (FAIL_SPAN_STATUSES.has(lower)) return "Failed";
  if (SKIP_SPAN_STATUSES.has(lower)) return "Skipped";
  if (CANCEL_SPAN_STATUSES.has(lower)) return "Cancelled";
  return statusBadgeLabel(status);
}

function spanTone(status: string): MetricTone {
  const lower = status.trim().toLowerCase();
  if (FAIL_SPAN_STATUSES.has(lower)) return "danger";
  return OK_SPAN_STATUSES.has(lower) ? "ok" : "neutral";
}

function humanizeToken(raw: string): string {
  const cleaned = raw.trim().replaceAll(/[-_.]+/gu, " ");
  if (!cleaned) return "";
  return `${cleaned.charAt(0).toUpperCase()}${cleaned.slice(1)}`;
}

function formatSpanLabel(name: string, lane: string, stage: string): string {
  const trimmed = name.trim();
  if (trimmed.startsWith("lane-outcome.")) {
    const suffix = trimmed.slice("lane-outcome.".length);
    return humanizeToken(suffix || lane || stage || trimmed);
  }
  if (trimmed.startsWith("stage.")) {
    const suffix = trimmed.slice("stage.".length);
    return humanizeToken(suffix || stage || trimmed);
  }
  return trimmed || humanizeToken(lane || stage || "Span");
}

function buildTraceSpanRow(
  q: Query,
  trace: Model["snapshot"]["traces"]["traces"][number],
  s: Model["snapshot"]["traces"]["traces"][number]["spans"][number],
  assigned: string | undefined,
  maxDurationMs: number,
): Row {
  const entityKind = s.entityKind && s.entityId ? s.entityKind : trace.entityKind;
  const entityId = s.entityKind && s.entityId ? s.entityId : trace.entityId;
  const entity = entityKind && entityId ? `${entityKind} #${entityId}` : "Not recorded";
  const label = formatSpanLabel(s.name, s.lane, s.stage);
  const outcomeLabel = statusBadgeLabel(s.status);
  const outcomeFilter = normalizeTraceOutcomeLabel(s.status);
  const tone = spanTone(s.status);
  const inspectRepoAttr = assigned ? ` data-inspect-repo="${esc(assigned)}"` : "";
  const inspectBtn = s.runId
    ? `<button type="button" class="btn btn-secondary btn-sm" data-inspect-run="${esc(s.runId)}"${inspectRepoAttr} data-inspect-mode="transcript">Inspect</button>`
    : '<span class="muted">None</span>';
  const elapsedCell =
    s.durationMs === null
      ? "Not recorded"
      : rawCell(
          renderProportionalBarSvg({
            value: s.durationMs,
            max: maxDurationMs,
            tone: tone === "danger" ? "danger" : "info",
            ariaLabel: `${label} duration`,
            width: 72,
            height: 8,
            label: duration(s.durationMs),
          }),
          duration(s.durationMs),
        );
  return {
    id: `${trace.traceId}/${s.spanId}`,
    filter: outcomeFilter,
    group: [s.lane, ...(assigned ? [] : ["Unattributed"])],
    cells: [
      rawCell(esc(label), `${label} ${s.name}`),
      rawCell(renderBadge(outcomeLabel, tone), outcomeLabel),
      entity,
      rawCell(renderTimeTag(s.recordedAt, "Not recorded"), s.recordedAt),
      elapsedCell,
      rawCell(inspectBtn, s.runId ?? ""),
    ],
    fields: {
      Span: s.name,
      Workflow: s.lane,
      Stage: s.stage,
      Repository: assigned ?? "Not attributed to a repository",
      "Trace ID": trace.traceId,
      "Span ID": s.spanId,
      "Run ID": s.runId ?? "Not recorded",
      Entity: entity,
      Recorded: s.recordedAt,
      Elapsed: duration(s.durationMs),
    },
    links: `<a class="action-link" href="${target(q, "diagnostics", { tab: "traces", q: trace.traceId })}">Same trace</a>`,
  };
}

export function tracesListing(vm: Model, q: Query): Listing {
  const entries: {
    readonly trace: Model["snapshot"]["traces"]["traces"][number];
    readonly span: Model["snapshot"]["traces"]["traces"][number]["spans"][number];
    readonly assigned: string | undefined;
  }[] = [];
  const data = vm.snapshot.traces.traces;
  let unattributed = 0;
  for (const trace of data) {
    for (const span of trace.spans) {
      const assigned = attributedRepository(vm, trace, span);
      if (!assigned) unattributed++;
      if (!q.repo || assigned === q.repo) {
        entries.push({ trace, span, assigned });
      }
    }
  }
  const maxDurationMs = Math.max(1, ...entries.map((entry) => entry.span.durationMs ?? 0));
  const rows = entries
    .map((entry) => buildTraceSpanRow(q, entry.trace, entry.span, entry.assigned, maxDurationMs))
    .sort((a, b) => String(b.fields.Recorded).localeCompare(String(a.fields.Recorded)));
  return {
    title: "Correlated traces",
    columns: [
      "Span",
      "Outcome",
      "Entity",
      "Recorded",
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

function worktreeTone(dirty: boolean, hasFlags: boolean, unchecked: boolean): MetricTone {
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
  const titleFlags = flags.map((flag) => statusBadgeLabel(flag));
  const primaryState = titleFlags[0] ?? fallback;
  return {
    id: t.path,
    filter: titleFlags.length > 0 ? titleFlags : [fallback],
    cells: [
      t.branch || "Detached",
      rawCell(renderBadge(primaryState, tone), primaryState),
      normalizedPath.split("/").at(-1) ?? normalizedPath,
      t.headSha.slice(0, 8),
    ],
    fields: {
      Path: t.path,
      Branch: t.branch || "Detached",
      Commit: t.headSha,
      State: titleFlags.join(", ") || fallback,
      Repository: t.repository ?? "Not recorded",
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

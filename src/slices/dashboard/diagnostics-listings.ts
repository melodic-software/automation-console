import { classifyRunStatus, type RunStatusKind } from "../../shared/run-status.ts";
import type {
  CorrelatedTraceTimeline,
  TraceSpanNode,
  WorktreeAuditEntry,
} from "../../shared/types.ts";
import { renderTimeTag, sentenceCase, statusBadgeLabel } from "./copy-vocabulary.ts";
import type { DashboardViewModel as Model } from "./dashboard-model.ts";
import { attributedRepository, shortName } from "./evidence.ts";
import { formatDurationMs as duration, type MetricTone } from "./formatters.ts";
import { renderProportionalBarSvg } from "./micro-viz.ts";
import { type Query, target } from "./query.ts";
import { badge, type Listing, type Row, rawCell } from "./records.ts";
import { escapeHtml as esc } from "./section-renderers.ts";

const TRACE_OUTCOMES: Partial<
  Record<RunStatusKind, { readonly label: string; readonly tone: MetricTone }>
> = {
  ok: { label: "Success", tone: "ok" },
  fail: { label: "Failed", tone: "danger" },
  skip: { label: "Skipped", tone: "neutral" },
  cancel: { label: "Cancelled", tone: "neutral" },
};

function formatSpanLabel(name: string, lane: string, stage: string): string {
  const trimmed = name.trim();
  if (trimmed.startsWith("lane-outcome.")) {
    const suffix = trimmed.slice("lane-outcome.".length);
    return sentenceCase(suffix || lane || stage || trimmed);
  }
  if (trimmed.startsWith("stage.")) {
    const suffix = trimmed.slice("stage.".length);
    return sentenceCase(suffix || stage || trimmed);
  }
  return trimmed || sentenceCase(lane || stage || "Span");
}

function buildTraceSpanRow(
  q: Query,
  trace: CorrelatedTraceTimeline,
  s: TraceSpanNode,
  assigned: string | undefined,
  maxDurationMs: number,
): Row {
  const { entityKind, entityId } = s.entityKind && s.entityId ? s : trace;
  const entity = entityKind && entityId ? `${entityKind} #${entityId}` : "Not recorded";
  const label = formatSpanLabel(s.name, s.lane, s.stage);
  const outcomeLabel = statusBadgeLabel(s.status);
  const outcome = TRACE_OUTCOMES[classifyRunStatus(s.status)];
  const outcomeFilter = outcome?.label ?? outcomeLabel;
  const tone = outcome?.tone ?? "neutral";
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
      badge(outcomeLabel, tone),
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
    links: `<a class="action-link" href="${target(q, "health-waste", { tab: "traces", q: trace.traceId })}">Same trace</a>`,
  };
}

export function tracesListing(vm: Model, q: Query): Listing {
  const entries: {
    readonly trace: CorrelatedTraceTimeline;
    readonly span: TraceSpanNode;
    readonly assigned: string | undefined;
  }[] = [];
  const data = vm.snapshot.traces.traces;
  let unattributed = 0;
  let maxDurationMs = 1;
  for (const trace of data) {
    for (const span of trace.spans) {
      const assigned = attributedRepository(vm, trace, span);
      if (!assigned) unattributed++;
      if (!q.repo || assigned === q.repo) {
        entries.push({ trace, span, assigned });
        maxDurationMs = Math.max(maxDurationMs, span.durationMs ?? 0);
      }
    }
  }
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

function detectWorktreeFlags(t: WorktreeAuditEntry): string[] {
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

function buildWorktreeRow(t: WorktreeAuditEntry): Row {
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
      badge(primaryState, tone),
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

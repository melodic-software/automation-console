/**
 * Pure HTML section rendering helpers shared by standalone `/report` and monitor views.
 * Zero I/O, zero external assets, strict XSS escaping, clean WCAG 2.2 landmarks.
 */

import type {
  BottlenecksReport,
  DodKpiItem,
  DodScorecard,
  TraceQueryReport,
  WorktreeAuditEntry,
  WorktreeAuditReport,
} from "../../shared/types.ts";
import { categoryLabel, pluralize, statusBadgeLabel } from "./copy-vocabulary.ts";
import { renderDodBulletMeter } from "./dod-scorecard.ts";
import { escapeHtml } from "./escape.ts";
import { formatDurationMs, type MetricTone } from "./formatters.ts";

const MAX_TRACE_HTML_ROWS = 60;
const MAX_WORKTREE_HTML_ROWS = 50;

export { escapeHtml };

export function tonePillClass(tone: MetricTone): string {
  return `badge badge-${tone}`;
}

function renderBadge(label: string | number, tone: MetricTone = "neutral"): string {
  return `<span class="badge badge-${escapeHtml(tone)}">${escapeHtml(label)}</span>`;
}

export function sanitizeExternalHref(url: string | undefined): string | null {
  if (typeof url !== "string") return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return trimmed;
  if (/^https?:\/\//iu.test(trimmed)) return trimmed;
  return null;
}

/**
 * Render a flat-surface Program DoD target card with an embedded bullet threshold meter.
 */
export function renderDodCard(item: DodKpiItem, href?: string): string {
  const meter = renderDodBulletMeter(item);
  const badgeHtml = renderBadge(statusBadgeLabel(item.status), item.tone);
  const inner =
    `<div class="between dod-card-head"><span class="dod-card-title">${escapeHtml(item.label)}</span>${badgeHtml}</div>` +
    `<div class="check-value">${escapeHtml(item.currentValue)}</div>` +
    `<div class="viz-strip">${meter}</div>` +
    `<div class="dod-card-meta"><div class="muted">Target: ${escapeHtml(item.target)}</div><div class="muted">${escapeHtml(item.detail)}</div></div>`;
  if (href) {
    return `<a class="check-card dod-card" data-dod-kpi="${escapeHtml(item.id)}" href="${href}">${inner}</a>`;
  }
  return `<article class="check-card dod-card" id="dod-${escapeHtml(item.id)}" data-dod-kpi="${escapeHtml(item.id)}">${inner}</article>`;
}

export function renderDodScorecardSection(scorecard: DodScorecard): string {
  const overallTone: MetricTone =
    scorecard.overallStatus === "pass"
      ? "ok"
      : scorecard.overallStatus === "fail"
        ? "danger"
        : "neutral";
  const badges = [
    renderBadge(`Overall: ${statusBadgeLabel(scorecard.overallStatus)}`, overallTone),
    renderBadge(
      `Pass: ${scorecard.passedCount}/${scorecard.totalCount}`,
      scorecard.passedCount > 0 ? "ok" : "neutral",
    ),
    renderBadge(`Fail: ${scorecard.failedCount}`, scorecard.failedCount > 0 ? "danger" : "neutral"),
    renderBadge(`Pending: ${scorecard.pendingCount}`, "neutral"),
  ].join(" ");

  const cards = scorecard.items.map((item) => renderDodCard(item)).join("\n");

  return `<section aria-labelledby="dod-heading" data-section="dod-scorecard" class="stack-sm">
      <div class="between">
        <h2 id="dod-heading">Delivery Exit Scorecard</h2>
        <div class="badge-strip">${badges}</div>
      </div>
      <div class="cards-grid-6">
        ${cards}
      </div>
    </section>`;
}

export function renderPerfOffendersSection(bottlenecks: BottlenecksReport): string {
  const perfFinding = bottlenecks.bottlenecks.find(
    (item) => item.id === "kpi-perf-budget" || item.category === "perf-budget",
  );
  const offenders = perfFinding?.topOffenders ?? [];
  const thresholdMs = perfFinding?.threshold ?? bottlenecks.kpiRollup.perfBudget.budgetMs;
  const thresholdSec = Math.round(thresholdMs / 1_000);
  const totalBreaches = bottlenecks.kpiRollup.perfBudget.budgetBreaches;

  const badge =
    offenders.length === 0 && totalBreaches > 0
      ? renderBadge(
          `${pluralize(totalBreaches, "breach", "breaches")} · job details unavailable`,
          "warn",
        )
      : offenders.length === 0
        ? renderBadge(`0 offenders (>${thresholdSec}s)`, "ok")
        : renderBadge(
            `Top ${offenders.length} of ${Math.max(totalBreaches, offenders.length)} (>${thresholdSec}s)`,
            "warn",
          );

  const rows = offenders
    .map((offender, idx) => {
      const overMs = Math.max(0, offender.durationMs - (offender.budgetMs ?? thresholdMs));
      const safeUrl = sanitizeExternalHref(offender.url);
      const linkCell = safeUrl
        ? `<a class="action-link" href="${escapeHtml(safeUrl)}" rel="noopener noreferrer" target="_blank">View run <span aria-hidden="true">↗</span></a>`
        : '<span class="muted">Not recorded</span>';
      return `<tr><td class="num" data-label="Rank">#${escapeHtml(idx + 1)}</td><th scope="row"><code>${escapeHtml(offender.job)}</code></th><td data-label="Repository">${escapeHtml(offender.repository)}</td><td class="num" data-label="Duration">${escapeHtml(formatDurationMs(offender.durationMs))}</td><td class="num" data-label="Over Budget">+${escapeHtml(formatDurationMs(overMs))}</td><td data-label="Run / Check">${linkCell}</td></tr>`;
    })
    .join("");

  return `<section aria-labelledby="perf-offenders-heading" data-section="perf-offenders" class="stack-sm">
      <div class="between">
        <h2 id="perf-offenders-heading">Slow CI Checks (&gt;${escapeHtml(thresholdSec)}s budget)</h2>
        <div class="badge-strip">${badge}</div>
      </div>
      <div class="table-wrap table-shell" tabindex="0">
        <table class="matrix">
          <caption class="sr-only">Slow CI Checks</caption>
          <thead><tr><th scope="col" class="num">Rank</th><th scope="col">Job / Check</th><th scope="col">Repository</th><th scope="col" class="num">Duration</th><th scope="col" class="num">Over Budget</th><th scope="col">Run / Check</th></tr></thead>
          <tbody>${rows || `<tr><td colspan="6" class="muted">${totalBreaches > 0 ? "Job details were not reported." : `No checks exceeding ${escapeHtml(formatDurationMs(thresholdMs))} (${escapeHtml(thresholdSec)}s) budget`}</td></tr>`}</tbody>
        </table>
      </div>
    </section>`;
}

export function renderBottlenecksSection(bottlenecks: BottlenecksReport): string {
  let highCount = 0;
  let mediumCount = 0;
  let lowCount = 0;
  for (const item of bottlenecks.bottlenecks) {
    if (item.severity === "high") highCount += 1;
    else if (item.severity === "medium") mediumCount += 1;
    else lowCount += 1;
  }

  const badges =
    bottlenecks.bottlenecks.length === 0
      ? renderBadge("0 active", "ok")
      : [
          renderBadge(`High: ${highCount}`, highCount > 0 ? "danger" : "neutral"),
          renderBadge(`Medium: ${mediumCount}`, mediumCount > 0 ? "warn" : "neutral"),
          renderBadge(`Low: ${lowCount}`, "neutral"),
        ].join(" ");

  const rows = bottlenecks.bottlenecks
    .map((item) => {
      const sevTone: MetricTone =
        item.severity === "high" ? "danger" : item.severity === "medium" ? "warn" : "neutral";
      return `<tr><td data-label="Severity">${renderBadge(statusBadgeLabel(item.severity), sevTone)}</td><td data-label="Category">${escapeHtml(categoryLabel(item.category))}</td><td data-label="Scope">${escapeHtml(item.repository ?? "Fleet")}</td><td data-label="Detail">${escapeHtml(item.summary)}</td></tr>`;
    })
    .join("");

  return `<section aria-labelledby="bottlenecks-heading" data-section="bottlenecks" class="stack-sm">
      <div class="between">
        <h2 id="bottlenecks-heading">Active Bottlenecks &amp; PR Alerts</h2>
        <div class="badge-strip">${badges}</div>
      </div>
      <div class="table-wrap table-shell" tabindex="0">
        <table class="matrix">
          <caption class="sr-only">Active Bottlenecks and PR Alerts</caption>
          <thead><tr><th scope="col">Severity</th><th scope="col">Category</th><th scope="col">Scope</th><th scope="col">Detail</th></tr></thead>
          <tbody>${rows || '<tr><td colspan="4" class="muted">No active bottlenecks</td></tr>'}</tbody>
        </table>
      </div>
    </section>`;
}

export function renderTracesSection(traces: TraceQueryReport, safeApiUrl: string | null): string {
  const flatSpans = traces.traces.flatMap((tr) =>
    tr.spans.map((sp, idx) => ({
      traceId: tr.traceId,
      entity: tr.entityKind && tr.entityId ? `${tr.entityKind}#${tr.entityId}` : "Not recorded",
      span: sp,
      order: idx,
    })),
  );
  const totalSpans = flatSpans.length;
  const sortedNewest = [...flatSpans].sort(
    (a, b) =>
      b.span.recordedAt.localeCompare(a.span.recordedAt) ||
      a.traceId.localeCompare(b.traceId) ||
      b.order - a.order,
  );
  const displayed = sortedNewest.slice(0, MAX_TRACE_HTML_ROWS);

  const traceRows = displayed
    .map(({ traceId, entity, span }) => {
      const dur = span.durationMs === null ? "Not recorded" : formatDurationMs(span.durationMs);
      const idCell =
        traceId.length > 12
          ? `<details><summary><code>${escapeHtml(traceId.slice(0, 12))}</code></summary><code>${escapeHtml(traceId)}</code></details>`
          : `<code>${escapeHtml(traceId)}</code>`;
      return `<tr><td data-label="Trace">${idCell}</td><td data-label="Entity">${escapeHtml(entity)}</td><td data-label="Stage"><code>${escapeHtml(span.stage || "None")}</code></td><th scope="row">${escapeHtml(span.name)}</th><td data-label="Status">${escapeHtml(statusBadgeLabel(span.status))}</td><td class="num" data-label="Duration">${escapeHtml(dur)}</td></tr>`;
    })
    .join("");

  const badgeTone: MetricTone = totalSpans > 0 ? "ok" : "neutral";
  const apiRef = safeApiUrl
    ? `<a class="action-link" href="${escapeHtml(safeApiUrl)}">/api/state</a>`
    : "<code>/api/state</code>";
  const truncationNote =
    totalSpans > MAX_TRACE_HTML_ROWS
      ? `<p class="section-note">Showing newest ${MAX_TRACE_HTML_ROWS} of ${escapeHtml(totalSpans)} spans; full dataset available at ${apiRef}.</p>`
      : "";

  return `<section aria-labelledby="traces-heading" data-section="traces" class="stack-sm">
      <div class="between">
        <h2 id="traces-heading">Correlated Traces</h2>
        <div class="badge-strip">${renderBadge(`${pluralize(traces.traces.length, "trace")} / ${pluralize(totalSpans, "span")}`, badgeTone)}</div>
      </div>
      ${truncationNote}
      <div class="table-wrap table-shell" tabindex="0">
        <table class="matrix">
          <caption class="sr-only">Correlated Traces</caption>
          <thead><tr><th scope="col">Trace</th><th scope="col">Entity</th><th scope="col">Stage</th><th scope="col">Span</th><th scope="col">Status</th><th scope="col" class="num">Duration</th></tr></thead>
          <tbody>${traceRows || '<tr><td colspan="6" class="muted">No trace spans</td></tr>'}</tbody>
        </table>
      </div>
    </section>`;
}

function worktreePriority(entry: WorktreeAuditEntry): number {
  let score = 0;
  if (entry.dirty) score += 100;
  if (entry.locked) score += 50;
  if (entry.reasons.some((r) => r.includes("prunable") || r.includes("missing"))) score += 30;
  if (entry.stale) score += 20;
  if (entry.detached) score += 10;
  return score;
}

export function renderWorktreesSection(
  worktrees: WorktreeAuditReport | null,
  safeApiUrl: string | null,
): string {
  const entries = worktrees?.entries ?? [];
  const sorted = [...entries].sort(
    (a, b) => worktreePriority(b) - worktreePriority(a) || a.path.localeCompare(b.path),
  );
  const displayed = sorted.slice(0, MAX_WORKTREE_HTML_ROWS);

  const summaryStrip = worktrees
    ? [
        renderBadge(`Total: ${worktrees.totalWorktrees}`, "neutral"),
        renderBadge(`Dirty: ${worktrees.dirtyCount}`, worktrees.dirtyCount > 0 ? "danger" : "ok"),
        renderBadge(`Stale: ${worktrees.staleCount}`, worktrees.staleCount > 0 ? "warn" : "ok"),
        renderBadge(
          `Locked: ${worktrees.lockedCount}`,
          worktrees.lockedCount > 0 ? "warn" : "neutral",
        ),
      ].join(" ")
    : renderBadge("No local clones audited", "neutral");

  const apiRef = safeApiUrl
    ? `<a class="action-link" href="${escapeHtml(safeApiUrl)}">/api/state</a>`
    : "<code>/api/state</code>";
  const truncationNote =
    entries.length > MAX_WORKTREE_HTML_ROWS
      ? `<p class="section-note">Showing top ${MAX_WORKTREE_HTML_ROWS} of ${escapeHtml(entries.length)} worktrees (actionable issues first); full dataset available at ${apiRef}.</p>`
      : "";

  const worktreeRows = displayed
    .map(
      (wt) =>
        `<tr><th scope="row"><code>${escapeHtml(wt.path)}</code></th><td data-label="Branch">${escapeHtml(wt.branch)}</td><td data-label="Dirty">${wt.dirty ? "Yes" : "No"}</td><td data-label="Stale">${wt.stale ? "Yes" : "No"}</td><td data-label="Notes">${escapeHtml(wt.reasons.join("; ") || "Clean")}</td></tr>`,
    )
    .join("");

  return `<section aria-labelledby="worktrees-heading" data-section="worktrees" class="stack-sm">
      <div class="between">
        <h2 id="worktrees-heading">Local Worktree Audit</h2>
        <div class="badge-strip">${summaryStrip}</div>
      </div>
      ${truncationNote}
      <div class="table-wrap table-shell" tabindex="0">
        <table class="matrix">
          <caption class="sr-only">Local Worktree Audit</caption>
          <thead><tr><th scope="col">Path</th><th scope="col">Branch</th><th scope="col">Dirty</th><th scope="col">Stale</th><th scope="col">Notes</th></tr></thead>
          <tbody>${worktreeRows || '<tr><td colspan="5" class="muted">No worktrees audited</td></tr>'}</tbody>
        </table>
      </div>
    </section>`;
}

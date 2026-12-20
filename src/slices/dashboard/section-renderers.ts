/**
 * Pure HTML section rendering helpers shared by standalone `/report` and monitor views.
 * Zero I/O, zero external assets, strict XSS escaping, full table accessibility.
 */

import type {
  BottlenecksReport,
  DodScorecard,
  TraceQueryReport,
  WorktreeAuditEntry,
  WorktreeAuditReport,
} from "../../shared/types.ts";
import { categoryLabel, pluralize } from "./copy-vocabulary.ts";
import { formatDurationMs, type MetricTone } from "./formatters.ts";

const MAX_TRACE_HTML_ROWS = 60;
const MAX_WORKTREE_HTML_ROWS = 50;

export function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function tonePillClass(tone: MetricTone): string {
  return `badge badge-${tone}`;
}

export function sanitizeExternalHref(url: string | undefined): string | null {
  if (typeof url !== "string") return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return trimmed;
  if (/^https?:\/\//iu.test(trimmed)) return trimmed;
  return null;
}

export function renderDodScorecardSection(scorecard: DodScorecard): string {
  const overallTone: MetricTone =
    scorecard.overallStatus === "pass"
      ? "ok"
      : scorecard.overallStatus === "fail"
        ? "danger"
        : "neutral";
  const badges = [
    `<span class="${tonePillClass(overallTone)}">Overall: ${escapeHtml(scorecard.overallStatus)}</span>`,
    `<span class="${tonePillClass(scorecard.passedCount > 0 ? "ok" : "neutral")}">Pass: ${escapeHtml(scorecard.passedCount)}/${escapeHtml(scorecard.totalCount)}</span>`,
    `<span class="${tonePillClass(scorecard.failedCount > 0 ? "danger" : "neutral")}">Fail: ${escapeHtml(scorecard.failedCount)}</span>`,
    `<span class="badge badge-neutral">Pending: ${escapeHtml(scorecard.pendingCount)}</span>`,
  ].join(" ");

  const cards = scorecard.items
    .map(
      (
        item,
      ) => `<article class="check-card tone-${escapeHtml(item.tone)}" data-dod-kpi="${escapeHtml(item.id)}">
    <div class="between">
      <span>${escapeHtml(item.label)}</span>
      <span class="${tonePillClass(item.tone)}">${escapeHtml(item.status)}</span>
    </div>
    <div class="check-value">${escapeHtml(item.currentValue)}</div>
    <div class="muted">Target: ${escapeHtml(item.target)}</div>
    <div class="muted">${escapeHtml(item.detail)}</div>
  </article>`,
    )
    .join("\n");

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
  const thresholdSec = Math.round(thresholdMs / 1000);
  const totalBreaches = bottlenecks.kpiRollup.perfBudget.budgetBreaches;

  const badge =
    offenders.length === 0 && totalBreaches > 0
      ? `<span class="badge badge-warn">${escapeHtml(pluralize(totalBreaches, "breach", "breaches"))} · job details unavailable</span>`
      : offenders.length === 0
        ? `<span class="badge badge-ok">0 offenders (&gt;${escapeHtml(thresholdSec)}s)</span>`
        : `<span class="badge badge-warn">Top ${escapeHtml(offenders.length)} of ${escapeHtml(Math.max(totalBreaches, offenders.length))} (&gt;${escapeHtml(thresholdSec)}s)</span>`;

  const rows = offenders
    .map((offender, idx) => {
      const overMs = Math.max(0, offender.durationMs - (offender.budgetMs ?? thresholdMs));
      const safeUrl = sanitizeExternalHref(offender.url);
      const linkCell = safeUrl
        ? `<a class="action-link" href="${escapeHtml(safeUrl)}" rel="noopener noreferrer" target="_blank">View run <span aria-hidden="true">↗</span></a>`
        : '<span class="muted">n/a</span>';
      return `<tr><td class="num">#${escapeHtml(idx + 1)}</td><th scope="row"><code>${escapeHtml(offender.job)}</code></th><td>${escapeHtml(offender.repository)}</td><td class="num">${escapeHtml(formatDurationMs(offender.durationMs))}</td><td class="num">+${escapeHtml(formatDurationMs(overMs))}</td><td>${linkCell}</td></tr>`;
    })
    .join("");

  return `<section aria-labelledby="perf-offenders-heading" data-section="perf-offenders" class="stack-sm">
      <div class="between">
        <h2 id="perf-offenders-heading">Slow CI Checks (&gt;${escapeHtml(thresholdSec)}s budget)</h2>
        <div class="badge-strip">${badge}</div>
      </div>
      <div class="table-wrap table-shell" tabindex="0" role="region" aria-labelledby="perf-offenders-heading">
        <table class="matrix">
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
      ? '<span class="badge badge-ok">0 active</span>'
      : [
          `<span class="${tonePillClass(highCount > 0 ? "danger" : "neutral")}">High: ${escapeHtml(highCount)}</span>`,
          `<span class="${tonePillClass(mediumCount > 0 ? "warn" : "neutral")}">Medium: ${escapeHtml(mediumCount)}</span>`,
          `<span class="${tonePillClass("neutral")}">Low: ${escapeHtml(lowCount)}</span>`,
        ].join(" ");

  const rows = bottlenecks.bottlenecks
    .map((item) => {
      const sevTone: MetricTone =
        item.severity === "high" ? "danger" : item.severity === "medium" ? "warn" : "neutral";
      return `<tr><td><span class="${tonePillClass(sevTone)}">${escapeHtml(item.severity)}</span></td><td>${escapeHtml(categoryLabel(item.category))}</td><td>${escapeHtml(item.repository ?? "Fleet")}</td><td>${escapeHtml(item.summary)}</td></tr>`;
    })
    .join("");

  return `<section aria-labelledby="bottlenecks-heading" data-section="bottlenecks" class="stack-sm">
      <div class="between">
        <h2 id="bottlenecks-heading">Active Bottlenecks &amp; PR Alerts</h2>
        <div class="badge-strip">${badges}</div>
      </div>
      <div class="table-wrap table-shell" tabindex="0" role="region" aria-labelledby="bottlenecks-heading">
        <table class="matrix">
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
      entity: tr.entityKind && tr.entityId ? `${tr.entityKind}#${tr.entityId}` : "n/a",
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
      const dur = span.durationMs === null ? "n/a" : formatDurationMs(span.durationMs);
      const idCell =
        traceId.length > 12
          ? `<details><summary><code>${escapeHtml(traceId.slice(0, 12))}</code></summary><code>${escapeHtml(traceId)}</code></details>`
          : `<code>${escapeHtml(traceId)}</code>`;
      return `<tr><td>${idCell}</td><td>${escapeHtml(entity)}</td><td><code>${escapeHtml(span.stage || "-")}</code></td><th scope="row">${escapeHtml(span.name)}</th><td>${escapeHtml(span.status)}</td><td class="num">${escapeHtml(dur)}</td></tr>`;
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
        <div class="badge-strip"><span class="${tonePillClass(badgeTone)}">${escapeHtml(traces.traces.length)} traces / ${escapeHtml(totalSpans)} spans</span></div>
      </div>
      ${truncationNote}
      <div class="table-wrap table-shell" tabindex="0" role="region" aria-labelledby="traces-heading">
        <table class="matrix">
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
        `<span class="badge badge-neutral">Total: ${escapeHtml(worktrees.totalWorktrees)}</span>`,
        `<span class="${tonePillClass(worktrees.dirtyCount > 0 ? "danger" : "ok")}">Dirty: ${escapeHtml(worktrees.dirtyCount)}</span>`,
        `<span class="${tonePillClass(worktrees.staleCount > 0 ? "warn" : "ok")}">Stale: ${escapeHtml(worktrees.staleCount)}</span>`,
        `<span class="${tonePillClass(worktrees.lockedCount > 0 ? "warn" : "neutral")}">Locked: ${escapeHtml(worktrees.lockedCount)}</span>`,
      ].join(" ")
    : '<span class="badge badge-neutral">No local clones audited</span>';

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
        `<tr><th scope="row"><code>${escapeHtml(wt.path)}</code></th><td>${escapeHtml(wt.branch)}</td><td>${wt.dirty ? "yes" : "no"}</td><td>${wt.stale ? "yes" : "no"}</td><td>${escapeHtml(wt.reasons.join("; ") || "clean")}</td></tr>`,
    )
    .join("");

  return `<section aria-labelledby="worktrees-heading" data-section="worktrees" class="stack-sm">
      <div class="between">
        <h2 id="worktrees-heading">Local Worktree Audit</h2>
        <div class="badge-strip">${summaryStrip}</div>
      </div>
      ${truncationNote}
      <div class="table-wrap table-shell" tabindex="0" role="region" aria-labelledby="worktrees-heading">
        <table class="matrix">
          <thead><tr><th scope="col">Path</th><th scope="col">Branch</th><th scope="col">Dirty</th><th scope="col">Stale</th><th scope="col">Notes</th></tr></thead>
          <tbody>${worktreeRows || '<tr><td colspan="5" class="muted">No worktrees audited</td></tr>'}</tbody>
        </table>
      </div>
    </section>`;
}

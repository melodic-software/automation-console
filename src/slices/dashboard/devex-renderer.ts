import type { KpiEvalBaselines, KpiRepoRevertRework } from "../../shared/kpi-types.ts";
import { formatGroupedInt, pluralize, renderTimeTag } from "./copy-vocabulary.ts";
import type { DashboardViewModel as Model } from "./dashboard-model.ts";
import {
  EMPTY_PHASE,
  resolveEvalStatus,
  resolveReleaseLabel,
  reviewRoundsTone,
} from "./devex-cards.ts";
import { shortName } from "./evidence.ts";
import { formatNullablePercent, formatPercent } from "./formatters.ts";
import { type ColumnSpec, renderColumnHeader } from "./records.ts";
import { escapeHtml as esc } from "./section-renderers.ts";
import { renderBadge } from "./ui-primitives.ts";

const num = (label: string): ColumnSpec => ({ label, align: "end" });

function renderMatrix(
  caption: string,
  columns: readonly ColumnSpec[],
  rows: string,
  empty = "",
): string {
  const body = rows || `<tr><td colspan="${columns.length}" class="muted">${esc(empty)}</td></tr>`;
  return `<div class="table-wrap table-shell" tabindex="0">
      <table class="matrix">
        <caption class="sr-only">${esc(caption)}</caption>
        <thead><tr>${columns.map(renderColumnHeader).join("")}</tr></thead>
        <tbody>${body}</tbody>
      </table>
    </div>`;
}

function renderPhaseLatencyTable(vm: Model): string {
  const lat = vm.snapshot.bottlenecks.kpiRollup.devexLatency;
  const pta = lat?.pushToApprovalMs ?? EMPTY_PHASE;
  const atm = lat?.approvalToMergeMs ?? EMPTY_PHASE;
  const mtr = lat?.mergeToReleaseMs ?? EMPTY_PHASE;
  const pendingRel = lat?.pendingReleaseCount ?? 0;

  const relStatus =
    mtr.count > 0
      ? renderBadge("Measured", "ok")
      : pendingRel > 0
        ? renderBadge(`Pending (${pendingRel})`, "warn")
        : renderBadge("No data", "neutral");

  const phaseRows = [
    {
      label: "First push -> Approval",
      stats: pta,
      pendingCount: 0,
      status: pta.count > 0 ? renderBadge("Measured", "ok") : renderBadge("No data", "neutral"),
    },
    {
      label: "Approval -> Merge",
      stats: atm,
      pendingCount: 0,
      status: atm.count > 0 ? renderBadge("Measured", "ok") : renderBadge("No data", "neutral"),
    },
    {
      label: "Merge -> Release",
      stats: mtr,
      pendingCount: pendingRel,
      status: relStatus,
    },
  ];

  const body = phaseRows
    .map(
      (row) =>
        `<tr><th scope="row">${esc(row.label)}</th><td class="num" data-label="P50">${esc(resolveReleaseLabel(row.stats, row.pendingCount, "p50Ms"))}</td><td class="num" data-label="P90">${esc(resolveReleaseLabel(row.stats, row.pendingCount, "p90Ms"))}</td><td class="num" data-label="Samples">${formatGroupedInt(row.stats.count)}</td><td data-label="Status">${row.status}</td></tr>`,
    )
    .join("");

  return `<article class="card stack-sm" data-subsection="devex-latency">
    <div class="card-head">
      <h3>3-Phase DevEx Latency</h3>
      ${renderBadge(pendingRel > 0 ? pluralize(pendingRel, "pending release") : "Section 9 parity", pendingRel > 0 ? "warn" : "info")}
    </div>
    ${renderMatrix("3-Phase DevEx Latency Breakdown", ["Phase", num("P50"), num("P90"), num("Samples"), "Status"], body)}
  </article>`;
}

function renderReviewRoundsCard(vm: Model, scopeRepo: string): string {
  const rr = vm.snapshot.bottlenecks.kpiRollup.reviewRounds;
  const scopedRepos = (rr?.byRepo ?? []).filter((r) => !scopeRepo || r.repository === scopeRepo);
  const tone = reviewRoundsTone((rr?.prCount ?? 0) > 0, rr?.reviewRoundsP95 ?? null);
  const badges = [
    renderBadge(`P50: ${rr?.reviewRoundsP50 ?? "n/a"}`, tone),
    renderBadge(`P95: ${rr?.reviewRoundsP95 ?? "n/a"}`, tone),
    renderBadge(pluralize(rr?.prCount ?? 0, "PR"), "neutral"),
  ].join(" ");
  const rows = scopedRepos
    .slice(0, 12)
    .map(
      (r) =>
        `<tr><th scope="row"><span class="repo-cell" title="${esc(r.repository)}">${esc(shortName(vm, r.repository))}</span></th><td class="num" data-label="PRs">${formatGroupedInt(r.prCount)}</td><td class="num" data-label="P50">${esc(r.reviewRoundsP50 ?? "n/a")}</td><td class="num" data-label="P95">${esc(r.reviewRoundsP95 ?? "n/a")}</td><td class="num" data-label="Max">${esc(r.maxReviewRounds ?? "n/a")}</td></tr>`,
    )
    .join("");
  return `<article class="card stack-sm" data-subsection="review-rounds">
    <div class="card-head">
      <h3>Review Rounds (FIG B)</h3>
      <div class="badge-strip">${badges}</div>
    </div>
    ${renderMatrix("Review Rounds per Repository", ["Repository", num("PRs"), num("P50"), num("P95"), num("Max")], rows, "No review-round samples recorded yet")}
  </article>`;
}

function renderRevertRepoRow(r: KpiRepoRevertRework): string {
  return `<tr><th scope="row"><span class="repo-cell">${esc(r.repository)}</span></th><td class="num" data-label="Merges">${formatGroupedInt(r.totalMerges)}</td><td class="num" data-label="Explicit">${formatGroupedInt(r.explicitReverts)}</td><td class="num" data-label="Labeled">${formatGroupedInt(r.labeledReverts)}</td><td class="num" data-label="Silent">${formatGroupedInt(r.silentReverts)}</td><td class="num" data-label="Reverts/1k">${r.revertRatePer1k.toFixed(1)}</td><td class="num" data-label="Fix-forward">${esc(formatPercent(r.fixForwardRate))} (${formatGroupedInt(r.fixForwardMerges)})</td></tr>`;
}

function renderRevertReworkCard(vm: Model, scopeRepo: string): string {
  const rev = vm.snapshot.bottlenecks.kpiRollup.postMergeRevert;
  const scopedRepos = (rev.byRepo ?? []).filter((r) => !scopeRepo || r.repository === scopeRepo);
  const windows = rev.byWindow ?? [];
  const badges = [
    renderBadge(
      `${(rev.revertRatePer1k ?? 0).toFixed(1)} / 1k`,
      rev.revertedMerges > 0 ? "warn" : "ok",
    ),
    renderBadge(`Explicit: ${rev.explicitReverts ?? 0}`, "neutral"),
    renderBadge(`Labeled: ${rev.labeledReverts ?? 0}`, "neutral"),
    renderBadge(
      `Silent: ${rev.silentReverts ?? 0}`,
      (rev.silentReverts ?? 0) > 0 ? "danger" : "neutral",
    ),
    renderBadge(
      `Fix-forward: ${formatPercent(rev.fixForwardRate ?? 0)}`,
      (rev.fixForwardRate ?? 0) >= 0.25 ? "warn" : "info",
    ),
  ].join(" ");
  const repoRows = scopedRepos.slice(0, 12).map(renderRevertRepoRow).join("");
  const trendRows = windows
    .slice(-6)
    .map(
      (w) =>
        `<tr><th scope="row"><code>${esc(w.window)}</code></th><td class="num" data-label="Merges">${formatGroupedInt(w.totalMerges)}</td><td class="num" data-label="Reverts">${formatGroupedInt(w.totalReverts)}</td><td class="num" data-label="Reverts/1k">${w.revertRatePer1k.toFixed(1)}</td><td class="num" data-label="Fix-forward">${esc(formatPercent(w.fixForwardRate))}</td></tr>`,
    )
    .join("");
  const trendHtml =
    windows.length > 0
      ? renderMatrix(
          "Monthly Revert and Fix-Forward Trend",
          ["Window", num("Merges"), num("Reverts"), num("Reverts / 1k"), num("Fix-Forward")],
          trendRows,
        )
      : "";
  return `<article class="card stack-sm" data-subsection="revert-rework">
    <div class="card-head">
      <h3>Reverts &amp; Fix-Forwards (FIG E)</h3>
      <div class="badge-strip">${badges}</div>
    </div>
    ${renderMatrix("Reverts and Fix-Forward Rework by Repository", ["Repository", num("Merges"), num("Explicit"), num("Labeled"), num("Silent"), num("Reverts / 1k"), num("Fix-Forward")], repoRows, "No merged PR revert/rework records yet")}
    ${trendHtml}
  </article>`;
}

function evalStatusBadge(evals: KpiEvalBaselines | undefined): string {
  if (!evals || evals.runCount === 0) return renderBadge("No eval runs", "neutral");
  const status = resolveEvalStatus(evals);
  return renderBadge(status.label, status.tone);
}

function suiteStatusBadge(baselinePass: boolean | null): string {
  if (typeof baselinePass === "boolean") {
    return baselinePass ? renderBadge("Pass", "ok") : renderBadge("Fail", "danger");
  }
  return renderBadge("Recorded", "neutral");
}

function flagCell(enabled: boolean): string {
  return enabled ? renderBadge("On", "ok") : renderBadge("Off", "neutral");
}

function renderEvalAndAdoptionCard(vm: Model, scopeRepo: string): string {
  const evals = vm.snapshot.bottlenecks.kpiRollup.evalBaselines;
  const adoption = vm.outerLoopAdoption;
  const suites = (evals?.suites ?? []).filter(
    (s) => !scopeRepo || s.repository === scopeRepo || s.repository === "unknown",
  );
  const repos = adoption.byRepo.filter((r) => !scopeRepo || r.repository === scopeRepo);
  const evalBadges = [
    evalStatusBadge(evals),
    renderBadge(`Recall: ${formatNullablePercent(evals?.recall)}`, "info"),
    renderBadge(`Precision: ${formatNullablePercent(evals?.precision)}`, "info"),
    renderBadge(pluralize(evals?.casesEvaluated ?? 0, "case"), "neutral"),
  ].join(" ");
  const suiteRows = suites
    .map((s) => {
      const st = suiteStatusBadge(s.baselinePass);
      return `<tr><th scope="row"><span class="repo-cell">${esc(s.repository)}</span></th><td data-label="Suite"><code>${esc(s.suite)}</code></td><td data-label="Baseline">${st}</td><td class="num" data-label="Recall">${esc(formatNullablePercent(s.recall))}</td><td class="num" data-label="Precision">${esc(formatNullablePercent(s.precision))}</td><td class="num" data-label="Cases">${formatGroupedInt(s.casesEvaluated)}</td><td data-label="Last Run">${renderTimeTag(s.lastRunAt, "Not recorded")}</td></tr>`;
    })
    .join("");
  const adoptionBadges = [
    renderBadge(`Incremental: ${adoption.incrementalCount}/${adoption.totalRepos}`, "info"),
    renderBadge(`Unblock: ${adoption.unblockCount}/${adoption.totalRepos}`, "info"),
    renderBadge(`Red-main: ${adoption.redMainRecoveryCount}/${adoption.totalRepos}`, "info"),
    renderBadge(`Telemetry: ${adoption.telemetryScheduleCount}/${adoption.totalRepos}`, "info"),
    renderBadge(`Policy: ${adoption.policyFileCount}/${adoption.totalRepos}`, "info"),
  ].join(" ");
  const adoptionRows = repos
    .map(
      (r) =>
        `<tr><th scope="row"><span class="repo-cell">${esc(r.repository)}</span></th><td data-label="Incremental">${flagCell(r.incremental)}</td><td data-label="Unblock">${flagCell(r.unblock)}</td><td data-label="Red-Main">${flagCell(r.redMainRecovery)}</td><td data-label="Telemetry">${flagCell(r.telemetrySchedule)}</td><td data-label="Policy File">${flagCell(r.policyFile)}</td></tr>`,
    )
    .join("");
  return `<article class="card stack-sm" data-subsection="outer-loop-evals">
    <div class="card-head">
      <h3>Outer Loop &amp; Eval Baselines (FIG D)</h3>
      <div class="badge-strip">${evalBadges}</div>
    </div>
    <div class="muted">Last eval run: ${renderTimeTag(evals?.lastRunAt, "Not recorded")}</div>
    ${renderMatrix("Eval Baseline Suites", ["Repository", "Suite", "Baseline", num("Recall"), num("Precision"), num("Cases"), "Last Run"], suiteRows, "No eval-review-pipeline baseline artifacts ingested yet")}
    <div class="between"><strong>Outer-loop capability adoption</strong><div class="badge-strip">${adoptionBadges}</div></div>
    ${renderMatrix("Per-Repository Outer Loop Adoption", ["Repository", "Incremental", "Unblock", "Red-Main Recovery", "Telemetry Schedule", "Policy File"], adoptionRows, "No repositories configured yet")}
  </article>`;
}

export function renderDevExOuterLoopSection(vm: Model, scopeRepo = ""): string {
  return `<section aria-labelledby="devex-outer-loop-heading" data-section="devex-outer-loop" class="stack-md">
    <div class="between">
      <h2 id="devex-outer-loop-heading">Empirical DevEx &amp; Outer Loop</h2>
      <div class="badge-strip">${evalStatusBadge(vm.snapshot.bottlenecks.kpiRollup.evalBaselines)}</div>
    </div>
    <div class="spend-split-grid">
      ${renderPhaseLatencyTable(vm)}
      ${renderReviewRoundsCard(vm, scopeRepo)}
    </div>
    ${renderRevertReworkCard(vm, scopeRepo)}
    ${renderEvalAndAdoptionCard(vm, scopeRepo)}
  </section>`;
}

export function renderOuterLoopDiagnosticsCard(vm: Model): string {
  const evals = vm.snapshot.bottlenecks.kpiRollup.evalBaselines;
  const adoption = vm.outerLoopAdoption;
  const recallText = formatNullablePercent(evals?.recall);
  const precText = formatNullablePercent(evals?.precision);
  return `<section class="card stack-sm" aria-labelledby="diag-outer-loop-heading" data-section="outer-loop-diagnostics">
    <div class="card-head">
      <h2 id="diag-outer-loop-heading">Outer loop &amp; eval baselines</h2>
      ${evalStatusBadge(evals)}
    </div>
    <div class="check-value">Recall ${esc(recallText)} · Precision ${esc(precText)} <span class="muted">(${formatGroupedInt(evals?.casesEvaluated ?? 0)} cases)</span></div>
    <div class="muted">Adoption (${adoption.totalRepos} repos): incremental ${adoption.incrementalCount} · unblock ${adoption.unblockCount} · red-main ${adoption.redMainRecoveryCount} · telemetry ${adoption.telemetryScheduleCount} · policy ${adoption.policyFileCount}</div>
    <div class="muted">Last eval run ${renderTimeTag(evals?.lastRunAt, "Not recorded")}</div>
  </section>`;
}

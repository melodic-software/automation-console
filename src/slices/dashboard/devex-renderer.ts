/**
 * Pure SSR section renderer for Empirical DevEx & Outer Loop telemetry:
 * 3-phase latency breakdown (Section 9), FIG B review rounds, FIG E reverts & fix-forwards,
 * and FIG D eval baselines + per-repo outer-loop capability adoption.
 * Zero Node builtins, zero I/O, strict XSS escaping, zero em-dashes.
 */

import type { KpiEvalBaselines, KpiRepoRevertRework } from "../../shared/kpi-types.ts";
import { formatGroupedInt, pluralize, renderTimeTag } from "./copy-vocabulary.ts";
import type { DashboardViewModel as Model } from "./dashboard-model.ts";
import { formatDurationMs, formatPercent, type MetricTone } from "./formatters.ts";
import { escapeHtml as esc } from "./section-renderers.ts";
import { renderBadge } from "./ui-primitives.ts";

function renderPhaseLatencyTable(vm: Model): string {
  const lat = vm.snapshot.bottlenecks.kpiRollup.devexLatency;
  const pta = lat?.pushToApprovalMs ?? { count: 0, p50Ms: null, p90Ms: null };
  const atm = lat?.approvalToMergeMs ?? { count: 0, p50Ms: null, p90Ms: null };
  const mtr = lat?.mergeToReleaseMs ?? { count: 0, p50Ms: null, p90Ms: null };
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
      status: pta.count > 0 ? renderBadge("Measured", "ok") : renderBadge("No data", "neutral"),
    },
    {
      label: "Approval -> Merge",
      stats: atm,
      status: atm.count > 0 ? renderBadge("Measured", "ok") : renderBadge("No data", "neutral"),
    },
    {
      label: "Merge -> Release",
      stats: mtr,
      status: relStatus,
    },
  ];

  const body = phaseRows
    .map(
      (row) =>
        `<tr><th scope="row">${esc(row.label)}</th><td class="num" data-label="P50">${esc(row.stats.count > 0 ? formatDurationMs(row.stats.p50Ms) : row.label.includes("Release") && pendingRel > 0 ? "Pending" : "n/a")}</td><td class="num" data-label="P90">${esc(row.stats.count > 0 ? formatDurationMs(row.stats.p90Ms) : row.label.includes("Release") && pendingRel > 0 ? "Pending" : "n/a")}</td><td class="num" data-label="Samples">${formatGroupedInt(row.stats.count)}</td><td data-label="Status">${row.status}</td></tr>`,
    )
    .join("");

  return `<article class="card stack-sm" data-subsection="devex-latency">
    <div class="card-head">
      <h3>3-Phase DevEx Latency</h3>
      ${renderBadge(pendingRel > 0 ? `${pendingRel} pending release` : "Section 9 parity", pendingRel > 0 ? "warn" : "info")}
    </div>
    <div class="table-wrap table-shell" tabindex="0">
      <table class="matrix">
        <caption class="sr-only">3-Phase DevEx Latency Breakdown</caption>
        <thead><tr><th scope="col">Phase</th><th scope="col" class="num">P50</th><th scope="col" class="num">P90</th><th scope="col" class="num">Samples</th><th scope="col">Status</th></tr></thead>
        <tbody>${body}</tbody>
      </table>
    </div>
  </article>`;
}

function renderReviewRoundsCard(vm: Model, scopeRepo: string): string {
  const rr = vm.snapshot.bottlenecks.kpiRollup.reviewRounds;
  const scopedRepos = (rr?.byRepo ?? []).filter((r) => !scopeRepo || r.repository === scopeRepo);
  const tone: MetricTone =
    !rr || rr.prCount === 0
      ? "neutral"
      : (rr.reviewRoundsP95 ?? 0) >= 12
        ? "danger"
        : (rr.reviewRoundsP95 ?? 0) >= 7
          ? "warn"
          : "ok";
  const badges = [
    renderBadge(`P50: ${rr?.reviewRoundsP50 ?? "n/a"}`, tone),
    renderBadge(`P95: ${rr?.reviewRoundsP95 ?? "n/a"}`, tone),
    renderBadge(`${pluralize(rr?.prCount ?? 0, "PR")}`, "neutral"),
  ].join(" ");
  const rows = scopedRepos
    .slice(0, 12)
    .map(
      (r) =>
        `<tr><th scope="row"><span class="repo-cell">${esc(r.repository)}</span></th><td class="num" data-label="PRs">${formatGroupedInt(r.prCount)}</td><td class="num" data-label="P50">${esc(r.reviewRoundsP50 ?? "n/a")}</td><td class="num" data-label="P95">${esc(r.reviewRoundsP95 ?? "n/a")}</td><td class="num" data-label="Max">${esc(r.maxReviewRounds ?? "n/a")}</td></tr>`,
    )
    .join("");
  return `<article class="card stack-sm" data-subsection="review-rounds">
    <div class="card-head">
      <h3>Review Rounds (FIG B)</h3>
      <div class="badge-strip">${badges}</div>
    </div>
    <div class="table-wrap table-shell" tabindex="0">
      <table class="matrix">
        <caption class="sr-only">Review Rounds per Repository</caption>
        <thead><tr><th scope="col">Repository</th><th scope="col" class="num">PRs</th><th scope="col" class="num">P50</th><th scope="col" class="num">P95</th><th scope="col" class="num">Max</th></tr></thead>
        <tbody>${rows || '<tr><td colspan="5" class="muted">No review-round samples recorded yet</td></tr>'}</tbody>
      </table>
    </div>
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
      (rev.revertedMerges ?? 0) > 0 ? "warn" : "ok",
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
      ? `<div class="table-wrap table-shell" tabindex="0"><table class="matrix"><caption class="sr-only">Monthly Revert and Fix-Forward Trend</caption><thead><tr><th scope="col">Window</th><th scope="col" class="num">Merges</th><th scope="col" class="num">Reverts</th><th scope="col" class="num">Reverts / 1k</th><th scope="col" class="num">Fix-Forward</th></tr></thead><tbody>${trendRows}</tbody></table></div>`
      : "";
  return `<article class="card stack-sm" data-subsection="revert-rework">
    <div class="card-head">
      <h3>Reverts &amp; Fix-Forwards (FIG E)</h3>
      <div class="badge-strip">${badges}</div>
    </div>
    <div class="table-wrap table-shell" tabindex="0">
      <table class="matrix">
        <caption class="sr-only">Reverts and Fix-Forward Rework by Repository</caption>
        <thead><tr><th scope="col">Repository</th><th scope="col" class="num">Merges</th><th scope="col" class="num">Explicit</th><th scope="col" class="num">Labeled</th><th scope="col" class="num">Silent</th><th scope="col" class="num">Reverts / 1k</th><th scope="col" class="num">Fix-Forward</th></tr></thead>
        <tbody>${repoRows || '<tr><td colspan="7" class="muted">No merged PR revert/rework records yet</td></tr>'}</tbody>
      </table>
    </div>
    ${trendHtml}
  </article>`;
}

function evalStatusBadge(evals: KpiEvalBaselines | undefined): string {
  if (!evals || evals.runCount === 0) return renderBadge("No eval runs", "neutral");
  if (evals.failingSuites > 0 || (typeof evals.baselinePass === "boolean" && !evals.baselinePass)) {
    return renderBadge("Fail", "danger");
  }
  if (typeof evals.baselinePass === "boolean" && evals.baselinePass) {
    return renderBadge("Pass", "ok");
  }
  return renderBadge("Recorded", "info");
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
    renderBadge(`Recall: ${evals?.recall == null ? "n/a" : formatPercent(evals.recall)}`, "info"),
    renderBadge(
      `Precision: ${evals?.precision == null ? "n/a" : formatPercent(evals.precision)}`,
      "info",
    ),
    renderBadge(`${pluralize(evals?.casesEvaluated ?? 0, "case")}`, "neutral"),
  ].join(" ");
  const suiteRows = suites
    .map((s) => {
      const st = suiteStatusBadge(s.baselinePass);
      return `<tr><th scope="row"><span class="repo-cell">${esc(s.repository)}</span></th><td data-label="Suite"><code>${esc(s.suite)}</code></td><td data-label="Baseline">${st}</td><td class="num" data-label="Recall">${esc(s.recall === null ? "n/a" : formatPercent(s.recall))}</td><td class="num" data-label="Precision">${esc(s.precision === null ? "n/a" : formatPercent(s.precision))}</td><td class="num" data-label="Cases">${formatGroupedInt(s.casesEvaluated)}</td><td data-label="Last Run">${renderTimeTag(s.lastRunAt, "Not recorded")}</td></tr>`;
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
    <div class="table-wrap table-shell" tabindex="0">
      <table class="matrix">
        <caption class="sr-only">Eval Baseline Suites</caption>
        <thead><tr><th scope="col">Repository</th><th scope="col">Suite</th><th scope="col">Baseline</th><th scope="col" class="num">Recall</th><th scope="col" class="num">Precision</th><th scope="col" class="num">Cases</th><th scope="col">Last Run</th></tr></thead>
        <tbody>${suiteRows || '<tr><td colspan="7" class="muted">No eval-review-pipeline baseline artifacts ingested yet</td></tr>'}</tbody>
      </table>
    </div>
    <div class="between"><strong>Outer-loop capability adoption</strong><div class="badge-strip">${adoptionBadges}</div></div>
    <div class="table-wrap table-shell" tabindex="0">
      <table class="matrix">
        <caption class="sr-only">Per-Repository Outer Loop Adoption</caption>
        <thead><tr><th scope="col">Repository</th><th scope="col">Incremental</th><th scope="col">Unblock</th><th scope="col">Red-Main Recovery</th><th scope="col">Telemetry Schedule</th><th scope="col">Policy File</th></tr></thead>
        <tbody>${adoptionRows || '<tr><td colspan="6" class="muted">No repositories configured yet</td></tr>'}</tbody>
      </table>
    </div>
  </article>`;
}

/** Render the complete Empirical DevEx & Outer Loop section for Hub 4 and `/report`. */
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

/** Render a compact Eval Baselines & Outer Loop status card for Hub 7 (Diagnostics). */
export function renderOuterLoopDiagnosticsCard(vm: Model): string {
  const evals = vm.snapshot.bottlenecks.kpiRollup.evalBaselines;
  const adoption = vm.outerLoopAdoption;
  const recallText = evals?.recall == null ? "n/a" : formatPercent(evals.recall);
  const precText = evals?.precision == null ? "n/a" : formatPercent(evals.precision);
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

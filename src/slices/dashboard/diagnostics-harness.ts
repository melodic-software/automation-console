/**
 * Harness problems collection row and card renderer for Hub 7 (Diagnostics).
 */

import {
  countDistinctHarnessRuns,
  scopeHarnessProblemsReport,
} from "../../shared/harness-problems.ts";
import { pluralize, renderTimeTag } from "./copy-vocabulary.ts";
import type { DashboardViewModel as Model } from "./dashboard-model.ts";
import { shortName } from "./evidence.ts";
import type { MetricTone } from "./formatters.ts";
import type { Query } from "./query.ts";
import { type Row, rawCell } from "./records.ts";
import { escapeHtml as esc } from "./section-renderers.ts";
import { renderBadge } from "./ui-primitives.ts";

export function buildHarnessProblemsCollectionRow(vm: Model): Row | null {
  const hp = vm.snapshot.bottlenecks.harnessProblems;
  if (!hp || hp.totalProblems <= 0) return null;
  const tone: MetricTone = hp.affectedRuns >= 3 || hp.totalProblems >= 5 ? "danger" : "warn";
  const sample =
    hp.entries.find((e) => e.problems.length > 0)?.problems[0] ?? "Reported in telemetry";
  return {
    id: "harness-problems",
    filter: "Harness",
    cells: [
      "Harness problems",
      rawCell(renderBadge("Harness", tone), "Harness"),
      `${pluralize(hp.totalProblems, "problem")} · ${pluralize(hp.affectedRuns, "run")}`,
      sample,
    ],
    fields: {
      Problems: String(hp.totalProblems),
      Runs: String(hp.affectedRuns),
      Repositories: hp.affectedRepos.join(", ") || "Fleet",
      Latest: sample,
    },
  };
}

function renderHarnessProblemEntryRow(
  vm: Model,
  entry: NonNullable<Model["snapshot"]["bottlenecks"]["harnessProblems"]>["entries"][number],
): string {
  const repoLabel =
    entry.repository === "unknown" ? "Unknown repo" : shortName(vm, entry.repository);
  const detail =
    entry.problems.length > 0 ? entry.problems.join(" · ") : pluralize(entry.count, "problem");
  const timeHtml = entry.recordedAt ? ` · ${renderTimeTag(entry.recordedAt, "")}` : "";
  const inspectBtn = entry.runId
    ? ` <button type="button" class="btn btn-secondary btn-sm" data-inspect-run="${esc(entry.runId)}"${entry.repository === "unknown" ? "" : ` data-inspect-repo="${esc(entry.repository)}"`} data-inspect-mode="result">Inspect</button>`
    : "";
  return `<div class="between"><span><strong>${esc(repoLabel)}</strong> <span class="muted">(${esc(entry.stage)})</span> · ${esc(detail)}${timeHtml}</span><span>${renderBadge(pluralize(entry.count, "problem"), "warn")}${inspectBtn}</span></div>`;
}

function renderHarnessExtraFooter(
  shownCount: number,
  scopedCount: number,
  affectedRuns: number,
  shownRuns: number,
): string {
  const remRuns = Math.max(0, affectedRuns - shownRuns);
  if (shownCount > 0 && remRuns > 0) {
    return `<div class="muted">+${remRuns} more affected ${remRuns === 1 ? "run" : "runs"}</div>`;
  }
  const remEntries = Math.max(0, scopedCount - shownCount);
  if (remEntries > 0) {
    return `<div class="muted">+${remEntries} more affected ${remEntries === 1 ? "entry" : "entries"}</div>`;
  }
  return "";
}

export function renderHarnessProblemsSection(vm: Model, q: Query): string {
  const scoped = scopeHarnessProblemsReport(vm.snapshot.bottlenecks.harnessProblems, q.repo);
  if (scoped.total <= 0) {
    return `<section class="card stack-sm" data-section="harness-problems" aria-labelledby="diag-harness-problems-heading"><div class="card-head"><h2 id="diag-harness-problems-heading">Harness problems</h2>${renderBadge("None reported", "ok")}</div><p class="muted">No unattended runs have reported harness problems.</p></section>`;
  }
  const tone: MetricTone = scoped.affectedRuns >= 3 || scoped.total >= 5 ? "danger" : "warn";
  const shown = scoped.entries.slice(0, 10);
  const rowsHtml =
    shown.length > 0
      ? shown.map((entry) => renderHarnessProblemEntryRow(vm, entry)).join("")
      : `<p class="muted">${esc(pluralize(scoped.total, "problem"))} across ${esc(pluralize(scoped.affectedRuns, "run"))} outside the latest ${scoped.fleetEntriesCount} fleet entries.</p>`;
  const extra = renderHarnessExtraFooter(
    shown.length,
    scoped.entries.length,
    scoped.affectedRuns,
    countDistinctHarnessRuns(shown),
  );
  return `<section class="card stack-sm" data-section="harness-problems" aria-labelledby="diag-harness-problems-heading"><div class="card-head"><h2 id="diag-harness-problems-heading">Harness problems</h2>${renderBadge(`${pluralize(scoped.total, "problem")} · ${pluralize(scoped.affectedRuns, "run")}`, tone)}</div><div class="stack-sm">${rowsHtml}</div>${extra}</section>`;
}

import {
  countDistinctHarnessRuns,
  isCountWithoutTextProblemEntry,
  scopeHarnessProblemsReport,
} from "../../shared/harness-problems.ts";
import type { HarnessProblemEntry } from "../../shared/types.ts";
import { pluralize, renderTimeTag } from "./copy-vocabulary.ts";
import type { DashboardViewModel as Model } from "./dashboard-model.ts";
import { shortName } from "./evidence.ts";
import type { MetricTone } from "./formatters.ts";
import type { Query } from "./query.ts";
import { badge, type Row } from "./records.ts";
import { escapeHtml as esc } from "./section-renderers.ts";
import { renderBadge } from "./ui-primitives.ts";

const CONTRACT_VIOLATION_TEXT = "Telemetry contract violation: count reported without problem text";

export function buildHarnessProblemsCollectionRow(vm: Model): Row | null {
  const hp = vm.snapshot.bottlenecks.harnessProblems;
  if (!hp || hp.totalProblems <= 0) return null;
  const violationCount = hp.entries.filter(isCountWithoutTextProblemEntry).length;
  const firstText = hp.entries.find((e) => e.problems.length > 0)?.problems[0];
  const hasViolationOnly = firstText === undefined;
  const tone: MetricTone =
    hasViolationOnly || violationCount > 0 || hp.affectedRuns >= 3 || hp.totalProblems >= 5
      ? "danger"
      : "warn";
  const sample = firstText ?? CONTRACT_VIOLATION_TEXT;
  return {
    id: "harness-problems",
    filter: "Harness",
    cells: [
      "Harness problems",
      badge(hasViolationOnly ? "Contract violation" : "Harness", tone),
      `${pluralize(hp.totalProblems, "problem")} · ${pluralize(hp.affectedRuns, "run")}`,
      sample,
    ],
    fields: {
      Problems: String(hp.totalProblems),
      Runs: String(hp.affectedRuns),
      Repositories: hp.affectedRepos.join(", ") || "Fleet",
      ...(violationCount > 0
        ? { "Contract violations": `${pluralize(violationCount, "entry")} missing problem text` }
        : {}),
      Latest: sample,
    },
  };
}

function renderHarnessProblemEntryRow(vm: Model, entry: HarnessProblemEntry): string {
  const repoLabel =
    entry.repository === "unknown"
      ? "Unknown repo"
      : entry.repository === "local-sidecar"
        ? "Local sidecar"
        : shortName(vm, entry.repository);
  const violation = isCountWithoutTextProblemEntry(entry);
  const detailHtml = violation
    ? ` · <strong>${esc(CONTRACT_VIOLATION_TEXT)}</strong>`
    : entry.problems.length > 0
      ? ` · ${esc(entry.problems.join(" · "))}`
      : "";
  const timeHtml = entry.recordedAt ? ` · ${renderTimeTag(entry.recordedAt, "")}` : "";
  const sourceBadge =
    entry.source === "local-sidecar" ? ` ${renderBadge("Local sidecar", "info")}` : "";
  const countBadge = violation
    ? `${renderBadge("Contract violation", "danger")} ${renderBadge(pluralize(entry.count, "problem"), "danger")}`
    : renderBadge(pluralize(entry.count, "problem"), "warn");
  const canInspect =
    Boolean(entry.runId) &&
    entry.repository !== "local-sidecar" &&
    entry.source !== "local-sidecar";
  const inspectBtn =
    canInspect && entry.runId
      ? ` <button type="button" class="btn btn-secondary btn-sm" data-inspect-run="${esc(entry.runId)}"${entry.repository === "unknown" ? "" : ` data-inspect-repo="${esc(entry.repository)}"`} data-inspect-mode="result">Inspect</button>`
      : "";
  return `<div class="between"><span><strong>${esc(repoLabel)}</strong> <span class="muted">(${esc(entry.stage)})</span>${sourceBadge}${detailHtml}${timeHtml}</span><span>${countBadge}${inspectBtn}</span></div>`;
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
  const violationCount = scoped.entries.filter(isCountWithoutTextProblemEntry).length;
  const tone: MetricTone =
    violationCount > 0 || scoped.affectedRuns >= 3 || scoped.total >= 5 ? "danger" : "warn";
  const shown = scoped.entries.slice(0, 10);
  const rowsHtml =
    shown.length > 0
      ? shown.map((entry) => renderHarnessProblemEntryRow(vm, entry)).join("")
      : `<p class="muted">${esc(pluralize(scoped.total, "problem"))} across ${esc(pluralize(scoped.affectedRuns, "run"))} outside the latest ${scoped.fleetEntriesCount} fleet entries.</p>`;
  const violationBanner =
    violationCount > 0
      ? `<p class="danger">${esc(`${pluralize(violationCount, "run")} violated telemetry contract by reporting harnessProblemsCount > 0 without problem text.`)}</p>`
      : "";
  const extra = renderHarnessExtraFooter(
    shown.length,
    scoped.entries.length,
    scoped.affectedRuns,
    countDistinctHarnessRuns(shown),
  );
  return `<section class="card stack-sm" data-section="harness-problems" aria-labelledby="diag-harness-problems-heading"><div class="card-head"><h2 id="diag-harness-problems-heading">Harness problems</h2>${renderBadge(`${pluralize(scoped.total, "problem")} · ${pluralize(scoped.affectedRuns, "run")}`, tone)}</div>${violationBanner}<div class="stack-sm">${rowsHtml}</div>${extra}</section>`;
}

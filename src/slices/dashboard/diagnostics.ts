/**
 * Hub 7 (Diagnostics): collection health, timing waterfall, API headroom gauge,
 * history limits, correlated traces, local worktrees, and data sources.
 */

import {
  countDistinctHarnessRuns,
  scopeHarnessProblemsReport,
} from "../../shared/harness-problems.ts";
import { formatGroupedInt, pluralize, renderTimeTag, statusBadgeLabel } from "./copy-vocabulary.ts";
import type { DashboardViewModel as Model } from "./dashboard-model.ts";
import { tracesListing, worktreesListing } from "./diagnostics-listings.ts";
import { shortName } from "./evidence.ts";
import { formatDurationMs as duration, formatPercent, type MetricTone } from "./formatters.ts";
import { renderCapacityMeterSvg, renderProportionalBarSvg } from "./micro-viz.ts";
import type { Query } from "./query.ts";
import { type Listing, type Row, rawCell, renderListing } from "./records.ts";
import { escapeHtml as esc } from "./section-renderers.ts";
import { renderBadge, renderSubTabs } from "./ui-primitives.ts";

const DATA_SOURCE_ENDPOINTS: readonly [string, string][] = [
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
  const statusLabel = r.stale ? "Stale" : "Partial";
  return {
    id: `coverage/${r.repository}`,
    filter: "Incomplete",
    cells: [
      r.repository,
      rawCell(renderBadge(statusLabel, "warn"), statusLabel),
      `${r.prCount} PRs`,
      cellEvidence,
    ],
    fields: {
      Repository: r.repository,
      Observed: r.observedAt,
      "Last complete read": r.lastSuccessAt ?? "Not recorded",
      Details:
        r.gaps
          ?.map((g) => `${g.source}${g.pr == null ? "" : ` #${g.pr}`} · ${g.reason}`)
          .join(" · ") || "Request failed",
    },
  };
}

function buildHistorySummaryRow(vm: Model, times: readonly string[], limitCount: number): Row {
  const c = vm.snapshot.collector;
  const label = limitCount > 0 ? "Limited" : "Local";
  const latest = times.at(-1);
  return {
    id: "history",
    filter: label,
    cells: [
      "Local history",
      rawCell(renderBadge(label, limitCount > 0 ? "warn" : "neutral"), label),
      `${c?.cacheEntries ?? "Not recorded"} cached artifacts`,
      rawCell(`Latest span · ${renderTimeTag(latest, "Not recorded")}`, latest ?? "Not recorded"),
    ],
    fields: {
      "Requested since": c?.since ?? "No cutoff supplied",
      "Latest event": c?.latestEventAt ?? "Not recorded",
      "First span": times[0] ?? "Not recorded",
      "Latest span": latest ?? "Not recorded",
      Coverage: limitCount > 0 ? `${limitCount} limits reached` : "No limits reported",
    },
  };
}

function buildHistoryRecords(vm: Model): Row[] {
  const c = vm.snapshot.collector;
  const times = vm.snapshot.traces.traces
    .flatMap((t) => t.spans.map((s) => s.recordedAt))
    .filter((t) => Number.isFinite(Date.parse(t)))
    .sort((a, b) => a.localeCompare(b));
  const limits = c?.historyLimits ?? [];
  const rows: Row[] =
    c?.completedAt || times.length > 0 || limits.length > 0
      ? [buildHistorySummaryRow(vm, times, limits.length)]
      : [];
  const byRepo = new Map<string, string[]>();
  for (const item of limits) {
    const list = byRepo.get(item.repository) ?? [];
    list.push(item.message);
    byRepo.set(item.repository, list);
  }
  for (const [repo, messages] of byRepo) {
    const joined = messages.join(" · ");
    rows.push({
      id: `history/${repo}`,
      filter: "Limited",
      cells: [repo, rawCell(renderBadge("Limited", "warn"), "Limited"), "History", joined],
      fields: { Repository: repo, Limits: joined },
    });
  }
  return rows;
}

function buildHarnessProblemsCollectionRow(vm: Model): Row | null {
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

function collection(vm: Model): Listing {
  const c = vm.snapshot.collector;
  const records: Row[] = [];
  if (c?.completedAt) {
    records.push({
      id: "collection-time",
      filter: "Timing",
      cells: [
        "Last collection",
        rawCell(renderBadge("Timing", "info"), "Timing"),
        duration(c.durationsMs?.Total ?? null),
        rawCell(renderTimeTag(c.completedAt, "Not recorded"), c.completedAt),
      ],
      fields: {
        Started: c.startedAt ?? vm.observedAt,
        Completed: c.completedAt,
        "Last successful collection": c.lastSuccessAt ?? "Not recorded",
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
      cells: [
        e.repository,
        rawCell(renderBadge("Error", "danger"), "Error"),
        "Collection",
        e.message,
      ],
      fields: { Repository: e.repository, Details: e.message },
    });
  }
  records.push(...buildHistoryRecords(vm));
  const harnessRow = buildHarnessProblemsCollectionRow(vm);
  if (harnessRow) records.push(harnessRow);
  return {
    title: "Collection health",
    columns: ["Check", "Result", "Value", "Evidence"],
    filter: "Result",
    note: "Collection checks describe data availability. Delivery targets are measured separately.",
    rows: [
      ...records,
      ...vm.validationChecks.map((check) => {
        const tone: MetricTone = check.status === "info" ? "info" : check.tone;
        const label = statusBadgeLabel(check.status);
        return {
          id: check.id,
          cells: [
            check.label,
            rawCell(renderBadge(label, tone), label),
            check.value,
            check.detailHtml ? rawCell(check.detailHtml, check.detail) : check.detail,
          ],
          filter: label,
          fields: {
            Check: check.id,
            Value: check.value,
            Details: check.detail,
            Observed: vm.observedAt,
          },
        };
      }),
    ],
  };
}

function sources(): Listing {
  return {
    title: "Data sources",
    columns: ["Endpoint", "Format", "Contents"],
    note: "Opening a JSON endpoint displays its unfiltered payload.",
    rows: DATA_SOURCE_ENDPOINTS.map(([route, label]) => ({
      id: route,
      cells: [
        route,
        route === "/report" ? "HTML" : route === "/api/events" ? "SSE" : "JSON",
        label,
      ],
      fields: { Endpoint: route, Methods: "GET, HEAD", Contents: label },
      links: `<a class="action-link" href="${route}" data-no-spa>Open ${route}</a>`,
    })),
  };
}

function renderTimingWaterfallCard(vm: Model): string {
  const c = vm.snapshot.collector;
  const rawEntries = Object.entries(c?.durationsMs ?? {}).filter(
    ([, ms]) => typeof ms === "number" && Number.isFinite(ms) && ms >= 0,
  );
  const phases =
    rawEntries.length > 1
      ? rawEntries.filter(([name]) => name.toLowerCase() !== "total")
      : rawEntries;
  const maxMs = Math.max(1, ...phases.map(([, ms]) => ms));
  const totalMs = c?.durationsMs?.Total ?? null;
  const rowsHtml =
    phases.length > 0
      ? phases
          .map(
            ([name, ms]) =>
              `<div class="between"><span class="muted">${esc(name)}</span>${renderProportionalBarSvg({ value: ms, max: maxMs, tone: "info", ariaLabel: `${name} collection duration`, width: 120, height: 8, label: duration(ms) })}</div>`,
          )
          .join("")
      : '<p class="muted">No collector timing breakdown recorded yet.</p>';
  const completed = renderTimeTag(c?.completedAt, "Not recorded");
  return `<section class="card stack-sm" aria-labelledby="diag-timing-heading">
    <div class="card-head">
      <h2 id="diag-timing-heading">Collection timing</h2>
      ${renderBadge(totalMs === null ? "Not recorded" : `Total ${duration(totalMs)}`, totalMs === null ? "neutral" : "info")}
    </div>
    <div class="stack-sm">${rowsHtml}</div>
    <div class="muted">Completed ${completed}</div>
  </section>`;
}

function renderApiHeadroomCard(vm: Model): string {
  const budget = vm.snapshot.budget;
  if (!budget || budget.limit === null || budget.remaining === null || budget.limit <= 0) {
    return `<section class="card stack-sm" aria-labelledby="diag-headroom-heading">
      <div class="card-head"><h2 id="diag-headroom-heading">GitHub API headroom</h2>${renderBadge("Not recorded", "neutral")}</div>
      <p class="muted">Rate-limit telemetry is recorded during live GitHub polling cycles.</p>
    </section>`;
  }
  const used = Math.max(0, budget.limit - budget.remaining);
  const headroomRatio = budget.remaining / budget.limit;
  const tone: MetricTone = headroomRatio < 0.15 ? "danger" : headroomRatio < 0.35 ? "warn" : "ok";
  const meter = renderCapacityMeterSvg({
    used,
    limit: budget.limit,
    warnRatio: 0.75,
    tone,
    ariaLabel: "GitHub API rate-limit usage",
    width: 200,
    height: 12,
  });
  const reset = renderTimeTag(budget.resetAtIso, "Not recorded");
  const usedRatio = used / budget.limit;
  return `<section class="card stack-sm" aria-labelledby="diag-headroom-heading">
    <div class="card-head">
      <h2 id="diag-headroom-heading">GitHub API headroom</h2>
      ${renderBadge(`${formatPercent(headroomRatio)} remaining`, tone)}
    </div>
    <div class="check-value">${formatGroupedInt(budget.remaining)} / ${formatGroupedInt(budget.limit)} <span class="muted">(${formatPercent(usedRatio)} used)</span></div>
    ${meter}
    <div class="muted">${formatGroupedInt(used)} used · ${formatGroupedInt(budget.notModifiedHits)} ETag 304 cache hits · Resets ${reset}</div>
  </section>`;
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

function renderHarnessProblemsSection(vm: Model, q: Query): string {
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

export function renderDiagnosticsHub(vm: Model, q: Query): string {
  const activeTab =
    q.tab === "traces" || q.tab === "worktrees" || q.tab === "sources" ? q.tab : "collection";
  const scopeBadge =
    q.repo && (activeTab === "collection" || activeTab === "sources")
      ? `<span class="badge badge-neutral">Fleet-wide view · scope preserved (${esc(shortName(vm, q.repo))})</span>`
      : "";
  const listing =
    activeTab === "traces"
      ? tracesListing(vm, q)
      : activeTab === "worktrees"
        ? worktreesListing(vm, q)
        : activeTab === "sources"
          ? sources()
          : collection(vm);
  const topVisuals =
    activeTab === "collection"
      ? `<div class="spend-split-grid">${renderTimingWaterfallCard(vm)}${renderApiHeadroomCard(vm)}</div>${renderHarnessProblemsSection(vm, q)}`
      : "";
  return `<div class="section-head"><div><h1>Diagnostics</h1><div class="badge-strip"><span class="muted">Collector health, traces, local worktrees, and data endpoints</span> ${scopeBadge}</div></div>${renderSubTabs("diagnostics", activeTab, q)}</div>${topVisuals}${renderListing(q, listing)}`;
}

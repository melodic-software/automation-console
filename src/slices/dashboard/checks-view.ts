/**
 * Pure listings and micro-viz summaries for Slow CI Checks and Main Branch Stability
 * (used by Hub 2 PRs & Checks).
 */

import { pluralize, renderTimeTag } from "./copy-vocabulary.ts";
import type { DashboardViewModel as Model } from "./dashboard-model.ts";
import { inScope, shortName } from "./evidence.ts";
import { formatDurationMs as duration } from "./formatters.ts";
import {
  renderDistributionBarSvg,
  renderProportionalBarSvg,
  renderUptimeStripSvg,
} from "./micro-viz.ts";
import { type Query, target } from "./query.ts";
import { badge, type Listing, rawCell } from "./records.ts";
import type { FilterPresetDefinition } from "./registry-types.ts";
import { escapeHtml as esc, sanitizeExternalHref } from "./section-renderers.ts";

const SEVEN_DAYS_MS = 7 * 86_400_000;

function greenPercent(redMs: number, windowMs: number): number {
  return Math.max(0, Math.min(100, (1 - redMs / windowMs) * 100));
}

function scopeSlowChecks(vm: Model, q: Query) {
  const report = vm.snapshot.bottlenecks;
  const finding = report.bottlenecks.find((a) => a.category === "perf-budget");
  const top = finding?.topOffenders ?? [];
  const scoped = top.filter((o) => inScope(q, o.repository));
  const budget = report.kpiRollup.perfBudget;
  const maxMs = Math.max(budget.budgetMs, ...scoped.map((o) => o.durationMs), 1);
  return { finding, top, scoped, budget, maxMs };
}

function renderSlowChecksViz(vm: Model, q: Query): string {
  const { budget, maxMs } = scopeSlowChecks(vm, q);
  const p95 = budget.p95DurationMs ?? 0;
  const tone = budget.budgetBreaches > 0 ? "warn" : budget.checksCount > 0 ? "ok" : "neutral";
  const bar = renderProportionalBarSvg({
    value: p95,
    max: maxMs,
    tone,
    width: 240,
    height: 10,
    ariaLabel: "Slow checks p95 vs peak elapsed",
    label: `p95 ${duration(budget.p95DurationMs)} · budget ${duration(budget.budgetMs)}`,
  });
  return `<div class="viz-strip"><div class="between"><strong>Elapsed vs check duration budget</strong><span class="muted">${esc(pluralize(budget.budgetBreaches, "breach", "breaches"))} / ${esc(pluralize(budget.checksCount, "check"))}</span></div>${bar}</div>`;
}

export function slowChecks(vm: Model, q: Query): Listing {
  const { finding, top, scoped, budget, maxMs } = scopeSlowChecks(vm, q);
  const queueWait = vm.snapshot.bottlenecks.runnerQueueWait;
  const hasJobLevel = top.some((o) => o.recordKind === "job");
  const hasRunLevel = top.some((o) => o.recordKind !== "job");
  const queueSuffix =
    queueWait && queueWait.sampleCount > 0
      ? ` Runner queue p50 ${duration(queueWait.p50Ms)} / p95 ${duration(queueWait.p95Ms)}${(queueWait.hopSampleCount ?? 0) > 0 ? ` (inter-job hop p95 ${duration(queueWait.p95HopWaitMs ?? null)})` : ""}.`
      : "";
  const timingNote =
    hasJobLevel && !hasRunLevel
      ? "Job execution time excludes queue wait."
      : "Run-level timings may include inter-job waits unless job breakdown is present.";
  return {
    title: "Slow checks",
    columns: [
      "Check / Run",
      "Elapsed vs budget",
      "Repository",
      { label: "Over limit", align: "end" },
    ],
    filter: "Repository",
    note: q.repo
      ? `Only checks in the combined slowest checks list can be attributed.${queueSuffix}`
      : `${pluralize(budget.budgetBreaches, "breach", "breaches")} across ${pluralize(budget.checksCount, "check")}. ${top.length} check records available. ${timingNote}${queueSuffix}`,
    empty:
      budget.budgetBreaches > 0
        ? "No matching check details were reported."
        : "No budget breaches reported.",
    rows: scoped.map((o, index) => {
      const limit = o.budgetMs ?? finding?.threshold ?? budget.budgetMs;
      const linkUrl = sanitizeExternalHref(o.url);
      const scopeLabel = o.recordKind === "job" ? "Job" : "Run";
      const elapsedBar = renderProportionalBarSvg({
        value: o.durationMs,
        max: maxMs,
        tone: o.durationMs > limit * 1.5 ? "danger" : "warn",
        width: 110,
        height: 8,
        ariaLabel: `${o.job} elapsed ${duration(o.durationMs)} vs budget ${duration(limit)}`,
        label: duration(o.durationMs),
      });
      return {
        id: [o.repository, o.job, o.durationMs, index].join(":"),
        filter: o.repository,
        cells: [
          o.job,
          rawCell(elapsedBar, duration(o.durationMs)),
          rawCell(
            `<span class="repo-cell">${esc(shortName(vm, o.repository))}</span>`,
            o.repository,
          ),
          duration(Math.max(0, o.durationMs - limit)),
        ],
        fields: {
          [scopeLabel]: o.job,
          Scope: scopeLabel,
          Repository: o.repository,
          [o.recordKind === "job" ? "Job Execution" : "Run Duration"]: duration(o.durationMs),
          ...(typeof o.queueWaitMs === "number" ? { "Queue Wait": duration(o.queueWaitMs) } : {}),
          ...(typeof o.interJobHopWaitMs === "number"
            ? { "Inter-job Hop Wait": duration(o.interJobHopWaitMs) }
            : {}),
          Budget: duration(limit),
        },
        links: linkUrl
          ? `<a href="${esc(linkUrl)}" rel="noopener noreferrer" target="_blank">View run <span class="glyph-arrow" aria-hidden="true">↗</span></a>`
          : "",
      };
    }),
  };
}

function countCoveredMainRepos(
  vm: Model,
  scoped: readonly Model["snapshot"]["mainRedByRepo"][number][],
): number {
  const incomplete = new Set(
    vm.snapshot.bottlenecks.mainRedIncompleteRepos ?? vm.snapshot.bottlenecks.incompleteRepos ?? [],
  );
  const coveredFromStatus = vm.snapshot.status.repositories.filter(
    (r) => !incomplete.has(r.repository),
  ).length;
  const coveredFromScoped = scoped.filter((r) => !incomplete.has(r.repository)).length;
  return Math.max(1, coveredFromStatus, coveredFromScoped);
}

function renderMainBranchViz(vm: Model, q: Query): string {
  const scoped = vm.snapshot.mainRedByRepo.filter((r) => inScope(q, r.repository));
  const scopedRedMs = scoped.reduce((sum, r) => sum + r.durationMs, 0);
  const totalRedMs = q.repo ? scopedRedMs : (vm.snapshot.mainRedDurationMs ?? scopedRedMs);
  const hasData = q.repo
    ? scoped.length > 0
    : vm.snapshot.mainRedDurationMs !== null || scoped.length > 0;
  const coveredRepos = q.repo ? 1 : countCoveredMainRepos(vm, scoped);
  const coveredWindowMs = coveredRepos * SEVEN_DAYS_MS;
  const greenPct = hasData ? greenPercent(totalRedMs, coveredWindowMs) : null;
  const incidents = scoped.reduce((sum, r) => sum + r.intervals.length, 0);
  const ariaLabel = q.repo
    ? `7-day main-branch uptime for ${q.repo} (7 covered repo-days)`
    : `7-day fleet main-branch uptime across ${pluralize(coveredRepos, "covered repo")} (${coveredRepos * 7} repo-days)`;
  const strip = renderUptimeStripSvg({
    greenPct,
    redMinutes: Math.round(totalRedMs / 60_000),
    incidents,
    width: 280,
    height: 16,
    ariaLabel,
  });
  const scopeNote = !q.repo && coveredRepos > 1 ? ` across ${pluralize(coveredRepos, "repo")}` : "";
  const summary =
    greenPct === null
      ? "No 7-day failure telemetry"
      : `${greenPct.toFixed(2)}% green${scopeNote} · ${duration(totalRedMs)} failing · ${pluralize(incidents, "incident")}`;
  return `<div class="viz-strip"><div class="between"><strong>7-day main-branch health</strong><span class="muted">${esc(summary)}</span></div>${strip}</div>`;
}

function mainBranchState(currentlyRed: boolean | undefined): {
  readonly label: string;
  readonly tone: "neutral" | "danger" | "ok";
} {
  if (currentlyRed === undefined) return { label: "Unknown", tone: "neutral" };
  return currentlyRed ? { label: "Failing", tone: "danger" } : { label: "Passing", tone: "ok" };
}

export function mainBranch(vm: Model, q: Query): Listing {
  const data = vm.snapshot.mainRedByRepo;
  return {
    title: "Main branch stability",
    columns: [
      "Repository",
      "Current state",
      "7-day health",
      { label: "Time failing", align: "end" },
      { label: "Intervals", align: "end" },
    ],
    filter: "Current state",
    note: "Reported default branch failures over seven days.",
    empty: "No failure intervals were reported for this scope.",
    rows: data
      .filter((r) => inScope(q, r.repository))
      .map((r) => {
        const state = mainBranchState(r.currentlyRed);
        const greenPct = greenPercent(r.durationMs, SEVEN_DAYS_MS);
        const strip = renderUptimeStripSvg({
          greenPct,
          redMinutes: Math.round(r.durationMs / 60_000),
          incidents: r.intervals.length,
          width: 140,
          height: 14,
          ariaLabel: `${r.repository} 7-day uptime`,
        });
        return {
          id: r.repository,
          filter: state.label,
          cells: [
            rawCell(
              `<span class="repo-cell">${esc(shortName(vm, r.repository))}</span>`,
              r.repository,
            ),
            badge(state.label, state.tone),
            rawCell(strip, `${greenPct.toFixed(1)}%`),
            duration(r.durationMs),
            r.intervals.length,
          ],
          fields: {
            Repository: r.repository,
            "Current state": state.label,
            "Time failing": duration(r.durationMs),
            "Next expiration": r.nextRollOffAt
              ? rawCell(renderTimeTag(r.nextRollOffAt), r.nextRollOffAt)
              : "Not reported",
            ...Object.fromEntries(
              r.intervals.map((a, i) => [`Interval ${i + 1}`, `${a.startAt} to ${a.endAt}`]),
            ),
          },
        };
      }),
  };
}

const PULLS_QUICK_PRESETS: readonly FilterPresetDefinition[] = Object.freeze([
  Object.freeze({
    id: "blocked-prs",
    hub: "pulls",
    tab: "pulls",
    label: "Blocked PRs",
    patch: { filter: "Blocked" },
  }),
  Object.freeze({
    id: "ready-prs",
    hub: "pulls",
    tab: "pulls",
    label: "Ready to merge",
    patch: { filter: "Ready" },
  }),
  Object.freeze({
    id: "high-alerts",
    hub: "pulls",
    tab: "alerts",
    label: "High alerts",
    patch: { filter: "high" },
  }),
]);

export function renderPullsQuickFilters(q: Query, activeTab: string): string {
  const chips = PULLS_QUICK_PRESETS.filter((p) => p.tab === activeTab);
  if (chips.length === 0) return "";
  const links = chips
    .map(
      (c) =>
        `<a class="preset-chip" href="${target(q, c.hub, { tab: activeTab, ...c.patch })}">${esc(c.label)}</a>`,
    )
    .join("");
  return `<div class="chip-group" aria-label="Quick presets"><span class="muted">Quick filters:</span>${links}</div>`;
}

export function renderPullsTabViz(
  vm: Model,
  q: Query,
  activeTab: string,
  alertSeverities: readonly ("high" | "medium" | "low")[],
): string {
  if (activeTab === "slow") return renderSlowChecksViz(vm, q);
  if (activeTab === "main") return renderMainBranchViz(vm, q);
  if (activeTab === "alerts") {
    const high = alertSeverities.filter((s) => s === "high").length;
    const med = alertSeverities.filter((s) => s === "medium").length;
    const low = alertSeverities.length - high - med;
    return renderDistributionBarSvg({
      segments: [
        { label: "High", value: high, tone: "danger" },
        { label: "Medium", value: med, tone: "warn" },
        { label: "Low", value: low, tone: "info" },
      ],
      ariaLabel: "Alert severity distribution",
      showLegend: true,
      width: 260,
      height: 10,
    });
  }
  const repos = vm.snapshot.status.repositories.filter((r) => inScope(q, r.repository));
  const ready = repos.reduce((sum, r) => sum + r.readyCount, 0);
  const waiting = repos.reduce((sum, r) => sum + r.waitingCount, 0);
  const blocked = repos.reduce((sum, r) => sum + r.blockedCount, 0);
  return renderDistributionBarSvg({
    segments: [
      { label: "Ready", value: ready, tone: "ok" },
      { label: "Waiting", value: waiting, tone: "warn" },
      { label: "Blocked", value: blocked, tone: "danger" },
    ],
    ariaLabel: "Pull request status distribution",
    showLegend: true,
    width: 260,
    height: 10,
  });
}

/**
 * Pure listings for Slow CI Checks and Main Branch Stability (used by Hub 2 PRs & Checks).
 */

import type { DashboardViewModel as Model } from "./dashboard-model.ts";
import { inScope, shortName } from "./evidence.ts";
import { formatDurationMs as duration } from "./formatters.ts";
import type { Query } from "./query.ts";
import { badge, type Listing } from "./records.ts";
import { escapeHtml as esc, sanitizeExternalHref } from "./section-renderers.ts";

export function slowChecks(vm: Model, q: Query): Listing {
  const report = vm.snapshot.bottlenecks;
  const finding = report.bottlenecks.find((a) => a.category === "perf-budget");
  const top = finding?.topOffenders ?? [];
  const budget = report.kpiRollup.perfBudget;
  const queueWait = report.runnerQueueWait;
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
      { label: "Elapsed", align: "end" },
      "Repository",
      { label: "Over limit", align: "end" },
    ],
    filter: "Repository",
    note: q.repo
      ? `Only checks in the combined slowest checks list can be attributed.${queueSuffix}`
      : `${budget.budgetBreaches} breaches across ${budget.checksCount} checks. ${top.length} check records available. ${timingNote}${queueSuffix}`,
    empty:
      budget.budgetBreaches > 0
        ? "No matching check details were reported."
        : "No budget breaches reported.",
    rows: top
      .filter((o) => inScope(q, o.repository))
      .map((o, index) => {
        const limit = o.budgetMs ?? finding?.threshold ?? budget.budgetMs;
        const linkUrl = sanitizeExternalHref(o.url);
        const scopeLabel = o.recordKind === "job" ? "Job" : "Run";
        return {
          id: [o.repository, o.job, o.durationMs, index].join(":"),
          filter: o.repository,
          cells: [
            o.job,
            badge(duration(o.durationMs), "warn"),
            shortName(vm, o.repository),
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
            ? `<a href="${esc(linkUrl)}" rel="noopener noreferrer" target="_blank">View run <span aria-hidden="true">↗</span></a>`
            : "",
        };
      }),
  };
}

export function mainBranch(vm: Model, q: Query): Listing {
  const data = vm.snapshot.mainRedByRepo;
  return {
    title: "Main branch stability",
    columns: [
      "Repository",
      "Current state",
      { label: "Time failing", align: "end" },
      { label: "Intervals", align: "end" },
    ],
    filter: "Current state",
    note: "Reported default branch failures over seven days.",
    empty: "No failure intervals were reported for this scope.",
    rows: data
      .filter((r) => inScope(q, r.repository))
      .map((r) => {
        const status =
          r.currentlyRed === undefined ? "Unknown" : r.currentlyRed ? "Failing" : "Passing";
        return {
          id: r.repository,
          filter: status,
          cells: [
            shortName(vm, r.repository),
            badge(
              status,
              r.currentlyRed === undefined ? "neutral" : r.currentlyRed ? "danger" : "ok",
            ),
            duration(r.durationMs),
            r.intervals.length,
          ],
          fields: {
            Repository: r.repository,
            "Current state": status,
            "Time failing": duration(r.durationMs),
            "Next expiration": r.nextRollOffAt ?? "Not reported",
            ...Object.fromEntries(
              r.intervals.map((a, i) => [`Interval ${i + 1}`, `${a.startAt} to ${a.endAt}`]),
            ),
          },
        };
      }),
  };
}

import type { RepoConventionSummary, RepoFleetStatus } from "../../shared/types.ts";
import { configStatusLabel, pluralize, renderTimeTag } from "./copy-vocabulary.ts";
import type { DashboardViewModel as Model } from "./dashboard-model.ts";
import { inScope, repositorySpans, shortName } from "./evidence.ts";
import { formatDurationMs as duration } from "./formatters.ts";
import { renderCapacityMeterSvg, renderDistributionBarSvg } from "./micro-viz.ts";
import { type Query, target } from "./query.ts";
import { badge, type Listing, type Row, rawCell, renderListing } from "./records.ts";
import { escapeHtml as esc } from "./section-renderers.ts";
import { resolveLifecycleStageId } from "./stage-taxonomy.ts";
import { renderSubTabs } from "./ui-primitives.ts";

export function repoCell(vm: Model, repo: string) {
  return rawCell(`<span class="repo-cell">${esc(shortName(vm, repo))}</span>`, repo);
}

export function focusLink(q: Query, repo: string): string {
  return q.repo ? "" : `<a href="${target(q, "overview", { repo })}">Focus repository</a>`;
}

function configType(c: RepoConventionSummary): string {
  if (!c.hasAutomationConfig) return "Not configured";
  if (!c.configValid) return "Invalid";
  if (c.enabledStages.includes("work") || c.enabledStages.includes("work-implementation")) {
    return "Work configured";
  }
  if (
    c.enabledStages.length === 1 &&
    (c.enabledStages[0] === "checks" || c.enabledStages[0] === "repository-checks")
  ) {
    return "Checks only";
  }
  return "Other stages";
}

export function issueCount(r: RepoFleetStatus): string | number {
  if (r.stale) return `${r.openReadyIssues} (stale)`;
  if (r.gaps?.some((g) => g.source === "Issues")) {
    return r.openReadyIssues > 0 ? `≥${r.openReadyIssues}` : "Unknown";
  }
  return r.openReadyIssues;
}

function buildRepoFilters(r: RepoFleetStatus, over: boolean): string[] {
  const filters = [r.prCount > 0 ? "Open PRs" : "No PRs"];
  if (r.gaps?.length || r.stale) filters.push("Incomplete");
  if (over) filters.push("Over limit");
  if (r.blockedCount > 0) filters.push("Blocked");
  if (r.openReadyIssues > 0) filters.push("Ready issues");
  return filters;
}

function repoCoverageText(r: RepoFleetStatus): string {
  if (r.stale) return "Stale";
  if (!r.gaps?.length) return "No gaps reported";
  const counts = new Map<string, number>();
  for (const gap of r.gaps) {
    counts.set(gap.reason, (counts.get(gap.reason) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([reason, count]) => (count > 1 ? `${reason} (${count} PRs)` : reason))
    .join(" · ");
}

function repoRow(vm: Model, q: Query, r: RepoFleetStatus): Row {
  const repo = r.repository;
  const config = vm.repoConventions.find((c) => c.repository === repo);
  const wip = `${r.activeWipSlots}/${r.maxConcurrent}`;
  const over = r.activeWipSlots > r.maxConcurrent;
  const limitSuffix = r.defaultLimit ? " (default limit)" : "";
  const coverageSuffix = r.stale ? " (stale)" : r.gaps?.length ? " (partial)" : "";
  const wipGauge = renderCapacityMeterSvg({
    used: r.activeWipSlots,
    limit: r.maxConcurrent,
    warnRatio: 0.75,
    width: 90,
    height: 10,
    ariaLabel: `${repo} WIP capacity ${wip}`,
  });
  const prDist = renderDistributionBarSvg({
    segments: [
      { label: "Ready", value: r.readyCount, tone: "ok" },
      { label: "Waiting", value: r.waitingCount, tone: "warn" },
      { label: "Blocked", value: r.blockedCount, tone: "danger" },
    ],
    width: 90,
    height: 8,
    ariaLabel: `${repo} PR breakdown`,
  });
  const repoDisplay = `${shortName(vm, repo)}${coverageSuffix}`;

  return {
    id: repo,
    cells: [
      rawCell(`<span class="repo-cell">${esc(repoDisplay)}</span>`, repo),
      rawCell(
        `<span class="viz-inline"><span>${r.prCount}</span>${prDist}</span>`,
        String(r.prCount),
      ),
      r.readyCount,
      r.waitingCount,
      r.blockedCount > 0 ? badge(r.blockedCount, "danger") : 0,
      rawCell(`<span class="viz-inline">${wipGauge}<span>${esc(wip)}</span></span>`, wip),
      issueCount(r),
    ],
    filter: buildRepoFilters(r, over),
    group: config ? configType(config) : "Unknown",
    fields: {
      Repository: repo,
      "Open PRs": r.prCount,
      "Ready / waiting / blocked": `${r.readyCount} / ${r.waitingCount} / ${r.blockedCount}`,
      "PRs / limit": `${wip}${limitSuffix}`,
      Coverage: repoCoverageText(r),
      "Last complete read": r.lastSuccessAt
        ? rawCell(renderTimeTag(r.lastSuccessAt), r.lastSuccessAt)
        : "Not reported",
      "Claimed / available": `${r.activeWipSlots} active / ${Math.max(0, r.maxConcurrent - r.activeWipSlots)} available${limitSuffix}`,
      "Ready issues": issueCount(r),
      "Next PR": r.frontierPr ? `#${r.frontierPr}` : "Not reported",
      "Oldest PR": duration(r.oldestPrAgeMs ?? null),
      "CI regressions": r.ciRegressions.join(", ") || "None",
      "Post-merge failures":
        r.unattendedMergeDemotions?.map((x) => `#${x.number}`).join(", ") || "None",
      Observed: rawCell(renderTimeTag(r.observedAt), r.observedAt),
    },
    links:
      focusLink(q, repo) +
      `<a href="${target(q, "pulls", { repo })}">Pull requests</a><a href="${target(q, "repositories", { tab: "configuration", repo })}">Configuration</a><a href="${target(q, "pulls", { tab: "alerts", repo })}">Alerts</a>`,
  };
}

export function repositories(vm: Model, q: Query): Listing {
  const rows = vm.snapshot.status.repositories
    .filter((r) => inScope(q, r.repository))
    .sort(
      (a, b) =>
        b.blockedCount - a.blockedCount ||
        b.prCount - a.prCount ||
        a.repository.localeCompare(b.repository),
    );
  return {
    title: "Repositories",
    layout: "counts",
    columns: [
      "Repository",
      { label: "PRs", align: "end" },
      { label: "Ready", align: "end" },
      { label: "Wait", align: "end" },
      { label: "Blocked", align: "end" },
      { label: "PRs / limit", align: "end" },
      { label: "Issues", align: "end" },
    ],
    rows: rows.map((r) => repoRow(vm, q, r)),
    filter: "Activity",
    group: "Workflow",
  };
}

function latestWorkIso(vm: Model, repo: string): string | null {
  const dates = repositorySpans(vm, repo)
    .filter((s) => resolveLifecycleStageId(s.stage, s.lane) === "work")
    .map((s) => s.recordedAt);
  return dates.sort((a, b) => a.localeCompare(b)).at(-1) ?? null;
}

function renderStageCoveragePills(c: RepoConventionSummary): string {
  if (c.enabledStages.length === 0) return '<span class="muted">None</span>';
  const explicitSet = new Set(c.explicitEnabledStages ?? c.enabledStages);
  return c.enabledStages
    .map((stage) => {
      const cls = explicitSet.has(stage) ? "stage-pill" : "stage-pill defaulted";
      const suffix = explicitSet.has(stage) ? "" : " (default)";
      return `<span class="${cls}">${esc(stage)}${suffix}</span>`;
    })
    .join(" ");
}

function renderConfigCoverageViz(vm: Model, q: Query): string {
  const scoped = vm.repoConventions.filter((c) => inScope(q, c.repository));
  let explicitCount = 0;
  let defaultedCount = 0;
  for (const c of scoped) {
    const explicitSet = new Set(c.explicitEnabledStages ?? c.enabledStages);
    for (const st of c.enabledStages) {
      if (explicitSet.has(st)) explicitCount += 1;
      else defaultedCount += 1;
    }
  }
  const dist = renderDistributionBarSvg({
    segments: [
      {
        label: "Explicit stages",
        value: explicitCount,
        tone: "ok",
      },
      {
        label: "Defaulted stages",
        value: defaultedCount,
        tone: "info",
      },
    ],
    ariaLabel: "Explicit vs defaulted stage coverage",
    showLegend: true,
    width: 260,
    height: 10,
  });
  return `<div class="stack-sm"><div class="between"><strong>Stage configuration coverage</strong><span class="muted">${esc(pluralize(scoped.length, "repository", "repositories"))} inspected</span></div>${dist}</div>`;
}

function formatOuterLoopLabels(outerLoop: RepoConventionSummary["outerLoop"]): string {
  if (!outerLoop) return "None";
  const enabled: string[] = [];
  if (outerLoop.incremental) enabled.push("incremental");
  if (outerLoop.unblock) enabled.push("unblock");
  if (outerLoop.redMainRecovery) enabled.push("red-main-recovery");
  if (outerLoop.telemetrySchedule) enabled.push("telemetry-schedule");
  if (outerLoop.policyFile) enabled.push("policy-file");
  return enabled.join(" · ") || "None";
}

function configuration(vm: Model, q: Query): Listing {
  return {
    title: "Configuration",
    columns: ["Repository", "Config", "Workflow", "Stage coverage", "Runner"],
    filter: "Workflow",
    group: "Enabled stage",
    note: "Solid pills are explicitly configured stages; dashed pills indicate fallback defaults.",
    empty: "No configuration was reported for this scope.",
    rows: vm.repoConventions
      .filter((c) => inScope(q, c.repository))
      .map((c) => {
        const cfg = configStatusLabel(c.hasAutomationConfig, c.configValid);
        const lastWork = latestWorkIso(vm, c.repository);
        return {
          id: c.repository,
          filter: configType(c),
          group: [...c.enabledStages],
          cells: [
            repoCell(vm, c.repository),
            badge(cfg.label, cfg.tone),
            configType(c),
            rawCell(renderStageCoveragePills(c), c.enabledStages.join(" ")),
            rawCell(`<span class="runner-cell">${esc(c.runnerDefault)}</span>`, c.runnerDefault),
          ],
          fields: {
            Repository: c.repository,
            Configuration: c.configError || cfg.label,
            "Last work span": lastWork
              ? rawCell(renderTimeTag(lastWork), lastWork)
              : "No attributed work in this history",
            "Explicit stages": (c.explicitEnabledStages ?? c.enabledStages).join(" · ") || "None",
            "Disabled stages": c.disabledStages.join(" · ") || "None",
            CONWIP: `${c.conwipEnabled ? "On" : "Off"} · low ${c.conwipLowWater ?? "Not set"} · high ${c.conwipHighWater ?? "Not set"}`,
            Adapter: c.defaultAdapter,
            Reviewers: c.configuredReviewers.join(" · ") || "None",
            "Outer loop": formatOuterLoopLabels(c.outerLoop),
            Mode: c.executionMode,
            Runner: c.runnerDefault,
          },
          links:
            focusLink(q, c.repository) +
            `<a href="${target(q, "delivery", { tab: "activity", repo: c.repository })}">View activity</a>`,
        };
      }),
  };
}

export function renderReposHub(vm: Model, q: Query): string {
  const scopedCount = vm.snapshot.status.repositories.filter((r) =>
    inScope(q, r.repository),
  ).length;
  const tabBar = renderSubTabs("repositories", q.tab || "repositories", q, {
    repositories: scopedCount,
  });
  const isConfig = q.tab === "configuration";
  const listing = isConfig ? configuration(vm, q) : repositories(vm, q);
  const viz = isConfig ? renderConfigCoverageViz(vm, q) : "";
  return `<div class="between section-head"><div><h1>Repos &amp; Config</h1><p class="muted">Repository fleet status and explicit vs defaulted automation.json stage coverage</p></div>${tabBar}</div>${viz}${renderListing(q, listing)}`;
}

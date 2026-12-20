/**
 * Hub 3 (Repos & Config) pure SSR renderer: repository fleet status and
 * explicit vs defaulted `automation.json` stage coverage.
 */

import type { RepoConventionSummary, RepoFleetStatus } from "../../shared/types.ts";
import { configStatusLabel } from "./copy-vocabulary.ts";
import type { DashboardViewModel as Model } from "./dashboard-model.ts";
import { inScope, repositorySpans, shortName } from "./evidence.ts";
import { formatDurationMs as duration } from "./formatters.ts";
import { type Query, target } from "./query.ts";
import { badge, type Listing, type Row, rawCell, renderListing } from "./records.ts";
import { escapeHtml as esc } from "./section-renderers.ts";
import { resolveLifecycleStageId } from "./stage-taxonomy.ts";

function focusLink(q: Query, repo: string): string {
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
  return r.gaps?.map((g) => g.reason).join(" · ") || "No gaps reported";
}

function repoRow(vm: Model, q: Query, r: RepoFleetStatus): Row {
  const repo = r.repository;
  const config = vm.repoConventions.find((c) => c.repository === repo);
  const wip = `${r.activeWipSlots}/${r.maxConcurrent}`;
  const over = r.activeWipSlots > r.maxConcurrent;
  const limitSuffix = r.defaultLimit ? " (default limit)" : "";
  const coverageSuffix = r.stale ? " (stale)" : r.gaps?.length ? " (partial)" : "";

  return {
    id: repo,
    cells: [
      `${shortName(vm, repo)}${coverageSuffix}`,
      r.prCount,
      r.readyCount,
      r.waitingCount,
      r.blockedCount > 0 ? badge(r.blockedCount, "danger") : 0,
      over ? badge(wip, "warn") : wip,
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
      "Last complete read": r.lastSuccessAt ?? "Unknown",
      "Claimed / available": `${r.activeWipSlots} active / ${Math.max(0, r.maxConcurrent - r.activeWipSlots)} available${limitSuffix}`,
      "Ready issues": issueCount(r),
      "Next PR": r.frontierPr ? `#${r.frontierPr}` : "Not reported",
      "Oldest PR": duration(r.oldestPrAgeMs ?? null),
      "CI regressions": r.ciRegressions.join(", ") || "None",
      "Unattended merge disabled":
        r.unattendedMergeDemotions?.map((x) => `#${x.number}`).join(", ") || "None",
      Observed: r.observedAt,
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

function latestWork(vm: Model, repo: string): string {
  const dates = repositorySpans(vm, repo)
    .filter((s) => resolveLifecycleStageId(s.stage, s.lane) === "work")
    .map((s) => s.recordedAt);
  return dates.sort((a, b) => a.localeCompare(b)).at(-1) ?? "No attributed work in this history";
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
        return {
          id: c.repository,
          filter: configType(c),
          group: [...c.enabledStages],
          cells: [
            shortName(vm, c.repository),
            badge(cfg.label, cfg.tone),
            configType(c),
            rawCell(renderStageCoveragePills(c), c.enabledStages.join(" ")),
            c.runnerDefault,
          ],
          fields: {
            Repository: c.repository,
            Configuration: c.configError || cfg.label,
            "Last work span": latestWork(vm, c.repository),
            "Explicit stages": (c.explicitEnabledStages ?? c.enabledStages).join(" · ") || "None",
            "Disabled stages": c.disabledStages.join(" · ") || "None",
            CONWIP: `${c.conwipEnabled ? "On" : "Off"} · low ${c.conwipLowWater ?? "n/a"} · high ${c.conwipHighWater ?? "n/a"}`,
            Adapter: c.defaultAdapter,
            Reviewers: c.configuredReviewers.join(" · ") || "None",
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

export function renderReposHub(
  vm: Model,
  q: Query,
  tabs: readonly { readonly id: string; readonly label: string }[] = [
    { id: "repositories", label: "Repositories" },
    { id: "configuration", label: "Configuration" },
  ],
): string {
  const tabBar = `<div class="tabs" role="tablist" aria-label="Section tabs">${tabs
    .map(
      (t) =>
        `<a class="tab-btn" role="tab" href="${target(q, "repositories", { tab: t.id })}" aria-selected="${q.tab === t.id}">${esc(t.label)}</a>`,
    )
    .join("")}</div>`;
  const listing = q.tab === "configuration" ? configuration(vm, q) : repositories(vm, q);
  return `<div class="between"><div><h1>Repos &amp; Config</h1><p class="muted">Repository fleet status and explicit vs defaulted automation.json stage coverage</p></div>${tabBar}</div>${renderListing(q, listing)}`;
}

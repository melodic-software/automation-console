import type { RepoConventionSummary, RepoFleetStatus } from "../../shared/types.ts";
import { configStatusLabel, pluralize, renderTimeTag } from "./copy-vocabulary.ts";
import type { DashboardViewModel as Model } from "./dashboard-model.ts";
import { inScope, repositorySpans, shortName } from "./evidence.ts";
import { renderDistributionBarSvg } from "./micro-viz.ts";
import { type Query, target } from "./query.ts";
import { badge, type Listing, rawCell, renderListing } from "./records.ts";
import { escapeHtml as esc } from "./section-renderers.ts";
import { resolveLifecycleStageId } from "./stage-taxonomy.ts";

/** Render a compact repository cell for listings. */
export function repoCell(vm: Model, repo: string) {
  return rawCell(`<span class="repo-cell">${esc(shortName(vm, repo))}</span>`, repo);
}

/** Render a link that scopes the console to a single repository. */
export function focusLink(q: Query, repo: string): string {
  return q.repo ? "" : `<a href="${target(q, "needs-you", { repo })}">Focus repository</a>`;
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

/** Format a repository's ready issue count, guarding against stale or incomplete reads. */
export function issueCount(r: RepoFleetStatus): string | number {
  if (r.stale) return `${r.openReadyIssues} (stale)`;
  if (r.gaps?.some((g) => g.source === "Issues")) {
    return r.openReadyIssues > 0 ? `≥${r.openReadyIssues}` : "Unknown";
  }
  return r.openReadyIssues;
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
      { label: "Explicit stages", value: explicitCount, tone: "ok" },
      { label: "Defaulted stages", value: defaultedCount, tone: "info" },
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
    columns: ["Repository", "Config", "Workflow", "Stage coverage"],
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
          },
          links:
            focusLink(q, c.repository) +
            `<a href="${target(q, "health-waste", { tab: "activity", repo: c.repository })}">View activity</a>`,
        };
      }),
  };
}

/** Render repository configuration coverage content inside Health & Waste. */
export function renderConfigContent(vm: Model, q: Query): string {
  return `${renderConfigCoverageViz(vm, q)}${renderListing(q, configuration(vm, q))}`;
}

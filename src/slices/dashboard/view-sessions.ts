import { classifyRunStatus } from "../../shared/run-status.ts";
import type { SnapshotRunRecord } from "../../shared/types.ts";
import type { DashboardViewModel as Model } from "./dashboard-model.ts";
import { repositorySpans, sortedRepositoryNames } from "./evidence.ts";
import { renderIcon } from "./icons.ts";
import {
  type LiveOutcomeSegment,
  type LiveOutcomeSummary,
  renderLiveConsoleSection,
} from "./live-panel.ts";
import { type Query, target } from "./query.ts";
import type { RenderExtras } from "./registry-types.ts";
import { escapeHtml as esc } from "./section-renderers.ts";
import { renderBadge, renderSubTabs } from "./ui-primitives.ts";

function summarizeRecentRuns(runs: readonly SnapshotRunRecord[], repo: string): LiveOutcomeSummary {
  const counts = { ok: 0, active: 0, wait: 0, fail: 0, skip: 0, cancel: 0, other: 0 };
  let total = 0;
  for (const run of runs) {
    if (repo && run.repository !== repo) continue;
    counts[classifyRunStatus(run.status)] += 1;
    total += 1;
  }
  const segments: LiveOutcomeSegment[] = [
    { label: "Succeeded", value: counts.ok, tone: "ok" },
    { label: "Running", value: counts.active, tone: "info" },
    { label: "Waiting human", value: counts.wait, tone: "warn" },
    { label: "Failed", value: counts.fail, tone: "danger" },
  ];
  if (counts.skip > 0) segments.push({ label: "Skipped", value: counts.skip, tone: "neutral" });
  if (counts.cancel > 0)
    segments.push({ label: "Cancelled", value: counts.cancel, tone: "neutral" });
  return {
    scopeLabel: total > 0 ? `Recent ${total} discovered runs` : undefined,
    ariaLabel: repo ? `Recent run outcomes for ${repo}` : "Recent run outcome distribution",
    segments,
  };
}

function countRepoSpans(vm: Model, repo: string) {
  const counts = { ok: 0, fail: 0, skip: 0, cancel: 0, wait: 0, active: 0, other: 0 };
  for (const span of repositorySpans(vm, repo)) {
    counts[classifyRunStatus(span.status)] += 1;
  }
  return { passed: counts.ok, failed: counts.fail, skipped: counts.skip, cancelled: counts.cancel };
}

function countFleetSpans(vm: Model) {
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  let cancelled = 0;
  for (const st of vm.stages) {
    passed += st.successCount;
    failed += st.failureCount;
    skipped += st.skipCount;
    cancelled += st.cancelledCount;
  }
  return { passed, failed, skipped, cancelled };
}

function summarizeStageSpans(vm: Model, repo: string): LiveOutcomeSummary {
  const { passed, failed, skipped, cancelled } = repo
    ? countRepoSpans(vm, repo)
    : countFleetSpans(vm);
  const segments: LiveOutcomeSegment[] = [
    { label: "Passed", value: passed, tone: "ok" },
    { label: "Failed", value: failed, tone: "danger" },
  ];
  if (skipped > 0) segments.push({ label: "Skipped", value: skipped, tone: "neutral" });
  if (cancelled > 0) segments.push({ label: "Cancelled", value: cancelled, tone: "neutral" });
  return {
    ariaLabel: repo ? `Stage span outcomes for ${repo}` : "Stage span outcome distribution",
    segments,
  };
}

function formatGiB(bytes: number | null | undefined): string {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) return "n/a";
  return `${(bytes / 1024 ** 3).toFixed(1)} GiB`;
}

function renderCapacityCard(vm: Model): string {
  const cap = vm.snapshot.localCapacity;
  if (!cap) return "";
  const availRam = formatGiB(cap.memAvailableBytes);
  const totalRam = formatGiB(cap.memTotalBytes);
  const diskFree = formatGiB(cap.worktreesFreeBytes);
  const tmpFree = formatGiB(cap.tmpFreeBytes);
  const ratio = cap.cpuUtilizationRatio;
  const tone =
    ratio >= 0.9 || cap.memAvailableRatio < 0.1 ? "danger" : ratio >= 0.75 ? "warn" : "ok";
  return `<section class="card stack-sm" aria-label="Local host capacity">
    <div class="card-head">
      <h2>Local host capacity</h2>
      ${renderBadge(tone === "ok" ? "Headroom available" : tone === "warn" ? "Tight" : "Saturated", tone)}
    </div>
    <div class="badge-strip">
      <span class="meta-chip">RAM: ${esc(availRam)} / ${esc(totalRam)} free</span>
      <span class="meta-chip">Load 1m: ${cap.loadAvg1m.toFixed(2)} (${cap.cpuCount} CPUs)</span>
      <span class="meta-chip">Disk free: ${esc(diskFree)}</span>
      <span class="meta-chip">/tmp free: ${esc(tmpFree)}</span>
      <span class="meta-chip">Active local agents: ${cap.activeLocalAgents}</span>
    </div>
  </section>`;
}

function renderWorkspaceShell(vm: Model, q: Query, terminalEnabled: boolean): string {
  const statusPill = terminalEnabled
    ? renderBadge("Interactive terminal ready", "ok")
    : renderBadge("Opt-in disabled", "neutral");
  const description = terminalEnabled
    ? "Launch resumable interactive terminal sessions for Claude Code, Codex CLI, Antigravity CLI, or a login shell directly inside this console."
    : "Interactive terminal sessions are disabled by default. Set AUTOMATION_CONSOLE_TERMINAL_DOCK_ENABLED=true when starting the local console to enable embedded terminal workspaces.";

  return `<div id="sessions-workspace-root" class="sessions-workspace-root" data-terminal-enabled="${terminalEnabled ? "true" : "false"}" data-scope-repo="${esc(q.repo)}">
    <section class="card stack-md sessions-empty-card" aria-label="Terminal workspace">
      <div class="between">
        <div class="flex-row">
          ${renderIcon("sessions", { size: 20 })}
          <h2>Interactive terminal workspace</h2>
        </div>
        ${statusPill}
      </div>
      <p class="prose">${esc(description)}</p>
      <div class="flex-row">
        <a class="btn btn-secondary btn-sm" href="${target(q, "sessions", { tab: "live" })}">View live activity &amp; controls</a>
        <a class="btn btn-ghost btn-sm" href="${target(q, "needs-you")}">Back to Needs You</a>
      </div>
    </section>
    ${renderCapacityCard(vm)}
  </div>`;
}

/** Render the Sessions view containing the terminal workspace mount hook and live activity tab. */
export function renderSessionsView(vm: Model, q: Query, extras: RenderExtras = {}): string {
  const activeTab = q.tab === "live" ? "live" : "workspace";
  const tabBar = renderSubTabs("sessions", activeTab, q);
  if (activeTab === "live") {
    const recentRuns = vm.snapshot.recentRuns ?? [];
    const outcomes =
      recentRuns.length > 0
        ? summarizeRecentRuns(recentRuns, q.repo)
        : summarizeStageSpans(vm, q.repo);
    const liveBody = renderLiveConsoleSection(
      sortedRepositoryNames(vm),
      Boolean(extras.hilEnabled),
      outcomes,
      vm.snapshot.orgVariables,
    );
    return `<div class="between section-head"><div><h1>Sessions</h1><p class="muted">Live stage transitions, discovered runs, and guarded GitHub Actions &amp; label controls</p></div>${tabBar}</div>${liveBody}`;
  }

  return `<div class="between section-head"><div><h1>Sessions</h1><p class="muted">Resumable local CLI terminals and real-time operator activity</p></div>${tabBar}</div>${renderWorkspaceShell(vm, q, Boolean(extras.terminalDockEnabled))}`;
}

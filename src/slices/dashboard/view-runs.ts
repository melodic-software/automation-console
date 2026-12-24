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
import type { Query } from "./query.ts";
import type { RenderExtras } from "./registry-types.ts";
import { escapeHtml as esc } from "./section-renderers.ts";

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
  if (counts.cancel > 0) {
    segments.push({ label: "Cancelled", value: counts.cancel, tone: "neutral" });
  }
  return {
    scopeLabel: total > 0 ? `Recent ${total} discovered runs` : undefined,
    ariaLabel: repo ? `Recent run outcomes for ${repo}` : "Recent run outcome distribution",
    segments,
  };
}

function countSpanOutcomes(vm: Model, repo: string) {
  if (repo) {
    const counts = { ok: 0, fail: 0, skip: 0, cancel: 0, wait: 0, active: 0, other: 0 };
    for (const span of repositorySpans(vm, repo)) counts[classifyRunStatus(span.status)] += 1;
    return {
      passed: counts.ok,
      failed: counts.fail,
      skipped: counts.skip,
      cancelled: counts.cancel,
    };
  }
  const out = { passed: 0, failed: 0, skipped: 0, cancelled: 0 };
  for (const st of vm.stages) {
    out.passed += st.successCount;
    out.failed += st.failureCount;
    out.skipped += st.skipCount;
    out.cancelled += st.cancelledCount;
  }
  return out;
}

function summarizeStageSpans(vm: Model, repo: string): LiveOutcomeSummary {
  const { passed, failed, skipped, cancelled } = countSpanOutcomes(vm, repo);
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

export function renderRunsView(vm: Model, q: Query, extras: RenderExtras = {}): string {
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
  return `<div class="between section-head">
      <div>
        <h1>Runs</h1>
        <p class="muted">Async cloud workflow runs, live SSE transitions, artifact previews, and guarded dispatch controls</p>
      </div>
      <div class="flex-row">
        <button type="button" id="runs-new-task-btn" class="btn btn-primary btn-sm" data-open-ad-hoc-modal data-task-repo="${esc(q.repo)}">${renderIcon("sparkles", { size: 14 })} + Run task</button>
      </div>
    </div>
    <section id="tracked-runs-section" class="card stack-sm" aria-label="Tracked dispatched runs" hidden>
      <div class="between">
        <h2>Tracked dispatched runs</h2>
        <button type="button" id="clear-tracked-runs-btn" class="btn btn-ghost btn-sm">Clear finished</button>
      </div>
      <div id="tracked-runs-list" class="stack-sm"></div>
    </section>
    ${liveBody}`;
}

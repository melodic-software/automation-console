import assert from "node:assert/strict";
import { test } from "node:test";

import { computeFleetStatus } from "../status/index.ts";
import { buildDashboardViewModel, renderMonitor } from "./index.ts";
import { computeSystemHealth } from "./rail-shell.ts";

const SHA = "abcdef0123456789abcdef0123456789abcdef01";

function buildRichFourViewModel() {
  const observedAt = "2026-12-24T08:00:00Z";
  const status = computeFleetStatus(
    [
      {
        owner: "acme",
        repo: "alpha",
        observedAt,
        openReadyIssues: 2,
        activeWipSlots: 5,
        maxConcurrent: 3,
        prTimestamps: [
          { number: 101, createdAt: "2026-12-23T08:00:00Z", title: "feat: gate PR" },
          { number: 102, createdAt: "2026-12-23T09:00:00Z", title: "draft: wip spike" },
          { number: 103, createdAt: "2026-12-23T10:00:00Z", title: "fix: conflict PR" },
        ],
        prSignals: [
          {
            number: 101,
            labels: [{ name: "needs-human" }],
            humanGateLabels: ["needs-human"],
            reviewRequestedLogins: ["alice"],
            reviewRequestedTeams: [],
            hasDirectReviewRequest: true,
          },
        ],
        workStatusIssues: [
          {
            number: 55,
            title: "Approve rollout plan",
            labels: [{ name: "area: security" }],
            humanGateLabels: ["area: security"],
            workStatus: "needs-human",
            dossierBranch: "dossier/issue-55",
            handoffCheckpoint: {
              version: "v1",
              kind: "design-approval",
              requestedAction: "Sign off on schema",
            },
            updatedAt: observedAt,
          },
        ],
        unattendedMergeDemotions: [
          {
            number: 99,
            signal: "post-merge-ci-fail",
            sha: SHA,
            title: "chore: post-merge regression",
            createdAt: observedAt,
          },
        ],
        prs: [
          {
            number: 101,
            headSha: SHA,
            baseRef: "main",
            state: "OPEN",
            isDraft: false,
            mergeable: "MERGEABLE",
            reviewDecision: "REVIEW_REQUIRED",
            checks: [{ name: "CI", kind: "check", state: "SUCCESS" }],
            unresolvedThreads: [],
            hadPreviousPassingCi: true,
            ownerGatePending: true,
          },
          {
            number: 102,
            headSha: SHA,
            baseRef: "main",
            state: "OPEN",
            isDraft: true,
            mergeable: "MERGEABLE",
            reviewDecision: "REVIEW_REQUIRED",
            checks: [],
            unresolvedThreads: [],
            hadPreviousPassingCi: false,
            ownerGatePending: false,
          },
          {
            number: 103,
            headSha: SHA,
            baseRef: "main",
            state: "OPEN",
            isDraft: false,
            mergeable: "CONFLICTING",
            reviewDecision: "APPROVED",
            checks: [{ name: "CI", kind: "check", state: "SUCCESS" }],
            unresolvedThreads: [],
            hadPreviousPassingCi: true,
            ownerGatePending: false,
          },
        ],
      },
      {
        owner: "acme",
        repo: "beta",
        observedAt,
        openReadyIssues: 0,
        activeWipSlots: 0,
        maxConcurrent: 4,
        gaps: [{ source: "Issues", reason: "Issue fields unavailable" }],
        prs: [],
      },
    ],
    { observedAt },
  );

  return {
    observedAt,
    vm: buildDashboardViewModel(
      {
        status,
        mainRedByRepo: [
          {
            repository: "acme/alpha",
            durationMs: 600_000,
            currentlyRed: true,
            intervals: [
              { startAt: "2026-12-24T07:50:00Z", endAt: observedAt, durationMs: 600_000 },
            ],
          },
        ],
        worktrees: {
          schemaVersion: 1,
          observedAt,
          readOnly: true,
          totalWorktrees: 30,
          dirtyCount: 1,
          staleCount: 0,
          lockedCount: 0,
          uncheckedCount: 5,
          entries: [
            {
              repository: "acme/alpha",
              path: "/tmp/wt/alpha-fix",
              branch: "fix/dirty",
              headSha: SHA,
              dirty: true,
              stale: false,
              locked: false,
              detached: false,
              reasons: ["uncommitted changes"],
            },
          ],
        },
        localCapacity: {
          observedAt,
          cpuCount: 8,
          loadAvg1m: 1.5,
          cpuUtilizationRatio: 0.2,
          memTotalBytes: 32 * 1024 ** 3,
          memAvailableBytes: 20 * 1024 ** 3,
          memAvailableRatio: 0.625,
          worktreesPath: "/tmp/wt",
          worktreesFreeBytes: 120 * 1024 ** 3,
          tmpFreeBytes: 16 * 1024 ** 3,
          activeLocalAgents: 1,
          source: "linux-proc",
        },
        hostSystemd: {
          available: true,
          observedAt,
          units: [
            {
              unit: "automation-console.service",
              kind: "service",
              loadState: "loaded",
              activeState: "active",
              subState: "running",
              unitFileState: "enabled",
              healthy: true,
            },
          ],
        },
      },
      { generatedAt: observedAt },
    ),
  };
}

test("Needs You projects PR/issue signals, isolates drafts, exposes Signal coverage, and renders on-demand Inspector hooks", () => {
  const { vm, observedAt } = buildRichFourViewModel();

  const sysHealth = computeSystemHealth(vm, Date.parse(observedAt));
  assert.equal(sysHealth.tone, "ok", "repo incidents must never degrade system status dot");

  const needsHtml = renderMonitor(vm, new URLSearchParams("view=needs-you"), {
    hostId: "workstation-01",
  });
  assert.match(needsHtml, /Approve rollout plan/u);
  assert.match(needsHtml, /needs-human/u);
  assert.match(needsHtml, /Not counted as blockers/u);
  assert.match(needsHtml, /id="coverage-popover"/u);
  assert.match(needsHtml, /aria-sort="descending"/u);
  assert.match(needsHtml, /workstation-01/u);
  assert.match(needsHtml, /1\/1 units healthy/u);
  assert.match(needsHtml, /id="item-inspector-sheet"[^>]*hidden/u, "inspector never auto-opens");

  const openInspectorHtml = renderMonitor(
    vm,
    new URLSearchParams("view=needs-you&open=acme/alpha%23101"),
  );
  assert.match(openInspectorHtml, /id="inspector-actions-root"/u);
  assert.match(openInspectorHtml, /id="workflow-dispatch-root"/u);
  assert.match(openInspectorHtml, /id="label-picker-trigger"/u);
  assert.match(openInspectorHtml, /Launch Terminal Session/u);
  assert.doesNotMatch(openInspectorHtml, /Open in Browser Session/iu);

  const groupedHtml = renderMonitor(vm, new URLSearchParams("view=needs-you&layout=grouped"));
  assert.match(groupedHtml, /Decisions &amp; human gates/u);
});

test("Incidents blast-radius filter, Health & Waste matrix cells, Sessions mount, and degraded host system status", () => {
  const { vm, observedAt } = buildRichFourViewModel();

  const criticalIncidentsHtml = renderMonitor(
    vm,
    new URLSearchParams("view=incidents&filter=critical"),
  );
  assert.match(criticalIncidentsHtml, /default branch failing/u);
  assert.match(criticalIncidentsHtml, /post-merge regression/u);

  const allIncidentsHtml = renderMonitor(vm, new URLSearchParams("view=incidents"));
  assert.match(allIncidentsHtml, /WIP saturated/u);
  assert.match(allIncidentsHtml, /Merge conflict/u);
  assert.match(allIncidentsHtml, /Dirty worktree/u);
  assert.match(allIncidentsHtml, /5 unchecked local worktrees/u);
  assert.match(allIncidentsHtml, /Orphaned dossier/u);

  const healthHtml = renderMonitor(vm, new URLSearchParams("view=health-waste"));
  assert.match(healthHtml, /class="num wip-over"/u);
  assert.match(healthHtml, /class="num-muted">0</u);
  assert.match(healthHtml, /class="cell-blind-spot"/u);

  const sessionsHtml = renderMonitor(vm, new URLSearchParams("view=sessions"), {
    terminalDockEnabled: true,
  });
  assert.match(sessionsHtml, /id="sessions-workspace-root"[^>]*data-terminal-enabled="true"/u);

  const baseCap = vm.snapshot.localCapacity;
  assert.ok(baseCap, "expected localCapacity fixture");
  const lowTmpVm = buildDashboardViewModel(
    {
      ...vm.snapshot,
      localCapacity: {
        ...baseCap,
        tmpFreeBytes: 1 * 1024 ** 3,
      },
    },
    { generatedAt: observedAt },
  );
  const degraded = computeSystemHealth(lowTmpVm, Date.parse(observedAt));
  assert.equal(degraded.tone, "warn");
  assert.equal(degraded.isLowTmp, true);
});

import assert from "node:assert/strict";
import { test } from "node:test";

import type { PrSnapshotIR } from "../../shared/contracts/index.ts";
import { computeFleetStatus } from "../status/index.ts";
import { indexPrRunIds } from "./evidence.ts";
import { collectHarnessClusters } from "./incidents-local.ts";
import { buildIncidentsProjection } from "./incidents-model.ts";
import { buildDashboardViewModel, renderMonitor, renderMonitorFragment } from "./index.ts";
import { buildNeedsYouProjection } from "./needs-you-model.ts";
import { parseQuery } from "./query.ts";
import { computeSystemHealth } from "./rail-shell.ts";
import { makeBudgetReserveSnapshot } from "./test-budget-reserve-snapshot.ts";

const SHA = "abcdef0123456789abcdef0123456789abcdef01";

function openPr(number: number, overrides: Partial<PrSnapshotIR> = {}): PrSnapshotIR {
  return {
    number,
    headSha: SHA,
    baseRef: "main",
    state: "OPEN",
    isDraft: false,
    mergeable: "MERGEABLE",
    reviewDecision: "REVIEW_REQUIRED",
    checks: [],
    unresolvedThreads: [],
    hadPreviousPassingCi: false,
    ownerGatePending: false,
    ...overrides,
  };
}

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
            trustedAssignees: ["alice"],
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
          openPr(101, {
            checks: [{ name: "CI", kind: "check", state: "SUCCESS" }],
            hadPreviousPassingCi: true,
            ownerGatePending: true,
          }),
          openPr(102, { isDraft: true }),
          openPr(103, {
            mergeable: "CONFLICTING",
            reviewDecision: "APPROVED",
            checks: [{ name: "CI", kind: "check", state: "SUCCESS" }],
            hadPreviousPassingCi: true,
          }),
        ],
      },
      {
        owner: "acme",
        repo: "beta",
        observedAt,
        openReadyIssues: 0,
        activeWipSlots: 0,
        maxConcurrent: 4,
        gaps: [{ source: "Issues", reason: "Missing issue page" }],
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
  assert.match(criticalIncidentsHtml, /acme\/alpha\/issues\/99"/u);

  const allIncidentsHtml = renderMonitor(vm, new URLSearchParams("view=incidents"));
  assert.match(allIncidentsHtml, /WIP saturated/u);
  assert.match(allIncidentsHtml, /Merge conflict/u);
  assert.match(allIncidentsHtml, /Dirty worktree/u);
  assert.match(allIncidentsHtml, /5 unchecked local worktrees/u);
  assert.doesNotMatch(allIncidentsHtml, /Orphaned dossier/u);

  const healthHtml = renderMonitor(vm, new URLSearchParams("view=health-waste"));
  assert.match(healthHtml, /class="num wip-over"/u);
  assert.match(healthHtml, /class="num-muted">0</u);
  assert.match(healthHtml, /class="cell-blind-spot"/u);

  const sessionsHtml = renderMonitor(vm, new URLSearchParams("view=sessions"), {
    terminalDockEnabled: true,
  });
  assert.match(sessionsHtml, /id="sessions-workspace-root"[^>]*data-terminal-enabled="true"/u);
  assert.doesNotMatch(sessionsHtml, /<nav class="tabs"/u);
  assert.match(sessionsHtml, /class="skeleton-stack"/u);
  const rootEnd = sessionsHtml.indexOf(
    "</div>",
    sessionsHtml.indexOf('id="sessions-workspace-root"'),
  );
  const capStart = sessionsHtml.indexOf('aria-label="Local host capacity"');
  assert.ok(
    rootEnd > 0 && capStart > rootEnd,
    "Local host capacity must render outside #sessions-workspace-root",
  );

  const sessionsDisabledHtml = renderMonitor(vm, new URLSearchParams("view=sessions"), {
    terminalDockEnabled: false,
  });
  assert.match(sessionsDisabledHtml, /Opt-in disabled/u);
  assert.match(sessionsDisabledHtml, /aria-label="Local host capacity"/u);
  assert.match(
    sessionsDisabledHtml,
    /<a class="btn btn-secondary btn-sm" href="[^"]*" data-no-spa>Refresh now<\/a>/u,
  );

  const baseCap = vm.snapshot.localCapacity;
  assert.ok(baseCap, "expected localCapacity fixture");
  const lowTmpVm = buildDashboardViewModel(
    { ...vm.snapshot, localCapacity: { ...baseCap, tmpFreeBytes: 1 * 1024 ** 3 } },
    { generatedAt: observedAt },
  );
  const degraded = computeSystemHealth(lowTmpVm, Date.parse(observedAt));
  assert.equal(degraded.tone, "warn");
  assert.equal(degraded.isLowTmp, true);
});

test("Harness cluster IDs resolve identically in fleet and repository scope", () => {
  const { vm } = buildRichFourViewModel();
  const entry = (repository: string) => ({
    repository,
    stage: "fix",
    count: 1,
    problems: [`blocked command in ${repository}`],
  });
  const harnessVm = {
    ...vm,
    snapshot: {
      ...vm.snapshot,
      bottlenecks: {
        ...vm.snapshot.bottlenecks,
        harnessProblems: {
          totalProblems: 2,
          affectedRuns: 2,
          affectedRepos: ["acme/alpha", "acme/beta"],
          entries: [entry("acme/alpha"), entry("acme/beta")],
        },
      },
    },
  };

  const fleet = collectHarnessClusters(harnessVm, { repo: "" });
  const scoped = collectHarnessClusters(harnessVm, { repo: "acme/beta" });
  assert.deepEqual(
    scoped.map((i) => i.id),
    fleet.filter((i) => i.repository === "acme/beta").map((i) => i.id),
  );
  assert.equal(new Set(fleet.map((i) => i.id)).size, 2);
});

test("collectHarnessClusters iterates all entry.problems[0..n] and flags count-without-text contract violations", () => {
  const { vm } = buildRichFourViewModel();
  const multiVm = {
    ...vm,
    snapshot: {
      ...vm.snapshot,
      bottlenecks: {
        ...vm.snapshot.bottlenecks,
        harnessProblems: {
          totalProblems: 4,
          affectedRuns: 2,
          affectedRepos: ["acme/alpha"],
          entries: [
            {
              repository: "acme/alpha",
              stage: "work-implementation",
              runId: "9001",
              recordedAt: "2026-12-24T08:00:00Z",
              count: 2,
              problems: [
                "npx markdownlint-cli2 failed: 403 sandbox policy",
                "existing_fix_evidence commit missing from checkout",
              ],
            },
            {
              repository: "acme/alpha",
              stage: "work-triage",
              runId: "9002",
              recordedAt: "2026-12-24T08:05:00Z",
              count: 2,
              problems: [],
            },
          ],
        },
      },
    },
  };

  const clusters = collectHarnessClusters(multiVm, { repo: "" });
  assert.equal(clusters.length, 3);
  const titles = clusters.map((c) => c.title);
  assert.ok(titles.some((t) => t.includes("markdownlint-cli2")));
  assert.ok(titles.some((t) => t.includes("existing_fix_evidence")));
  const violation = clusters.find((c) => c.badgeLabel === "Contract violation");
  assert.ok(violation, "expected contract violation cluster for count-without-text telemetry");
  assert.equal(violation.badgeTone, "danger");
  assert.match(violation.summary, /2 problems counted without text/u);
});

test("Drafts stay excluded from Needs You when another blocker wins the verdict", () => {
  const observedAt = "2026-12-24T08:00:00Z";
  const status = computeFleetStatus(
    [
      {
        owner: "acme",
        repo: "alpha",
        observedAt,
        prs: [
          openPr(7, {
            isDraft: true,
            reviewDecision: null,
            unresolvedThreads: [{ id: "t1", resolved: false, outdated: false }],
          }),
        ],
      },
    ],
    { observedAt },
  );
  const { vm } = buildRichFourViewModel();
  const draftVm = buildDashboardViewModel({ ...vm.snapshot, status }, { generatedAt: observedAt });

  const projection = buildNeedsYouProjection(draftVm, { repo: "" });
  assert.deepEqual(
    projection.drafts.map((i) => i.number),
    [7],
  );
  assert.equal(projection.counts["review-response"], 0);
});

function needsYouIssues(workStatusIssues: readonly Record<string, unknown>[]) {
  const vm = buildDashboardViewModel(makeBudgetReserveSnapshot({ workStatusIssues }) as never);
  const items = buildNeedsYouProjection(vm, { repo: "" }).actionable;
  return {
    html: renderMonitor(vm, new URLSearchParams("view=needs-you")),
    issues: items.filter((i) => i.entityKind === "issue").map((i) => [i.number, i.reason]),
  };
}

test("Needs You lists an assigned issue by name and keeps a hold label as the reason", () => {
  const { html, issues } = needsYouIssues([
    { number: 60, title: "Name the release", trustedAssignees: ["alice", "bob"] },
    { number: 61, labels: [{ name: "needs-human" }], trustedAssignees: ["alice"] },
    { number: 62, title: "Nobody waits", trustedAssignees: [] },
  ]);

  assert.deepEqual(issues, [
    [60, "Assigned to alice, bob"],
    [61, "Issue label: needs-human"],
  ]);
  assert.match(html, /Name the release/u);
  assert.match(html, /Assigned to alice, bob/u);
});

test("Needs You renders a stored snapshot that holds Work status and no assignees", () => {
  const { html, issues } = needsYouIssues([
    { number: 70, title: "Old triage", workStatus: "triaging", rawWorkStatus: "Needs Triage" },
    { number: 71, title: "Old hold", workStatus: null, labels: [{ name: "needs-human" }] },
  ]);

  assert.deepEqual(issues, [[71, "Issue label: needs-human"]]);
  assert.match(html, /Old hold/u);
  assert.doesNotMatch(html, /Old triage/u);
});

test("Passing main count excludes unchecked default branches", () => {
  const { vm } = buildRichFourViewModel();
  const uncheckedVm = {
    ...vm,
    snapshot: {
      ...vm.snapshot,
      mainRedByRepo: [],
      bottlenecks: { ...vm.snapshot.bottlenecks, mainRedIncompleteRepos: ["acme/beta"] },
    },
  };

  const html = renderMonitor(uncheckedVm, new URLSearchParams("view=health-waste"));
  assert.match(html, /metric-value warn">1 \/ 2</u);
  assert.match(html, /1 unchecked/u);
  assert.doesNotMatch(html, /All default branches green/u);
});

test("Security and functional regressions: sort prototype keys, data-menu-href escaping, blind spots, and stale freshness", () => {
  const { vm, observedAt } = buildRichFourViewModel();

  assert.equal(parseQuery(new URLSearchParams("view=health-waste&sort=__proto__")).sort, "");
  assert.equal(parseQuery(new URLSearchParams("view=health-waste&sort=constructor")).sort, "");
  const protoHtml = renderMonitor(vm, new URLSearchParams("view=health-waste&sort=__proto__"));
  const ctorHtml = renderMonitor(vm, new URLSearchParams("view=health-waste&sort=constructor"));
  assert.match(protoHtml, /System/u);
  assert.match(ctorHtml, /System/u);

  const incidentsHtml = renderMonitor(vm, new URLSearchParams("view=incidents"));
  assert.match(incidentsHtml, /data-menu-href="\/\?view=system&amp;open=/u);
  assert.doesNotMatch(incidentsHtml, /data-menu-href="[^"]*&amp;amp;/u);

  const blindSpotVm = buildDashboardViewModel(
    {
      ...vm.snapshot,
      mainRedByRepo: [],
      bottlenecks: { ...vm.snapshot.bottlenecks, mainRedIncompleteRepos: ["acme/beta"] },
    },
    { generatedAt: observedAt },
  );
  const blindHtml = renderMonitor(blindSpotVm, new URLSearchParams("view=health-waste"));
  assert.match(blindHtml, /Passing main<\/span>\s*<strong class="metric-value warn">1 \/ 2/u);
  assert.match(blindHtml, /1 unchecked \(incomplete coverage\)/u);
  assert.doesNotMatch(blindHtml, /All default branches green/u);

  const staleCompletedAt = "2026-12-24T07:30:00Z";
  const staleVm = buildDashboardViewModel(
    {
      ...vm.snapshot,
      collector: { discoveryMode: "org", cycleCount: 3, completedAt: staleCompletedAt, errors: [] },
    },
    { generatedAt: observedAt },
  );
  const stalePageHtml = renderMonitor(staleVm, new URLSearchParams("view=needs-you"));
  assert.match(stalePageHtml, /id="system-status-trigger"[^>]*aria-label="Collector: Notice"/u);
  assert.match(stalePageHtml, /nav-dot warn/u);

  const freshPageHtml = renderMonitor(staleVm, new URLSearchParams("view=needs-you"), {
    nowMs: Date.parse("2026-12-24T07:35:00Z"),
  });
  assert.match(freshPageHtml, /id="system-status-trigger"[^>]*aria-label="Collector: OK"/u);
});

test("Draft PRs with threads or failing CI stay isolated, scoped harness IDs resolve in inspector, and non-repo incidents omit repo actions", () => {
  const observedAt = "2026-12-24T08:00:00Z";
  const status = computeFleetStatus(
    [
      {
        owner: "acme",
        repo: "alpha",
        observedAt,
        activeWipSlots: 0,
        maxConcurrent: 3,
        prTimestamps: [
          { number: 201, createdAt: observedAt, title: "draft: has threads" },
          { number: 202, createdAt: observedAt, title: "draft: failing CI" },
        ],
        prSignals: [
          {
            number: 201,
            labels: [{ name: "needs-human" }],
            humanGateLabels: ["needs-human"],
            reviewRequestedLogins: ["alice"],
            reviewRequestedTeams: [],
            hasDirectReviewRequest: true,
          },
        ],
        prs: [
          openPr(201, {
            isDraft: true,
            checks: [{ name: "CI", kind: "check", state: "SUCCESS" }],
            unresolvedThreads: [{ id: "t1", resolved: false, outdated: false, path: "a.ts" }],
          }),
          openPr(202, {
            isDraft: true,
            reviewDecision: null,
            checks: [{ name: "build", kind: "check", state: "FAILURE" }],
          }),
        ],
      },
      { owner: "acme", repo: "beta", observedAt, activeWipSlots: 0, maxConcurrent: 3, prs: [] },
    ],
    { observedAt },
  );

  const baseVm = buildDashboardViewModel(
    {
      status,
      worktrees: {
        schemaVersion: 1,
        observedAt,
        readOnly: true,
        totalWorktrees: 4,
        dirtyCount: 0,
        staleCount: 0,
        lockedCount: 0,
        uncheckedCount: 3,
        entries: [
          {
            repository: "acme/alpha",
            path: "/tmp/wt/unchecked-1",
            branch: "feat/x",
            headSha: SHA,
            dirty: false,
            stale: false,
            locked: false,
            detached: false,
            statusChecked: false,
            reasons: ["status unchecked"],
          },
        ],
      },
    },
    { generatedAt: observedAt },
  );

  const vm = buildDashboardViewModel(
    {
      ...baseVm.snapshot,
      bottlenecks: {
        ...baseVm.snapshot.bottlenecks,
        harnessProblems: {
          totalProblems: 2,
          affectedRuns: 2,
          affectedRepos: ["acme/alpha", "acme/beta"],
          entries: [
            {
              repository: "acme/alpha",
              stage: "code-review",
              count: 1,
              problems: ["tool timeout in alpha"],
              recordedAt: observedAt,
            },
            {
              repository: "acme/beta",
              stage: "code-review",
              count: 1,
              problems: ["tool timeout in beta"],
              recordedAt: observedAt,
            },
          ],
        },
      },
    },
    { generatedAt: observedAt },
  );

  const nyProj = buildNeedsYouProjection(vm, { repo: "" });
  assert.equal(nyProj.actionable.length, 0, "draft PRs with threads or failing CI must not leak");
  assert.equal(nyProj.drafts.length, 2);

  const alphaIncidents = buildIncidentsProjection(vm, { repo: "acme/alpha" });
  assert.equal(
    alphaIncidents.active.filter((i) => i.kind === "ci" || i.kind === "conflicts").length,
    0,
    "draft PRs 201 and 202 must not appear as active PR-blocker incidents",
  );

  const blockedOnlyStatus = computeFleetStatus(
    [
      {
        owner: "acme",
        repo: "gamma",
        observedAt,
        activeWipSlots: 1,
        maxConcurrent: 3,
        prs: [
          openPr(301, {
            mergeable: "CONFLICTING",
            reviewDecision: "APPROVED",
            checks: [{ name: "CI", kind: "check", state: "SUCCESS" }],
            hadPreviousPassingCi: true,
          }),
        ],
      },
    ],
    { observedAt },
  );
  const blockedOnlyVm = buildDashboardViewModel(
    { status: blockedOnlyStatus },
    { generatedAt: observedAt },
  );
  const blockedMatrixHtml = renderMonitor(blockedOnlyVm, new URLSearchParams("view=health-waste"));
  assert.match(blockedMatrixHtml, /1 blocked PR/u);

  const listingTabOpenHtml = renderMonitor(
    blockedOnlyVm,
    new URLSearchParams("view=incidents&tab=pulls&open=acme/gamma%23301"),
  );
  assert.match(
    listingTabOpenHtml,
    /id="item-inspector-sheet"[^>]*hidden/u,
    "listing tabs must not double-open inline details and Inspector Sheet",
  );

  assert.equal(parseQuery(new URLSearchParams("size=12")).size, "15");
  assert.equal(parseQuery(new URLSearchParams("size=24")).size, "25");
  assert.equal(parseQuery(new URLSearchParams("size=100")).size, "50");

  const betaIncidents = buildIncidentsProjection(vm, { repo: "acme/beta" });
  const betaHarness = betaIncidents.active.find((i) => i.kind === "harness");
  assert.ok(betaHarness, "expected scoped harness cluster for acme/beta");
  const scopedInspectorHtml = renderMonitor(
    vm,
    new URLSearchParams(`view=incidents&repo=acme/beta&open=${encodeURIComponent(betaHarness.id)}`),
  );
  assert.match(scopedInspectorHtml, /tool timeout in beta/u);
  assert.doesNotMatch(scopedInspectorHtml, /id="item-inspector-sheet"[^>]*hidden/u);

  const allIncidents = buildIncidentsProjection(vm, { repo: "" });
  const capRow = allIncidents.active.find((i) => i.id === "worktree:unchecked-cap");
  assert.ok(capRow, "expected summary row for remaining unchecked worktrees");
  assert.equal(capRow.title, "2 unchecked local worktrees");

  const localInspectorHtml = renderMonitor(
    vm,
    new URLSearchParams("view=incidents&open=worktree:unchecked-cap"),
  );
  assert.match(localInspectorHtml, /id="item-inspector-sheet"[^>]*data-item-repo=""/u);
  assert.doesNotMatch(localInspectorHtml, /repo=local/u);
  assert.doesNotMatch(localInspectorHtml, /id="workflow-dispatch-root"/u);
  assert.doesNotMatch(localInspectorHtml, /id="label-picker-trigger"/u);

  const fragAll = renderMonitorFragment(vm, new URLSearchParams("view=incidents"));
  assert.match(fragAll.html, /data-nav-needs-you="0"/u);
  assert.match(fragAll.html, /data-nav-incidents="\d+"/u);
  assert.match(fragAll.html, /data-nav-health-red="false"/u);

  const fragBeta = renderMonitorFragment(vm, new URLSearchParams("view=incidents&repo=acme/beta"));
  assert.match(fragBeta.html, /data-nav-incidents="1"/u);
  assert.match(fragBeta.html, /id="system-status-popover"/u);
});

test("indexPrRunIds picks newest span by recordedAt and Health & Waste separates skip/repeat rates", () => {
  const { vm, observedAt } = buildRichFourViewModel();
  const multiRunVm = buildDashboardViewModel(
    {
      ...vm.snapshot,
      traces: {
        schemaVersion: 1,
        observedAt,
        traces: [
          {
            traceId: "trace-1",
            entityKind: "pr",
            entityId: "101",
            spanCount: 2,
            spans: [
              {
                spanId: "s-old",
                parentSpanId: null,
                lane: "checks",
                durationMs: 1000,
                name: "ci-old",
                stage: "checks",
                status: "failure",
                repository: "acme/alpha",
                entityKind: "pr",
                entityId: "101",
                runId: "run-old",
                recordedAt: "2026-12-24T06:05:00Z",
              },
              {
                spanId: "s-new",
                parentSpanId: null,
                lane: "checks",
                durationMs: 1000,
                name: "ci-new",
                stage: "checks",
                status: "success",
                repository: "acme/alpha",
                entityKind: "pr",
                entityId: "101",
                runId: "run-new",
                recordedAt: "2026-12-24T07:25:00Z",
              },
            ],
          },
        ],
      },
      bottlenecks: {
        ...vm.snapshot.bottlenecks,
        bottlenecks: [
          {
            id: "b-low",
            repository: "acme/alpha",
            category: "pr-blocker",
            severity: "low",
            metricValue: 1,
            summary: "Low priority note",
          },
          {
            id: "b-high",
            repository: "acme/alpha",
            category: "pr-blocker",
            severity: "high",
            metricValue: 5,
            summary: "High severity bottleneck",
          },
        ],
      },
    },
    { generatedAt: observedAt },
  );

  const runMap = indexPrRunIds(multiRunVm);
  assert.equal(runMap.get("acme/alpha#101"), "run-new");

  const healthHtml = renderMonitor(multiRunVm, new URLSearchParams("view=health-waste"));
  assert.match(healthHtml, /0\.0% skip \/ 0\.0% repeat/u);
  const highIdx = healthHtml.indexOf("High severity bottleneck");
  const lowIdx = healthHtml.indexOf("Low priority note");
  assert.ok(highIdx > 0 && lowIdx > highIdx, "high severity findings must sort before low");
});

test("Held narrows Needs You to labeled PRs within scope without inflating Decisions", () => {
  const { vm } = buildRichFourViewModel();
  const projection = buildNeedsYouProjection(vm, { repo: "" });
  assert.equal(projection.counts.held, 1);
  assert.equal(projection.counts.decision, 2);
  assert.equal(buildNeedsYouProjection(vm, { repo: "acme/beta" }).counts.held, 0);
  const html = renderMonitor(vm, new URLSearchParams("view=needs-you&filter=held"));
  assert.match(html, /filter=held[^>]*>Held/u);
  assert.match(html, /data-row-id="acme\/alpha#101"/u);
  assert.doesNotMatch(html, /data-row-id="acme\/alpha#(?:issue-55|102|103)"/u);
});

test("System diagnostics count only observed classifier and spec checks across PR verdicts", () => {
  const { vm, observedAt } = buildRichFourViewModel();
  const query = new URLSearchParams("view=system&tab=collection");
  assert.doesNotMatch(renderMonitor(vm, query), /semanticClassifier|spec-verify/u);
  const status = computeFleetStatus(
    [
      {
        owner: "acme",
        repo: "web",
        observedAt,
        prs: [
          openPr(1, {
            checks: [
              { name: "review / semanticClassifier", kind: "check", state: "SUCCESS" },
              { name: "spec-verify", kind: "check", state: "FAILURE" },
              { name: "spec-verify-extra", kind: "check", state: "SUCCESS" },
              {
                name: "Review Pull Request / Assess Merge Risk / Run Agent",
                kind: "check",
                state: "SUCCESS",
              },
              { name: "Review Pull Request / Verify Spec", kind: "check", state: "SKIPPED" },
            ],
          }),
          openPr(2, {
            checks: [
              {
                name: "Review Pull Request / Verify Spec / Run Agent",
                kind: "check",
                state: "PENDING",
              },
            ],
          }),
        ],
      },
    ],
    { observedAt },
  );
  const live = buildDashboardViewModel({ ...vm.snapshot, status }, { generatedAt: observedAt });
  const html = renderMonitor(live, query);
  assert.match(html, /semanticClassifier[\s\S]{0,300}2 checks</u);
  assert.match(html, /spec-verify[\s\S]{0,300}2 checks</u);
});

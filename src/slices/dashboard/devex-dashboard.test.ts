import assert from "node:assert/strict";
import { test } from "node:test";

import { analyzeBottlenecks } from "../bottlenecks/index.ts";
import { computeFleetStatus } from "../status/index.ts";
import { queryTraces } from "../trace/index.ts";
import {
  buildDashboardViewModel,
  renderAutomationDashboardHtml,
  renderMonitor,
  resolveHubRoute,
} from "./index.ts";

test("analyzeBottlenecks emits eval-baseline, review-rounds, and fix-forward findings and dashboard renders DevEx & Outer Loop cleanly", () => {
  const observedAt = "2026-12-20T12:00:00Z";
  const events: Record<string, unknown>[] = [
    {
      kind: "pr-merge",
      repository: "acme/alpha",
      prNumber: 1,
      title: "fix: first hotfix",
      autonomous: true,
      reviewRounds: 9,
      pushToApprovalMs: 900_000,
      approvalToMergeMs: 600_000,
      mergeToReleaseMs: null,
      releasePending: true,
      recordedAt: "2026-12-20T09:00:00Z",
    },
    {
      kind: "pr-merge",
      repository: "acme/alpha",
      prNumber: 2,
      title: "fix: second hotfix",
      autonomous: true,
      reviewRounds: 12,
      pushToApprovalMs: 1_200_000,
      approvalToMergeMs: 720_000,
      mergeToReleaseMs: null,
      releasePending: true,
      recordedAt: "2026-12-20T10:00:00Z",
    },
    {
      kind: "pr-merge",
      repository: "acme/alpha",
      prNumber: 3,
      title: "fix: third hotfix",
      autonomous: true,
      reviewRounds: 8,
      pushToApprovalMs: 600_000,
      approvalToMergeMs: 300_000,
      mergeToReleaseMs: null,
      releasePending: true,
      recordedAt: "2026-12-20T11:00:00Z",
    },
    {
      kind: "eval-baseline",
      repository: "acme/alpha",
      suite: "pr-review",
      recall: 0.68,
      precision: 0.72,
      baselinePass: false,
      casesEvaluated: 40,
      lastRunAt: "2026-12-20T11:30:00Z",
      recordedAt: "2026-12-20T11:30:00Z",
    },
  ];

  const bottlenecks = analyzeBottlenecks({ events, observedAt });
  const ids = new Set(bottlenecks.bottlenecks.map((b) => b.id));
  assert.equal(ids.has("kpi-eval-baseline"), true);
  assert.equal(ids.has("kpi-review-rounds"), true);
  assert.equal(ids.has("kpi-fix-forward-rate"), true);

  const vm = buildDashboardViewModel(
    {
      status: computeFleetStatus(
        [{ owner: "acme", repo: "alpha", observedAt, openReadyIssues: 0, prs: [] }],
        { observedAt },
      ),
      bottlenecks,
      traces: queryTraces([], { observedAt }),
      repoConventions: [
        {
          repository: "acme/alpha",
          hasAutomationConfig: true,
          configValid: true,
          configError: null,
          enabledStages: ["checks", "code-review", "pull-request-unblocking"],
          disabledStages: [],
          hasPolicyFile: true,
          conwipEnabled: true,
          conwipLowWater: 1,
          conwipHighWater: 3,
          defaultAdapter: "claude-code",
          configuredReviewers: ["claude"],
          executionMode: "parallel",
          runnerDefault: "ubuntu-24.04",
        },
      ],
    },
    { generatedAt: observedAt },
  );

  assert.equal(vm.outerLoopAdoption.totalRepos, 1);
  assert.equal(vm.outerLoopAdoption.incrementalCount, 1);
  assert.equal(vm.outerLoopAdoption.unblockCount, 1);
  assert.equal(vm.outerLoopAdoption.policyFileCount, 1);
  assert.equal(resolveHubRoute("devex").hub, "delivery");
  assert.equal(resolveHubRoute("devex").tab, "devex");

  const devexHtml = renderMonitor(vm, new URLSearchParams("view=delivery&tab=devex"));
  assert.match(devexHtml, /data-section="devex-outer-loop"/u);
  assert.match(devexHtml, /3-Phase DevEx Latency/u);
  assert.match(devexHtml, /Pending \(3\)/u);
  assert.match(devexHtml, /Review Rounds \(FIG B\)/u);
  assert.match(devexHtml, /Reverts &amp; Fix-Forwards \(FIG E\)/u);
  assert.match(devexHtml, /Outer Loop &amp; Eval Baselines \(FIG D\)/u);
  assert.doesNotMatch(devexHtml, /\bNaN\b|\bundefined\b|\u2014/u);

  const diagHtml = renderMonitor(vm, new URLSearchParams("view=diagnostics&tab=collection"));
  assert.match(diagHtml, /data-section="outer-loop-diagnostics"/u);
  assert.doesNotMatch(diagHtml, /\bNaN\b|\bundefined\b|\u2014/u);

  const reportHtml = renderAutomationDashboardHtml(vm.snapshot, { generatedAt: observedAt });
  assert.match(reportHtml, /data-section="devex-outer-loop"/u);
  assert.match(reportHtml, /href="#devex-outer-loop-heading"/u);
  assert.doesNotMatch(reportHtml, /\bNaN\b|\bundefined\b|\u2014/u);
});

test("dashboard boundary sanitization strips NaN/out-of-range DevEx fields and escapes XSS payloads", () => {
  const xss = '<script>alert("xss")</script>';
  const observedAt = "2026-12-20T12:00:00Z";
  const dirtyRollup = {
    schemaVersion: 1 as const,
    generatedAt: observedAt,
    e2eLeadTime: { count: 0, p50Ms: null, p90Ms: null, minMs: null, maxMs: null },
    workflowSkipRepeat: { totalRuns: 0, skippedRuns: 0, skipRate: 0, repeatRuns: 0, repeatRate: 0 },
    prCiHoldChurn: { totalPrs: 0, ciHoldEvents: 0, rechecksAfterHold: 0, churnRate: 0 },
    mergeQueue: {
      enqueuedCount: 0,
      evictedCount: 0,
      evictionRate: 0,
      residencyP50Ms: null,
      residencyP90Ms: null,
    },
    concurrencySaturation: {
      samples: 0,
      maxActiveSlots: 0,
      maxConcurrent: 0,
      avgUtilization: 0,
      saturatedCount: 0,
      saturationRate: 0,
    },
    tokenUsage: {
      totalInputTokens: 0,
      totalOutputTokens: 0,
      totalCacheReadTokens: 0,
      peakLegTokens: 0,
      peakRunTokens: 0,
      totalCostUsd: 0,
    },
    autonomousMerge: {
      totalMerges: 0,
      autonomousMerges: 0,
      humanAssistedMerges: 0,
      autonomousMergeShare: 0,
      laneEligibleMerges: 0,
      laneEligibleAutonomousMerges: 0,
      laneEligibleManualMerges: 0,
      humanAuthoredMerges: 0,
      laneEligibleAutonomousMergeShare: 0,
    },
    postMergeRevert: { totalMerges: Number.NaN, revertedMerges: -1, revertRate: Number.NaN },
    perfBudget: {
      checksCount: 0,
      budgetBreaches: 0,
      maxDurationMs: null,
      p95DurationMs: null,
      budgetMs: 300_000,
    },
    devexLatency: {
      pushToApprovalMs: { count: Number.NaN, p50Ms: Number.NaN, p90Ms: -50 },
      approvalToMergeMs: { count: -3, p50Ms: Number.POSITIVE_INFINITY, p90Ms: null },
      mergeToReleaseMs: { count: 0, p50Ms: Number.NaN, p90Ms: null },
      pendingReleaseCount: Number.NaN,
    },
    reviewRounds: {
      prCount: Number.NaN,
      reviewRoundsP50: Number.NaN,
      reviewRoundsP95: -2,
      maxReviewRounds: Number.NaN,
      byRepo: [
        { repository: xss, prCount: 1, reviewRoundsP50: 2, reviewRoundsP95: 3, maxReviewRounds: 3 },
      ],
    },
    evalBaselines: {
      recall: 2.5,
      precision: -0.5,
      baselinePass: null,
      casesEvaluated: Number.NaN,
      lastRunAt: null,
      runCount: 1,
      failingSuites: 0,
      suites: [
        {
          suite: xss,
          repository: xss,
          recall: Number.NaN,
          precision: 0.9,
          baselinePass: true,
          casesEvaluated: 10,
          lastRunAt: null,
          runCount: 1,
        },
      ],
    },
  };

  const vm = buildDashboardViewModel(dirtyRollup, { generatedAt: observedAt });
  assert.equal(vm.snapshot.bottlenecks.kpiRollup.devexLatency?.pushToApprovalMs.p50Ms, null);
  assert.equal(vm.snapshot.bottlenecks.kpiRollup.devexLatency?.mergeToReleaseMs.p50Ms, null);
  assert.equal(vm.snapshot.bottlenecks.kpiRollup.evalBaselines?.recall, null);
  assert.equal(vm.snapshot.bottlenecks.kpiRollup.evalBaselines?.precision, null);

  const html = renderAutomationDashboardHtml(vm.snapshot, { generatedAt: observedAt });
  assert.equal(html.includes(xss), false, "XSS payload must be escaped");
  assert.doesNotMatch(html, /\bNaN\b|\bundefined\b|\u2014/u);
});

test("Delivery hub renders DevEx & outer loop sub-tab and deriveOuterLoopAdoption honors disabledStages", async () => {
  const { renderMonitor } = await import("./index.ts");
  const { deriveOuterLoopAdoption, readModels } = await import("../../shared/kpi-types.ts");
  const html = renderMonitor(
    buildDashboardViewModel(
      {
        status: computeFleetStatus([], { observedAt: "2026-12-23T12:00:00Z" }),
        bottlenecks: analyzeBottlenecks({ observedAt: "2026-12-23T12:00:00Z" }),
        traces: queryTraces([], { observedAt: "2026-12-23T12:00:00Z" }),
      },
      { generatedAt: "2026-12-23T12:00:00Z" },
    ),
    new URLSearchParams("view=delivery"),
  );
  assert.match(html, /DevEx &amp; outer loop/u);

  const adoption = deriveOuterLoopAdoption({
    enabledStages: ["code-review"],
    disabledStages: ["pull-request-unblocking"],
    discoveredWorkflows: [{ stem: "on-pull-request-unblock", state: "active" }],
  });
  assert.equal(adoption.unblock, false);

  assert.deepEqual(readModels({ models: ["best", "auto", "claude-opus-5-6"] }), [
    "claude-opus-5-6",
  ]);
});

test("dashboard polish: partial warning tone, banner time formatting, PR age label, and clean alert titles", async () => {
  const { categoryLabel } = await import("./copy-vocabulary.ts");
  const { alertTitle } = await import("./work.ts");
  const { collectionBanner } = await import("./collection-banner.ts");
  const { parseQuery } = await import("./query.ts");
  const { renderMonitor } = await import("./index.ts");

  assert.equal(categoryLabel("pr-age"), "PR age");
  assert.equal(
    alertTitle({
      id: "b1",
      category: "pr-blocker",
      severity: "high",
      repository: "org/app",
      summary: "PR #5 blocked on review: unresolved thread PRRT_kwDOTCB_B87IPuSo on src/index.ts",
      metricValue: 1,
    }),
    "PR #5 blocked on review: unresolved thread on src/index.ts",
  );
  const longAlert = alertTitle({
    id: "b2",
    category: "harness-problems",
    severity: "high",
    repository: "fleet",
    summary:
      "74 harness problem(s) reported across 38 run(s); repos: melodic-software/.github, melodic-software/agent-prompts, melodic-software/automation-console",
    metricValue: 74,
  });
  assert.doesNotMatch(longAlert, /melod…$/u);
  assert.ok(longAlert.endsWith("…"));

  const status = computeFleetStatus([], { observedAt: "2026-12-23T20:00:00Z" });
  const partialStatus = {
    ...status,
    repositories: [
      {
        repository: "org/app",
        prCount: 2,
        readyCount: 0,
        waitingCount: 1,
        blockedCount: 1,
        activeWipSlots: 1,
        maxConcurrent: 3,
        defaultLimit: false,
        openReadyIssues: 0,
        frontierPr: null,
        ownerGatePendingPrs: [],
        ciRegressions: [],
        verdicts: [],
        observedAt: "2026-12-23T20:00:00Z",
        gaps: [
          { source: "Checks", pr: 1, reason: "Only 100 commit status contexts observed" },
          { source: "Checks", pr: 2, reason: "Only 100 commit status contexts observed" },
        ],
      },
    ],
    summary: { ...status.summary, repoCount: 1, totalPrs: 2 },
  };
  const vm = buildDashboardViewModel(
    {
      status: partialStatus,
      bottlenecks: analyzeBottlenecks({ observedAt: "2026-12-23T20:00:00Z" }),
      traces: queryTraces([], { observedAt: "2026-12-23T20:00:00Z" }),
      collector: {
        discoveryMode: "org",
        pollIntervalMs: 300000,
        tokenSource: "env",
        cycleCount: 1,
        errors: [],
        completedAt: "2026-12-23T19:55:00Z",
        collection: {
          pollIntervalMs: 300000,
          budgetReserve: 2000,
          source: "config",
          state: "budget-reserve",
          enabled: true,
          message:
            "GitHub API budget reserve: 310 of 5000 graphql requests left, below the reserve of 2000. Collection resumes after 2026-12-23T20:50:41.000Z.",
          resumeAt: "2026-12-23T20:50:41.000Z",
        },
      },
    },
    { generatedAt: "2026-12-23T20:00:00Z" },
  );
  const overviewHtml = renderMonitor(vm, new URLSearchParams());
  assert.match(overviewHtml, /class="warning warning-partial"/u);
  assert.match(
    overviewHtml,
    /Partial data · app \(Only 100 commit status contexts observed \(2 PRs\)\)/u,
  );
  assert.match(overviewHtml, /Excludes 1 draft/u);

  const bannerHtml = collectionBanner(vm, parseQuery(new URLSearchParams(), vm.theme));
  assert.match(bannerHtml, /Collection resumes <time datetime="2026-12-23T20:50:41\.000Z"/u);
  assert.doesNotMatch(bannerHtml, /resumes after <time/u);
});

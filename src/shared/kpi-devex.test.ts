import assert from "node:assert/strict";
import { test } from "node:test";

import { computeKpiRollup, renderKpiRollupMarkdown } from "./kpi-rollup.ts";
import {
  deriveOuterLoopAdoption,
  hasRevertedLabel,
  isExplicitRevertTitle,
  isFixForwardTitle,
  summarizeOuterLoopAdoption,
} from "./kpi-types.ts";

test("isExplicitRevertTitle detects true reverts and rejects revert-tooling false positives", () => {
  const trueReverts = [
    'Revert "feat(auth): validate short-lived tokens"',
    "Revert 'fix: broken migration'",
    "Revert #412",
    "Revert PR #98",
    "revert: undo broken deploy",
    "revert(review): roll back prompt change",
    "revert!: undo breaking schema change",
    "Revert broken lockfile update",
  ];
  for (const title of trueReverts) {
    assert.equal(isExplicitRevertTitle(title), true, `expected true for "${title}"`);
  }

  const falsePositives = [
    "feat: add silent-revert detector",
    "feat(outer-loop): silent-revert canary workflow",
    "fix: revert-rate false positives in dashboard",
    "test: add revert eval fixtures",
    "chore: update post-merge-detect-silent-revert workflow",
    "Revert detector improvements",
    "Revert policy documentation",
    "Revert canary workflow",
    "Revert metrics dashboard",
    "",
  ];
  for (const title of falsePositives) {
    assert.equal(isExplicitRevertTitle(title), false, `expected false for "${title}"`);
  }

  assert.equal(isFixForwardTitle("fix(ci): stabilize flaky integration test"), true);
  assert.equal(isFixForwardTitle("hotfix: restore auth audience check"), true);
  assert.equal(isFixForwardTitle("revert: undo broken fix"), false);
  assert.equal(isFixForwardTitle("feat: add dark mode"), false);

  assert.equal(hasRevertedLabel(["post-merge: reverted"]), true);
  assert.equal(hasRevertedLabel(["Post-Merge: Reverted"]), true);
  assert.equal(hasRevertedLabel(["reverted"]), true);
  assert.equal(hasRevertedLabel(["bug", "ci-hold"]), false);
});

test("computeKpiRollup computes 3-phase DevEx latency, FIG B review rounds, FIG E reverts/fix-forwards, and FIG D eval baselines", () => {
  const events: Record<string, unknown>[] = [
    {
      kind: "pr-merge",
      repository: "acme/api",
      prNumber: 1,
      title: "feat: add endpoint",
      autonomous: true,
      reverted: false,
      reviewRounds: 1,
      pushToApprovalMs: 300_000,
      approvalToMergeMs: 600_000,
      mergeToReleaseMs: 1_800_000,
      recordedAt: "2026-11-10T10:00:00Z",
    },
    {
      kind: "pr-merge",
      repository: "acme/api",
      prNumber: 2,
      title: "feat: add silent-revert detector",
      autonomous: true,
      reviewRounds: 3,
      pushToApprovalMs: 600_000,
      approvalToMergeMs: 900_000,
      mergeToReleaseMs: null,
      releasePending: true,
      recordedAt: "2026-11-12T10:00:00Z",
    },
    {
      kind: "pr-merge",
      repository: "acme/api",
      prNumber: 3,
      title: 'Revert "feat: broken change"',
      autonomous: true,
      reviewRounds: 2,
      pushToApprovalMs: 120_000,
      approvalToMergeMs: 240_000,
      mergeToReleaseMs: 900_000,
      recordedAt: "2026-12-05T10:00:00Z",
    },
    {
      kind: "pr-merge",
      repository: "acme/web",
      prNumber: 4,
      title: "fix(ui): repair table alignment",
      labels: ["post-merge: reverted"],
      autonomous: true,
      reviewRounds: 8,
      pushToApprovalMs: 1_200_000,
      approvalToMergeMs: 1_500_000,
      mergeToReleaseMs: null,
      releasePending: true,
      recordedAt: "2026-12-06T10:00:00Z",
    },
    {
      kind: "pr-merge",
      repository: "acme/web",
      prNumber: 5,
      title: "fix(ui): handle empty state",
      autonomous: true,
      reviewRounds: 4,
      pushToApprovalMs: 900_000,
      approvalToMergeMs: 420_000,
      mergeToReleaseMs: 3_600_000,
      recordedAt: "2026-12-07T10:00:00Z",
    },
    {
      kind: "silent-revert",
      repository: "acme/api",
      sha: "abcdef123456",
      recordedAt: "2026-12-08T10:00:00Z",
    },
    {
      schemaVersion: 1,
      suite: "pr-review",
      repository: "acme/api",
      mode: "deterministic",
      runAt: "2026-12-08T11:00:00Z",
      casesEvaluated: 50,
      recall: 0.84,
      precision: 0.92,
      baselinePass: true,
    },
    {
      schemaVersion: 1,
      suite: "merge-risk-classifier",
      repository: "acme/web",
      mode: "deterministic",
      runAt: "2026-12-08T12:00:00Z",
      casesEvaluated: 50,
      recall: 0.7,
      precision: 0.8,
      baselinePass: false,
    },
  ];

  const rollup = computeKpiRollup(events, { generatedAt: "2026-12-08T13:00:00Z" });

  assert.equal(rollup.devexLatency.pushToApprovalMs.count, 5);
  assert.equal(rollup.devexLatency.pushToApprovalMs.p50Ms, 600_000);
  assert.equal(rollup.devexLatency.pushToApprovalMs.p90Ms, 1_200_000);
  assert.equal(rollup.devexLatency.approvalToMergeMs.count, 5);
  assert.equal(rollup.devexLatency.approvalToMergeMs.p50Ms, 600_000);
  assert.equal(rollup.devexLatency.mergeToReleaseMs.count, 3);
  assert.equal(rollup.devexLatency.mergeToReleaseMs.p50Ms, 1_800_000);
  assert.equal(rollup.devexLatency.pendingReleaseCount, 2);

  assert.equal(rollup.reviewRounds.prCount, 5);
  assert.equal(rollup.reviewRounds.reviewRoundsP50, 3);
  assert.equal(rollup.reviewRounds.reviewRoundsP95, 8);
  assert.equal(rollup.reviewRounds.maxReviewRounds, 8);
  assert.equal(rollup.reviewRounds.byRepo[0]?.repository, "acme/web");
  assert.equal(rollup.reviewRounds.byRepo[0]?.reviewRoundsP95, 8);

  assert.equal(rollup.postMergeRevert.totalMerges, 5);
  assert.equal(rollup.postMergeRevert.explicitReverts, 1);
  assert.equal(rollup.postMergeRevert.labeledReverts, 1);
  assert.equal(rollup.postMergeRevert.silentReverts, 1);
  assert.equal(rollup.postMergeRevert.revertedMerges, 3);
  assert.equal(rollup.postMergeRevert.fixForwardMerges, 1);
  assert.equal(rollup.postMergeRevert.byWindow.length, 2);
  assert.equal(rollup.postMergeRevert.byWindow[0]?.window, "2026-11");
  assert.equal(rollup.postMergeRevert.byWindow[1]?.window, "2026-12");

  assert.equal(rollup.evalBaselines.runCount, 2);
  assert.equal(rollup.evalBaselines.casesEvaluated, 100);
  assert.equal(rollup.evalBaselines.recall, 0.77);
  assert.equal(rollup.evalBaselines.precision, 0.86);
  assert.equal(rollup.evalBaselines.baselinePass, false);
  assert.equal(rollup.evalBaselines.failingSuites, 1);
  assert.equal(rollup.evalBaselines.lastRunAt, "2026-12-08T12:00:00Z");

  const md = renderKpiRollupMarkdown(rollup);
  assert.match(md, /3-phase latency/u);
  assert.match(md, /Review rounds \(p50 \/ p95\)/u);
  assert.match(md, /Eval baselines/u);
  assert.doesNotMatch(md, /\bNaN\b|\bundefined\b|\u2014/u);
});

test("deriveOuterLoopAdoption & summarizeOuterLoopAdoption reflect Wave 1A defaults, opt-outs, and workflows", () => {
  const inherited = deriveOuterLoopAdoption({
    enabledStages: ["checks", "code-review"],
    rawConfig: { stages: { "code-review": { enabled: true } } },
  });
  assert.equal(inherited.incremental, true);
  assert.equal(inherited.unblock, false);

  const optedOut = deriveOuterLoopAdoption({
    enabledStages: ["checks", "code-review"],
    rawConfig: { stages: { "code-review": { enabled: true, incremental: { enabled: false } } } },
    discoveredWorkflows: [
      { stem: "on-pull-request-unblock", state: "active" },
      { stem: "on-red-main-recovery", state: "active" },
      { stem: "on-telemetry-schedule", state: "active" },
    ],
    hasPolicyFile: true,
  });
  assert.equal(optedOut.incremental, false);
  assert.equal(optedOut.unblock, true);
  assert.equal(optedOut.redMainRecovery, true);
  assert.equal(optedOut.telemetrySchedule, true);
  assert.equal(optedOut.policyFile, true);

  const summary = summarizeOuterLoopAdoption([
    { repository: "acme/a", enabledStages: ["code-review"], outerLoop: inherited },
    { repository: "acme/b", enabledStages: ["code-review"], outerLoop: optedOut },
  ]);
  assert.equal(summary.totalRepos, 2);
  assert.equal(summary.incrementalCount, 1);
  assert.equal(summary.unblockCount, 1);
  assert.equal(summary.redMainRecoveryCount, 1);
  assert.equal(summary.telemetryScheduleCount, 1);
  assert.equal(summary.policyFileCount, 1);
});

test("computeKpiRollup merges latency evidence across separate PR records regardless of order", () => {
  const mergeRecord = {
    kind: "pr-merge",
    repository: "acme/api",
    prNumber: 77,
    title: "feat: split release event",
    mergedAt: "2026-12-20T09:00:00Z",
    pushToApprovalMs: 300_000,
    approvalToMergeMs: 600_000,
    mergeToReleaseMs: null,
    releasePending: true,
    recordedAt: "2026-12-20T09:00:00Z",
  };
  const releaseRecord = {
    kind: "release-deployment",
    repository: "acme/api",
    prNumber: 77,
    releasedAt: "2026-12-20T09:45:00Z",
    recordedAt: "2026-12-20T09:45:00Z",
  };

  for (const ordered of [
    [mergeRecord, releaseRecord],
    [releaseRecord, mergeRecord],
  ]) {
    const rollup = computeKpiRollup(ordered, { generatedAt: "2026-12-20T10:00:00Z" });
    assert.equal(rollup.devexLatency.pushToApprovalMs.count, 1);
    assert.equal(rollup.devexLatency.pushToApprovalMs.p50Ms, 300_000);
    assert.equal(rollup.devexLatency.approvalToMergeMs.count, 1);
    assert.equal(rollup.devexLatency.approvalToMergeMs.p50Ms, 600_000);
    assert.equal(rollup.devexLatency.mergeToReleaseMs.count, 1);
    assert.equal(rollup.devexLatency.mergeToReleaseMs.p50Ms, 45 * 60_000);
    assert.equal(rollup.devexLatency.pendingReleaseCount, 0);
  }
});

test("computeKpiRollup ignores failed silent-revert canary runs without positive findings count", () => {
  const events: Record<string, unknown>[] = [
    {
      kind: "pr-merge",
      repository: "acme/api",
      prNumber: 1,
      title: "feat: normal merge",
      recordedAt: "2026-12-20T09:00:00Z",
    },
    {
      kind: "workflow-run",
      repository: "acme/api",
      lane: "post-merge-detect-silent-revert",
      outcome: "failure",
      runId: "9001",
      recordedAt: "2026-12-20T09:10:00Z",
    },
    {
      kind: "lane-outcome",
      repository: "acme/api",
      lane: "post-merge-detect-silent-revert",
      outcome: "error",
      findingsCount: 0,
      runId: "9002",
      recordedAt: "2026-12-20T09:20:00Z",
    },
    {
      kind: "silent-revert",
      repository: "acme/api",
      sha: "zero0000",
      count: 0,
      recordedAt: "2026-12-20T09:25:00Z",
    },
  ];
  const emptyRollup = computeKpiRollup(events, { generatedAt: "2026-12-20T10:00:00Z" });
  assert.equal(emptyRollup.postMergeRevert.silentReverts, 0);
  assert.equal(emptyRollup.postMergeRevert.revertedMerges, 0);

  const withPositiveFindings = computeKpiRollup(
    [
      ...events,
      {
        kind: "lane-outcome",
        repository: "acme/api",
        lane: "post-merge-detect-silent-revert",
        outcome: "failure",
        findingsCount: 2,
        runId: "9003",
        recordedAt: "2026-12-20T09:30:00Z",
      },
      {
        kind: "silent-revert",
        repository: "acme/api",
        sha: "deadbeef1234",
        recordedAt: "2026-12-20T09:35:00Z",
      },
    ],
    { generatedAt: "2026-12-20T10:00:00Z" },
  );
  assert.equal(withPositiveFindings.postMergeRevert.silentReverts, 3);
});

test("computeKpiRollup counts a repeated silent-revert event once when its ids are numbers", () => {
  const silentReverts = (...ids: Record<string, unknown>[]) =>
    computeKpiRollup(
      ids.map((id) => ({ kind: "silent-revert", repository: "acme/api", ...id })),
      { generatedAt: "2026-12-23T10:00:00Z" },
    ).postMergeRevert.silentReverts;

  assert.equal(silentReverts({ prNumber: 7 }, { prNumber: 7 }), 1);
  assert.equal(silentReverts({ runId: 9001 }, { runId: 9001 }), 1);
  assert.equal(silentReverts({ runId: 9001, prNumber: 7 }, { runId: 9001, prNumber: 7 }), 1);
  assert.equal(silentReverts({ runId: 9001, prNumber: 7 }, { runId: 9001, prNumber: 8 }), 2);
  assert.equal(silentReverts({ repository: 101, runId: 9 }, { repository: 102, runId: 9 }), 2);
});

test("computeKpiRollup derives fallback reviewRounds by headSha/runId and preserves merged-PR semantics", () => {
  const outcomeEvents: Record<string, unknown>[] = [
    {
      kind: "lane-outcome",
      repository: "acme/api",
      lane: "pull-request-review",
      stage: "pr-pipeline",
      entityKind: "pr",
      entityId: "10",
      headSha: "aaa111",
      runId: "5001",
      runAttempt: 1,
      legId: "p01",
      outcome: "success",
    },
    {
      kind: "lane-outcome",
      repository: "acme/api",
      lane: "pull-request-review",
      stage: "pr-pipeline",
      entityKind: "pr",
      entityId: "10",
      headSha: "aaa111",
      runId: "5002",
      runAttempt: 2,
      legId: "p02",
      outcome: "success",
    },
    {
      kind: "lane-outcome",
      repository: "acme/api",
      lane: "pull-request-review",
      stage: "pr-pipeline",
      entityKind: "pr",
      entityId: "10",
      headSha: "bbb222",
      runId: "5003",
      runAttempt: 1,
      outcome: "success",
    },
    {
      kind: "lane-outcome",
      repository: "acme/api",
      lane: "pull-request-review",
      stage: "pr-pipeline",
      entityKind: "pr",
      entityId: "10",
      headSha: "ccc333",
      runId: "5004",
      runAttempt: 1,
      skipped: true,
      outcome: "skip",
    },
    {
      kind: "lane-outcome",
      repository: "acme/web",
      lane: "pull-request-review",
      stage: "pr-pipeline",
      entityKind: "pr",
      entityId: "20",
      runId: "6001",
      runAttempt: 1,
      outcome: "success",
    },
    {
      kind: "lane-outcome",
      repository: "acme/web",
      lane: "pull-request-review",
      stage: "pr-pipeline",
      entityKind: "pr",
      entityId: "20",
      runId: "6001",
      runAttempt: 2,
      outcome: "success",
    },
    {
      kind: "lane-outcome",
      repository: "acme/web",
      lane: "pull-request-review",
      stage: "pr-pipeline",
      entityKind: "pr",
      entityId: "21",
      headSha: "open999",
      runId: "6009",
      runAttempt: 1,
      outcome: "success",
    },
    {
      kind: "lane-outcome",
      repository: "acme/web",
      lane: "pull-request-review",
      stage: "pr-pipeline",
      entityKind: "issue",
      entityId: "99",
      runId: "6002",
      runAttempt: 1,
      outcome: "success",
    },
  ];

  const offlineFallback = computeKpiRollup(outcomeEvents, { generatedAt: "2026-12-26T12:00:00Z" });
  assert.equal(offlineFallback.reviewRounds.prCount, 3);
  assert.equal(offlineFallback.reviewRounds.reviewRoundsP50, 1);
  assert.equal(offlineFallback.reviewRounds.reviewRoundsP95, 2);
  assert.equal(offlineFallback.reviewRounds.maxReviewRounds, 2);
  assert.equal(offlineFallback.reviewRounds.byRepo.length, 2);

  const explicitEvent = {
    kind: "pr-review-rounds",
    repository: "acme/api",
    prNumber: 10,
    reviewRounds: 5,
    recordedAt: "2026-12-26T11:00:00Z",
  };
  const mergedWithoutExplicitRounds = {
    kind: "pr-merge",
    repository: "acme/web",
    prNumber: 20,
    title: "feat: merged without explicit rounds",
    autonomous: true,
    reverted: false,
    recordedAt: "2026-12-26T11:30:00Z",
  };
  for (const ordered of [
    [explicitEvent, mergedWithoutExplicitRounds, ...outcomeEvents],
    [...outcomeEvents, mergedWithoutExplicitRounds, explicitEvent],
  ]) {
    const liveStream = computeKpiRollup(ordered, { generatedAt: "2026-12-26T12:00:00Z" });
    assert.equal(liveStream.reviewRounds.prCount, 2);
    assert.equal(liveStream.reviewRounds.reviewRoundsP50, 1);
    assert.equal(liveStream.reviewRounds.maxReviewRounds, 5);
    assert.equal(liveStream.reviewRounds.byRepo[0]?.repository, "acme/api");
    assert.equal(liveStream.reviewRounds.byRepo[0]?.reviewRoundsP95, 5);
    assert.equal(liveStream.reviewRounds.byRepo[1]?.repository, "acme/web");
    assert.equal(liveStream.reviewRounds.byRepo[1]?.prCount, 1);
    assert.equal(liveStream.reviewRounds.byRepo[1]?.maxReviewRounds, 1);
  }
});

test("computeKpiRollup resolves fallback reviewRounds headSha from sibling workflow/non-review records and collapses partitioned code-review legs", () => {
  const reviewWithoutSha = {
    kind: "lane-outcome",
    repository: "acme/api",
    lane: "pull-request-review",
    stage: "pr-pipeline",
    entityKind: "pr",
    entityId: "55",
    runId: "8001",
    runAttempt: 1,
    outcome: "success",
  };
  const siblingChecksWithSha = {
    kind: "workflow-run",
    repository: "acme/api",
    lane: "run-checks",
    workflow: "run-checks",
    runId: "8001",
    headSha: "deadbeef55",
    outcome: "success",
  };
  const rerunSameShaPartition1 = {
    kind: "lane-outcome",
    repository: "acme/api",
    lane: "code-review",
    stage: "code-review",
    entityKind: "pr",
    entityId: "55",
    runId: "8002",
    legId: "p01-primary",
    shardId: "p01",
    headSha: "deadbeef55",
    outcome: "success",
  };
  const rerunSameShaPartition2 = {
    ...rerunSameShaPartition1,
    legId: "p02-primary",
    shardId: "p02",
  };

  for (const ordered of [
    [reviewWithoutSha, siblingChecksWithSha, rerunSameShaPartition1, rerunSameShaPartition2],
    [rerunSameShaPartition2, rerunSameShaPartition1, siblingChecksWithSha, reviewWithoutSha],
  ]) {
    const rollup = computeKpiRollup(ordered, { generatedAt: "2026-12-26T12:00:00Z" });
    assert.equal(rollup.reviewRounds.prCount, 1);
    assert.equal(rollup.reviewRounds.reviewRoundsP50, 1);
    assert.equal(rollup.reviewRounds.reviewRoundsP95, 1);
    assert.equal(rollup.reviewRounds.maxReviewRounds, 1);
  }
});

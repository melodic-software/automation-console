import assert from "node:assert/strict";
import { test } from "node:test";

import { selectPerfBudgetEvents } from "./perf-budget-dedupe.ts";

test("selectPerfBudgetEvents drops repository-less checks lane-outcomes covered by a workflow run", () => {
  const workflowRun = {
    kind: "workflow-run",
    runId: 101,
    repository: "acme/app",
    workflow: "checks",
    lane: "checks",
    durationMs: 900,
  };
  const covered = { kind: "lane-outcome", runId: "101", lane: "checks", durationMs: 800 };
  const coveredOtherStage = { ...covered, stage: "checks-unit" };
  const uncovered = { ...covered, runId: "102" };
  const laterAttempt = { ...covered, runAttempt: 2 };

  assert.deepEqual(
    selectPerfBudgetEvents([workflowRun, covered, coveredOtherStage, uncovered, laterAttempt]),
    [workflowRun, uncovered, laterAttempt],
  );
});

test("selectPerfBudgetEvents keeps the best duplicate and lets perf-checks replace run events", () => {
  const slowJob = { kind: "perf-check", runId: 7, jobName: "unit", durationMs: 50 };
  const emptyJob = { ...slowJob, durationMs: 0 };
  const lintJob = { ...slowJob, jobName: "lint" };
  const run = { kind: "workflow-run", runId: 7, repository: "acme/app", workflow: "checks" };
  const outcome = { kind: "lane-outcome", runId: 7, lane: "checks", durationMs: 40 };
  const weakOutcome = { kind: "lane-outcome", runId: 8, lane: "checks" };
  const strongOutcome = { ...weakOutcome, durationMs: 40 };

  assert.deepEqual(
    selectPerfBudgetEvents([emptyJob, slowJob, lintJob, run, outcome, weakOutcome, strongOutcome]),
    [slowJob, lintJob, strongOutcome],
  );
});

test("selectPerfBudgetEvents collapses checks and checks-repo-code run-checks lane-outcomes with distinct spanIds", () => {
  const checksStage = {
    kind: "lane-outcome",
    repository: "acme/service",
    runId: 5001,
    runAttempt: 1,
    lane: "run-checks",
    stage: "checks",
    spanId: "aaaa000000000001",
    durationMs: 750_000,
  };
  const repoCodeStage = {
    ...checksStage,
    stage: "checks-repo-code",
    spanId: "aaaa000000000002",
    durationMs: 838_000,
  };
  const secondAttempt = {
    ...checksStage,
    runAttempt: 2,
    spanId: "aaaa000000000003",
    durationMs: 420_000,
  };
  const otherRepoSameRunId = {
    ...checksStage,
    repository: "acme/other",
    spanId: "aaaa000000000004",
    durationMs: 510_000,
  };
  const shardA = {
    ...checksStage,
    runId: 5002,
    shardId: "shard-a",
    spanId: "bbbb000000000001",
    durationMs: 310_000,
  };
  const shardB = {
    ...checksStage,
    runId: 5002,
    shardId: "shard-b",
    spanId: "bbbb000000000002",
    durationMs: 390_000,
  };

  assert.deepEqual(
    selectPerfBudgetEvents([
      checksStage,
      repoCodeStage,
      secondAttempt,
      otherRepoSameRunId,
      shardA,
      shardB,
    ]),
    [repoCodeStage, secondAttempt, otherRepoSameRunId, shardA, shardB],
  );
});

test("selectPerfBudgetEvents deduplicates repo-less events against unambiguous repo-attributed duplicates", () => {
  const repoLessOutcome = {
    kind: "lane-outcome",
    runId: 7701,
    runAttempt: 1,
    lane: "run-checks",
    stage: "checks",
    spanId: "cccc000000000001",
    durationMs: 420_000,
  };
  const attributedOutcome = {
    ...repoLessOutcome,
    repository: "acme/service",
    stage: "checks-repo-code",
    spanId: "cccc000000000002",
  };
  const repoLessPerfCheck = {
    kind: "perf-check",
    runId: 7702,
    runAttempt: 1,
    jobName: "unit",
    durationMs: 360_000,
  };
  const attributedPerfCheck = {
    ...repoLessPerfCheck,
    repository: "acme/service",
  };

  assert.deepEqual(
    selectPerfBudgetEvents([
      repoLessOutcome,
      attributedOutcome,
      repoLessPerfCheck,
      attributedPerfCheck,
    ]),
    [attributedOutcome, attributedPerfCheck],
  );
  assert.deepEqual(
    selectPerfBudgetEvents([
      attributedOutcome,
      repoLessOutcome,
      attributedPerfCheck,
      repoLessPerfCheck,
    ]),
    [attributedOutcome, attributedPerfCheck],
  );
});

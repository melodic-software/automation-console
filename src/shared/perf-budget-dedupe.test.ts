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

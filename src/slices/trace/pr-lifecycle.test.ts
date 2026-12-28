import assert from "node:assert/strict";
import { test } from "node:test";

import * as trace from "./index.ts";

const landedSha = "a".repeat(40);
const checks = {
  run: 1001,
  attempt: 1,
  traceId: "3c538e47d903bfbe9a975fd9c68a1ee1",
};
const review = {
  run: 1002,
  attempt: 1,
  traceId: "e41066931e85f0f5b09b3e379f12bda8",
  parentRun: null,
};
const queue = {
  run: 1003,
  attempt: 1,
  traceId: "284c5cd161aa32de8aaca0f90597a079",
};
const snapshot = Object.freeze({
  asOf: "2026-12-28T01:00:00Z",
  repository: "acme/app",
  pr: 120,
  landedSha,
  checks,
  review,
  gates: [
    {
      ...queue,
      sha: landedSha,
      scope: "queue" as const,
      passed: true,
      completedAt: "2026-12-28T00:41:03Z",
    },
  ],
  recovery: "no_matching_completion" as const,
});

test("exact landed group preserves all three traces without inventing a parent, cache hit or cost", () => {
  const projection = trace.projectPrLifecycle(snapshot);
  assert.deepEqual(projection, {
    schemaVersion: 1,
    asOf: snapshot.asOf,
    repository: snapshot.repository,
    pr: 120,
    landedSha,
    landing: "queue_validated",
    health: "queue_validated",
    mainCheck: "unobserved",
    mainCheckRun: null,
    recovery: "no_matching_completion",
    checks,
    review,
    queue,
    cacheRestoreOutcome: null,
    avoidableRunnerSeconds: null,
    gaps: ["automatic_parent_edge", "main_health_context", "restore_outcome", "complete_job_cost"],
  });
  assert.equal(JSON.stringify(projection), JSON.stringify(trace.projectPrLifecycle(snapshot)));
});

test("a later same-SHA main failure overrides a queue pass and preserves observed telemetry", () => {
  const parentRun = { run: checks.run, attempt: checks.attempt };
  const mainCheck = {
    run: 60,
    attempt: 2,
    sha: landedSha,
    scope: "main" as const,
    passed: false,
    completedAt: "2026-12-28T00:55:00Z",
  };
  const result = trace.projectPrLifecycle({
    ...snapshot,
    tipSha: landedSha,
    bypassed: false,
    cron: { expectedAt: "2026-12-28T00:48:00Z", observedAt: "2026-12-28T00:50:00Z" },
    gates: [mainCheck, ...snapshot.gates],
    review: { ...review, parentRun },
    cacheRestoreOutcome: "fallback",
    avoidableRunnerSeconds: 0,
  });
  assert.equal(result.landing, "queue_validated");
  assert.equal(result.health, "main_failed");
  assert.equal(result.mainCheck, "main_failed");
  assert.deepEqual(result.mainCheckRun, { run: 60, attempt: 2 });
  assert.deepEqual(result.review?.parentRun, parentRun);
  assert.deepEqual(result.queue, queue);
  assert.equal(result.cacheRestoreOutcome, "fallback");
  assert.equal(result.avoidableRunnerSeconds, 0);
  assert.deepEqual(result.gaps, []);
});

test("a different SHA and an unproven parent attempt cannot supply missing evidence", () => {
  const result = trace.projectPrLifecycle({
    ...snapshot,
    review: { ...review, parentRun: { run: checks.run, attempt: 2 } },
    gates: snapshot.gates.flatMap((gate) => [
      { ...gate, sha: "other" },
      { ...gate, sha: "other", scope: "main" as const, run: 60 },
    ]),
  });
  assert.equal(result.landing, "unverified");
  assert.equal(result.mainCheck, "unobserved");
  assert.equal(result.queue, null);
  assert.equal(result.review?.parentRun, null);
  assert.ok(result.gaps.includes("automatic_parent_edge"));
  assert.ok(result.gaps.includes("queue"));
});

test("missing stages, recovery evidence and cache observations stay explicit", () => {
  const result = trace.projectPrLifecycle({
    repository: "acme/app",
    pr: 1,
    asOf: snapshot.asOf,
    landedSha: null,
  });
  assert.equal(result.landing, "unverified");
  assert.equal(result.recovery, null);
  assert.equal(result.checks, null);
  assert.equal(result.review, null);
  assert.equal(result.cacheRestoreOutcome, null);
  assert.deepEqual(result.gaps, [
    "landing",
    "checks",
    "review",
    "automatic_parent_edge",
    "queue",
    "main_health_context",
    "recovery",
    "restore_outcome",
    "complete_job_cost",
  ]);
});

test("a future main check and conflicting cache evidence cannot supply a result", () => {
  const gates = snapshot.gates.flatMap((gate) => [
    { ...gate, cacheRestoreOutcome: "miss" as const },
    { ...gate, cacheRestoreOutcome: "exact" as const },
    { ...gate, run: 77, scope: "main" as const, completedAt: "2026-12-28T02:00:00Z" },
  ]);
  const result = trace.projectPrLifecycle({ ...snapshot, gates });
  assert.equal(result.mainCheck, "unobserved");
  assert.equal(result.cacheRestoreOutcome, null);
  assert.deepEqual(result, trace.projectPrLifecycle({ ...snapshot, gates: gates.toReversed() }));
});

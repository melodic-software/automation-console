import assert from "node:assert/strict";
import { test } from "node:test";

import * as daemon from "./index.ts";
import { mainRun } from "./test-main-runs.ts";

const AS_OF = "2026-12-28T01:00:00Z";
const CANDIDATE = mainRun(2001, "failure", "2026-12-28T00:47:01Z", {
  event: "merge_group",
  head_branch: `gh-readonly-queue/main/pr-243-${"d".repeat(40)}`,
  head_sha: "e".repeat(40),
  run_attempt: 1,
});
const SCHEDULED = mainRun(2002, "failure", "2026-12-25T07:51:17Z", {
  event: "schedule",
  head_sha: "f".repeat(40),
  run_attempt: 1,
});

test("a failed merge-queue candidate emits candidate_failed with no main incident", () => {
  const repoKey = "acme/service";
  for (const run of [
    CANDIDATE,
    { ...CANDIDATE, event: "" },
    { ...CANDIDATE, event: "push" },
    { ...CANDIDATE, head_branch: "main" },
  ]) {
    const events = daemon.mapWorkflowRunsToEvents({
      runs: [run],
      repoKey,
      observedAt: AS_OF,
      artifactSpanRunIds: new Set(),
      artifactLaneOutcomeRunIds: new Set(),
    });
    const main = daemon.extractMainBranchCiEvents([run], repoKey, "main", AS_OF);
    assert.deepEqual(main, []);
    assert.equal(daemon.computeMainRedDurationMs([...main, ...events], AS_OF), null);
    const queue = events.find((event) => event.kind === "merge-queue");
    assert.equal(queue?.mainHealth, "candidate_failed");
    assert.equal(queue?.runId, 2001);
  }
});

test("a failed scheduled main run opens a main incident with the failing SHA and attempt", () => {
  const events = daemon.extractMainBranchCiEvents(
    [SCHEDULED, SCHEDULED],
    "acme/service",
    "main",
    AS_OF,
  );
  const red = daemon.computeMainRedBreakdown(events, AS_OF);
  assert.equal(red.mainRedByRepo[0]?.currentlyRed, true);
  assert.equal(red.mainRedByRepo[0]?.intervals.length, 1);
  assert.equal(red.mainRedDurationMs, Date.parse(AS_OF) - Date.parse(SCHEDULED.updated_at));
  assert.equal(events[0]?.mainHealth, "main_failed");
  assert.equal(events[0]?.headSha, "f".repeat(40));
  assert.equal(events[0]?.runAttempt, 1);
});

test("only push and scheduled gates on the configured default branch can change main", () => {
  const runs = ["workflow_run", "push", "pull_request", "schedule", "workflow_dispatch", ""].map(
    (event, index) => mainRun(index + 1, "failure", AS_OF, { event, head_branch: "trunk" }),
  );
  runs.push(mainRun(7, "startup_failure", AS_OF, { head_branch: "trunk" }), SCHEDULED);
  const events = daemon.extractMainBranchCiEvents(runs, "acme/app", "trunk", AS_OF);
  assert.deepEqual(
    events.map((e) => [e.runId, e.mainHealth]),
    [
      [2, "main_failed"],
      [4, "main_failed"],
      [7, "main_failed"],
    ],
  );
});

test("typed candidate and missing evidence can neither open nor clear a red interval", () => {
  const [failure] = daemon.extractMainBranchCiEvents([SCHEDULED], "acme/app", "main", AS_OF);
  assert.ok(failure);
  const other = { ...failure, recordedAt: "2026-12-27T00:00:00Z" };
  assert.equal(
    daemon.computeMainRedDurationMs([{ ...other, mainHealth: "candidate_failed" }], AS_OF),
    null,
  );
  for (const mainHealth of ["queue_validated", "unverified", "superseded", "stale"]) {
    const result = daemon.computeMainRedBreakdown(
      [failure, { ...other, mainHealth, conclusion: "success" }],
      AS_OF,
    );
    assert.equal(result.mainRedByRepo[0]?.currentlyRed, true);
  }
});

test("main turns red immediately and only a later observed success can clear it", () => {
  const attempts = [
    { ...SCHEDULED, conclusion: "success", run_attempt: 2, updated_at: AS_OF },
    SCHEDULED,
  ];
  const events = daemon.extractMainBranchCiEvents(attempts, "acme/app", "main", AS_OF);
  const atFailure = daemon.computeMainRedBreakdown(events, SCHEDULED.updated_at);
  assert.equal(atFailure.mainRedByRepo[0]?.currentlyRed, true);
  assert.equal(atFailure.mainRedDurationMs, 0);
  const recovered = daemon.computeMainRedBreakdown(events, AS_OF);
  assert.equal(recovered.mainRedByRepo[0]?.currentlyRed, false);
  const tied = events.map((ev) => ({ ...ev, recordedAt: SCHEDULED.updated_at }));
  assert.equal(daemon.computeMainRedDurationMs(tied, AS_OF), 0);
});

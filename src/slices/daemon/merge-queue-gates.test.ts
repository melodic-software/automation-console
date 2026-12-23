import assert from "node:assert/strict";
import test from "node:test";

import { isMergeQueueGateWorkflow, MERGE_QUEUE_NON_GATING_WORKFLOWS } from "./index.ts";
import { flushMergeQueueGroups, type MergeQueueRunEntry } from "./merge-queue-gates.ts";

function entry(
  runId: number,
  conclusion: string | null,
  completed = conclusion !== null,
): MergeQueueRunEntry {
  return {
    runId,
    attempt: 1,
    workflow: "ci",
    completed,
    conclusion,
    durationMs: null,
    recordedAt: "2026-01-01T00:00:00.000Z",
  };
}

function flush(...entries: MergeQueueRunEntry[]): readonly unknown[] {
  const out: Record<string, unknown>[] = [];
  flushMergeQueueGroups(new Map([["sha:1", entries]]), "acme/app", out);
  return out.map((event) => [event.evicted, event.cascadeCancelled]);
}

test("every listed non-gating workflow is excluded from merge-queue gates", () => {
  assert.ok(MERGE_QUEUE_NON_GATING_WORKFLOWS.size > 0);
  assert.deepEqual([...MERGE_QUEUE_NON_GATING_WORKFLOWS].filter(isMergeQueueGateWorkflow), []);
  assert.equal(isMergeQueueGateWorkflow(".github\\workflows\\Run-Checks.YML"), true);
  assert.equal(isMergeQueueGateWorkflow(".github/workflows/PR-Automerge-Agent.yml"), false);
  assert.equal(isMergeQueueGateWorkflow(" "), false);
  assert.equal(isMergeQueueGateWorkflow(null as unknown as string), false);
});

test("merge-queue groups report eviction for failures and cancellations only", () => {
  assert.deepEqual(flush(entry(1, "success"), entry(2, "skipped")), [[false, undefined]]);
  assert.deepEqual(flush(entry(1, "success"), entry(2, " Cancelled ")), [[true, true]]);
  assert.deepEqual(flush(entry(1, "TIMED_OUT"), entry(2, "cancelled")), [[true, undefined]]);
  assert.deepEqual(flush(entry(1, "startup_failure"), entry(2, null)), [[true, undefined]]);
  assert.deepEqual(flush(entry(1, "cancelled"), entry(2, null)), []);
});

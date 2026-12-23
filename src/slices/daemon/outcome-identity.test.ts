import assert from "node:assert/strict";
import { test } from "node:test";

import { buildOutcomeIdentityKey } from "../../shared/telemetry-entity.ts";
import { dedupeAndMergeOutcomeRecords } from "./outcome-dedupe.ts";

const OUTCOME = {
  kind: "lane-outcome",
  repository: "example/repo",
  runId: "100",
  runAttempt: 1,
  lane: "code-review",
  legId: "leg-a",
  shardId: "shard-a",
  spanId: "span-a",
  traceId: "trace-a",
};

test("the reconciler key and the daemon dedupe both merge two copies of one outcome", () => {
  const copy = { ...OUTCOME, traceId: "trace-b", costUsd: 1, recordedAt: "2026-12-07T12:00:00Z" };
  assert.equal(buildOutcomeIdentityKey(copy), buildOutcomeIdentityKey(OUTCOME));
  assert.equal(dedupeAndMergeOutcomeRecords([OUTCOME, copy]).length, 1);
});

for (const difference of [
  { repository: "example/other" },
  { runId: "101" },
  { runAttempt: 2 },
  { lane: "security-review" },
  { legId: "leg-b" },
  { shardId: "shard-b" },
  { spanId: "span-b" },
]) {
  const [field] = Object.keys(difference);
  test(`the reconciler key and the daemon dedupe both keep outcomes apart by ${field}`, () => {
    const sibling = { ...OUTCOME, ...difference };
    assert.notEqual(buildOutcomeIdentityKey(sibling), buildOutcomeIdentityKey(OUTCOME));
    assert.equal(dedupeAndMergeOutcomeRecords([OUTCOME, sibling]).length, 2);
  });
}

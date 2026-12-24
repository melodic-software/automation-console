import assert from "node:assert/strict";
import { test } from "node:test";

import { parseHandoffCheckpoint } from "./work-lifecycle.ts";

test("parseHandoffCheckpoint reads key=value tokens from a payload that is broken JSON", () => {
  const body = "<!-- handoff:v1 {\"phase\": phase=review id='cp 1' -->";
  assert.deepEqual(parseHandoffCheckpoint(body), {
    version: "v1",
    kind: "handoff",
    checkpointId: "cp 1",
    phase: "review",
  });
  assert.deepEqual(parseHandoffCheckpoint(body), parseHandoffCheckpoint(body));
});

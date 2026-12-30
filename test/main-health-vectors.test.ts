import assert from "node:assert/strict";
import { test } from "node:test";

import vectors from "#automation-config/main-health-vectors" with { type: "json" };

import * as daemon from "../src/slices/daemon/index.ts";

for (const { name, input, landing, health } of vectors) {
  test(`main health parity for ${name}`, () => {
    const original = JSON.stringify(input);
    for (const runs of [input.runs, input.runs.toReversed(), [...input.runs, ...input.runs]]) {
      const gates = runs.flatMap((run) => daemon.toGateEvidence(run) ?? []);
      const result = daemon.classifyMainHealth({ ...input, gates });
      assert.deepEqual({ landing: result.landing, health: result.health }, { landing, health });
    }
    assert.equal(JSON.stringify(input), original);
  });
}

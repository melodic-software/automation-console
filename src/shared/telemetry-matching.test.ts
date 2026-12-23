import assert from "node:assert/strict";
import { test } from "node:test";

import { reconcileTelemetryEvents } from "./telemetry-reconciler.ts";
import { enrichOutcomeFromSpan } from "./telemetry-reconciler-merge.ts";
import {
  normalizeLifecycleEventRecord,
  normalizeOutcomeToken,
} from "./telemetry-schema-records.ts";

const REPO = "acme/repo";

function outcome(runId: string | number, runAttempt: number, lane: string) {
  return {
    schemaVersion: 1,
    kind: "lane-outcome",
    repository: REPO,
    runId,
    runAttempt,
    lane,
    stage: "pr-pipeline",
    outcome: "success",
  };
}

function span(attributes: Record<string, string>) {
  const entries = Object.entries(attributes);
  return {
    resourceSpans: [
      {
        scopeSpans: [
          {
            spans: [
              {
                attributes: entries.map(([key, stringValue]) => ({ key, value: { stringValue } })),
              },
            ],
          },
        ],
      },
    ],
  };
}

test("a run-lane span enriches only the outcome with the same run, attempt, and lane", () => {
  const reconciled = reconcileTelemetryEvents([
    outcome("100", 2, "code-review"),
    outcome("200", 1, "code-review"),
    outcome("200", 2, "security-review"),
    outcome(200, 2, "code-review"),
    outcome("300", 2, "code-review"),
    span({
      "automation.repository": REPO,
      "automation.run_id": "200",
      "automation.run_attempt": "2",
      "automation.lane": "code-review",
      "automation.stage": "pr-pipeline",
      "gen_ai.usage.input_tokens": "100",
    }),
  ]);
  assert.deepEqual(
    reconciled.map((ev) => ev.usage !== undefined),
    [false, false, false, true, false],
  );
});

test("enrichOutcomeFromSpan returns the same record when nothing changes and appends fields in order", () => {
  const existing = Object.freeze({ lane: "unknown", runId: "1", costUsd: 0 });
  assert.equal(enrichOutcomeFromSpan(existing, { lane: "unknown" }), existing);
  const enriched = enrichOutcomeFromSpan(existing, {
    lane: "code-review",
    costUsd: 2,
    models: ["m"],
    handoff: false,
    harness: "claude",
    entityKind: "pr",
    entityId: "7",
    usage: { input: 1 },
  });
  assert.equal(
    JSON.stringify(enriched),
    JSON.stringify({
      lane: "code-review",
      runId: "1",
      costUsd: 2,
      usage: { input: 1 },
      models: ["m"],
      harness: "claude",
      handoff: false,
      entityKind: "pr",
      entityId: "7",
    }),
  );
  assert.equal(Object.isFrozen(enriched), true);
});

test("each terminal status token ends a lifecycle event with its canonical outcome", () => {
  const expected = {
    pass: "success",
    passed: "success",
    success: "success",
    ok: "success",
    completed: "success",
    fail: "failure",
    failed: "failure",
    error: "failure",
    errored: "failure",
    failure: "failure",
    "handed-off": "failure",
    hold: "hold",
    timeout: "timeout",
    timed_out: "timeout",
    skip: "skip",
    skipped: "skip",
    cancelled: "cancellation",
    cancellation: "cancellation",
    canceled: "cancellation",
  };
  const read = (status: string) => normalizeLifecycleEventRecord({ status, stage: "work" });
  const actual = Object.keys(expected).map((status) => [status, read(status).outcome]);
  assert.deepEqual(Object.fromEntries(actual), expected);
  assert.equal(read("constructor").kind, "lifecycle-event");
  assert.equal(read("running").kind, "lifecycle-event");
  assert.equal(normalizeOutcomeToken("running"), "failure");
  assert.equal(normalizeOutcomeToken(undefined), "failure");
});

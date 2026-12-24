import assert from "node:assert/strict";
import { test } from "node:test";

import { resolveEntityFromRefs } from "./telemetry-entity.ts";
import { normalizeConsoleTelemetryRecord } from "./telemetry-normalizer.ts";
import { reconcileTelemetryEvents } from "./telemetry-reconciler.ts";
import { areReposCompatible, enrichOutcomeFromSpan } from "./telemetry-reconciler-merge.ts";
import {
  normalizeLifecycleEventRecord,
  normalizeOutcomeToken,
  normalizeRunResultRecord,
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

test("enrichOutcomeFromSpan treats an unknown lane the same in any letter case", () => {
  const enriched = enrichOutcomeFromSpan({ lane: "Unknown" }, { lane: "code-review" });
  assert.equal(enriched.lane, "code-review");
  const missing: Record<string, unknown> = {};
  assert.equal(enrichOutcomeFromSpan(missing, { lane: "Unknown" }), missing);
});

test("an outcome record keeps the amount of a nested cost object", () => {
  const normalized = normalizeConsoleTelemetryRecord({
    kind: "lane-outcome",
    cost: { amountUsd: 0.4, source: "cli-reported" },
  });
  assert.equal(normalized.costUsd, 0.4);
  assert.equal(normalized.costSource, "cli-reported");
});

test("a change reference is labeled as a pull request when the metadata names only another kind", () => {
  const entity = resolveEntityFromRefs({
    metaKind: "issue",
    changeRef: { id: "42" },
    workItemRef: null,
  });
  assert.deepEqual(entity, { entityKind: "pr", entityId: "42" });
});

test("a lifecycle event with an invalid traceparent carries no trace or span id", () => {
  const spanId = "b".repeat(16);
  const traceId = "a".repeat(32);
  const idsOf = (traceparent: string) => {
    const { traceId: trace, spanId: span } = normalizeLifecycleEventRecord({ traceparent });
    return [trace, span];
  };
  assert.deepEqual(idsOf(`00-${traceId}-${spanId}-01`), [traceId, spanId]);
  assert.deepEqual(idsOf(`00-${"0".repeat(32)}-${spanId}-01`), [undefined, undefined]);
  assert.deepEqual(idsOf(`00-${traceId}-${"0".repeat(16)}-01`), [undefined, undefined]);
  assert.deepEqual(idsOf(`ff-${traceId}-${spanId}-01`), [undefined, undefined]);
});

test("an eval result reads repo when repository is unknown and keeps a lone placeholder", () => {
  const result = { kind: "eval-result", suite: "s", recall: 0.1, precision: 0.2 };
  const read = (names: Record<string, unknown>) =>
    normalizeConsoleTelemetryRecord({ ...result, ...names }).repository;
  assert.equal(read({ repository: "unknown", repo: REPO }), REPO);
  assert.equal(read({ repository: "unknown" }), "unknown");
});

test("one outcome recorded twice merges when a copy names its repository only in repo", () => {
  const run = { ...outcome("1", 1, "code-review"), spanId: "b1", traceId: "t1", costUsd: 1 };
  for (const placeholder of ["unknown", ""]) {
    const copy = { ...run, repository: placeholder, repo: REPO };
    assert.equal(reconcileTelemetryEvents([copy, run]).length, 1);
    assert.equal(reconcileTelemetryEvents([copy, { ...run, repository: "acme/web" }]).length, 2);
  }
  const unnamed = { ...run, repository: "unknown", traceId: undefined };
  assert.equal(reconcileTelemetryEvents([unnamed, unnamed]).length, 1);
});

test("run results and lifecycle events read repo when repository is empty or unknown", () => {
  for (const repository of ["", "unknown"]) {
    const names = { repository, repo: REPO };
    assert.equal(normalizeRunResultRecord({ ...names, status: "success" }).repository, REPO);
    assert.equal(normalizeLifecycleEventRecord({ ...names, status: "success" }).repository, REPO);
  }
});

test("a span matches an outcome by the name in repo and replaces an unknown repository", () => {
  const unnamed = { repository: "unknown" };
  assert.equal(areReposCompatible({ ...unnamed, repo: "acme/web" }, { repository: REPO }), false);
  assert.equal(areReposCompatible(unnamed, { repository: REPO }), true);
  assert.equal(enrichOutcomeFromSpan(unnamed, { repository: REPO }).repository, REPO);
  assert.equal(enrichOutcomeFromSpan(unnamed, unnamed), unnamed);
});

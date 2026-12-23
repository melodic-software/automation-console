import assert from "node:assert/strict";
import { test } from "node:test";

import { enrichArtifactRecordsWithRunTiming } from "./artifact-timing.ts";
import { parseTelemetryArtifactZip } from "./artifact-zip-telemetry.ts";
import { buildTestZip } from "./test-zip.ts";

const COST_ATTR = { key: "automation.cost_usd", value: { doubleValue: 1.5 } };

function runAttrs(runId: string, attempt?: string) {
  return [
    { key: "cicd.pipeline.run.id", value: { stringValue: runId } },
    ...(attempt ? [{ key: "automation.run_attempt", value: { stringValue: attempt } }] : []),
  ];
}

function parseWithRollup(spanRecords: readonly unknown[]) {
  return parseTelemetryArtifactZip(
    buildTestZip([
      { name: "spans.jsonl", content: spanRecords.map((r) => JSON.stringify(r)).join("\n") },
      {
        name: "rollup.jsonl",
        content: JSON.stringify({ kind: "kpi-rollup", totalCostUsd: 1.5 }),
      },
    ]),
    { id: 1, name: "automation-otel-77-3" },
    "acme/app",
  );
}

test("rollup cost lands on the only span and leaves sibling nodes unchanged", () => {
  const emptyScope = { scope: { name: "empty" }, spans: [] };
  const span = { name: "work", attributes: runAttrs("77") };
  const { records, spanRunIds } = parseWithRollup([
    { resourceSpans: [{ scopeSpans: [] }] },
    { resourceSpans: [{ scopeSpans: [emptyScope, { spans: [span, null] }] }, "junk"] },
  ]);

  assert.deepEqual(records, [
    { resourceSpans: [{ scopeSpans: [] }] },
    {
      resourceSpans: [
        {
          scopeSpans: [
            emptyScope,
            { spans: [{ ...span, attributes: [...span.attributes, COST_ATTR] }, null] },
          ],
        },
        "junk",
      ],
    },
  ]);
  assert.ok(Object.isFrozen(records[1]));
  assert.deepEqual(spanRunIds, ["77:3"]);
});

test("rollup cost is not attributed when two records carry a span each", () => {
  const input = ["77", "78"].map((id) => ({
    resourceSpans: [{ scopeSpans: [{ spans: [{ attributes: runAttrs(id, "2") }] }] }],
  }));
  const { records, spanRunIds } = parseWithRollup(input);
  assert.deepEqual(records, input);
  assert.deepEqual(spanRunIds, ["77:2", "78:2"]);
});

test("span timing backfill rebuilds only the matched path and skips runs without execution time", () => {
  const timing = { startMs: 1_000, endMs: 5_000, durationMs: 4_000 };
  const timings = new Map([
    ["1:1", { ...timing, execStartMs: 2_000, execDurationMs: 3_000 }],
    ["2:1", { ...timing, execStartMs: null, execDurationMs: null }],
  ]);
  const matched = { name: "a", attributes: runAttrs("1") };
  const queuedOnly = { name: "b", attributes: runAttrs("2") };
  const sibling = { scopeSpans: [{ spans: [queuedOnly] }] };
  const rec = { resourceSpans: [{ scopeSpans: [{ spans: [matched, "junk"] }] }, sibling] };
  const untouched = { resourceSpans: [sibling] };

  const out = enrichArtifactRecordsWithRunTiming([rec, untouched], timings);

  assert.deepEqual(out[0], {
    resourceSpans: [
      {
        scopeSpans: [
          {
            spans: [
              { ...matched, startTimeUnixNano: "2000000000", endTimeUnixNano: "5000000000" },
              "junk",
            ],
          },
        ],
      },
      sibling,
    ],
  });
  const nextResources = out[0]?.resourceSpans;
  assert.ok(Array.isArray(nextResources));
  assert.equal(nextResources[1], sibling);
  assert.equal(out[1], untouched);
});

test("parseTelemetryArtifactZip backfills vcs.repository.name onto OTLP resourceSpans missing repo", () => {
  const otlp = {
    resourceSpans: [
      {
        resource: { attributes: [{ key: "service.name", value: { stringValue: "evals" } }] },
        scopeSpans: [
          {
            scope: { name: "evals" },
            spans: [
              { traceId: "a".repeat(32), spanId: "b".repeat(16), attributes: runAttrs("99") },
            ],
          },
        ],
      },
    ],
  };
  const { records } = parseTelemetryArtifactZip(
    buildTestZip([{ name: "otel.jsonl", content: JSON.stringify(otlp) }]),
    { id: 2, name: "automation-evals-99-1" },
    "acme/ci-workflows",
  );
  const resAttrs = (
    records[0]?.resourceSpans as { resource?: { attributes?: { key: string; value: unknown }[] } }[]
  )?.[0]?.resource?.attributes;
  assert.ok(
    resAttrs?.some(
      (a) =>
        a.key === "vcs.repository.name" &&
        (a.value as { stringValue?: string })?.stringValue === "acme/ci-workflows",
    ),
  );
});

test("dedupeAndMergeOutcomeRecords preserves harnessProblems and discloseLimits across merges", async () => {
  const { dedupeAndMergeOutcomeRecords } = await import("./outcome-dedupe.ts");
  const merged = dedupeAndMergeOutcomeRecords([
    {
      kind: "lane-outcome",
      repository: "acme/app",
      runId: "123",
      runAttempt: 1,
      lane: "code-review",
      spanId: "abcd1234abcd1234",
      harnessProblems: ["actions.lock classified as binary"],
      harnessProblemsCount: 1,
      discloseLimits: { maxTurns: true },
    },
    {
      kind: "lane-outcome",
      repository: "acme/app",
      runId: "123",
      runAttempt: 1,
      lane: "code-review",
      spanId: "abcd1234abcd1234",
      harnessProblems: [],
      harnessProblemsCount: 1,
    },
  ]);
  assert.equal(merged.length, 1);
  assert.deepEqual(merged[0]?.harnessProblems, ["actions.lock classified as binary"]);
  assert.equal(merged[0]?.harnessProblemsCount, 1);
  assert.deepEqual(merged[0]?.discloseLimits, { maxTurns: true });
});

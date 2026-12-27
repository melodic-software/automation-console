import assert from "node:assert/strict";
import { test } from "node:test";

import type { CachedArtifactEntry } from "./artifact-disk-cache.ts";
import { enrichArtifactRecordsWithRunTiming } from "./artifact-timing.ts";
import { parseTelemetryArtifactZip } from "./artifact-zip-telemetry.ts";
import { backfillCachedArtifactEntries } from "./telemetry-carry-forward.ts";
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

test("enrichArtifactRecordsWithRunTiming derives 0ms wrapper span duration from same-runId child spans and normalizes cicd.pipeline.task.run.result", () => {
  const zeroNs = String(BigInt(Date.parse("2026-12-22T10:00:00Z")) * 1_000_000n);
  const childStartNs = String(BigInt(Date.parse("2026-12-22T10:00:05Z")) * 1_000_000n);
  const childEndNs = String(BigInt(Date.parse("2026-12-22T10:00:50Z")) * 1_000_000n);
  const rec = {
    resourceSpans: [
      {
        scopeSpans: [
          {
            spans: [
              {
                spanId: "aaaa000000000001",
                name: "wrapper",
                startTimeUnixNano: zeroNs,
                endTimeUnixNano: zeroNs,
                attributes: [
                  ...runAttrs("4242", "1"),
                  { key: "cicd.pipeline.task.run.result", value: { stringValue: "pass" } },
                ],
              },
              {
                spanId: "aaaa000000000002",
                parentSpanId: "aaaa000000000001",
                name: "child",
                startTimeUnixNano: childStartNs,
                endTimeUnixNano: childEndNs,
                attributes: [
                  ...runAttrs("4242", "1"),
                  { key: "cicd.pipeline.task.run.result", value: { stringValue: "timed_out" } },
                ],
              },
            ],
          },
        ],
      },
    ],
  };

  const out = enrichArtifactRecordsWithRunTiming([rec], new Map());
  const spans = (
    out[0]?.resourceSpans as {
      scopeSpans: {
        spans: {
          spanId: string;
          startTimeUnixNano: string;
          endTimeUnixNano: string;
          attributes: { key: string; value: { stringValue?: string } }[];
        }[];
      }[];
    }[]
  )?.[0]?.scopeSpans?.[0]?.spans;
  assert.ok(spans);
  assert.equal(spans[0]?.startTimeUnixNano, childStartNs);
  assert.equal(spans[0]?.endTimeUnixNano, childEndNs);
  assert.equal(
    spans[0]?.attributes.find((a) => a.key === "cicd.pipeline.task.run.result")?.value.stringValue,
    "success",
  );
  assert.equal(
    spans[1]?.attributes.find((a) => a.key === "cicd.pipeline.task.run.result")?.value.stringValue,
    "timeout",
  );
});

test("artifact-timing leaves unknown or unrecognized cicd.pipeline.task.run.result untouched and cache backfill skips child-derived durations", () => {
  const zeroNs = String(BigInt(Date.parse("2026-12-22T10:00:00Z")) * 1_000_000n);
  const childStartNs = String(BigInt(Date.parse("2026-12-22T10:00:05Z")) * 1_000_000n);
  const childEndNs = String(BigInt(Date.parse("2026-12-22T10:00:25Z")) * 1_000_000n);
  const rec = {
    resourceSpans: [
      {
        scopeSpans: [
          {
            spans: [
              {
                spanId: "bbbb000000000001",
                name: "wrapper",
                startTimeUnixNano: zeroNs,
                endTimeUnixNano: zeroNs,
                attributes: [
                  ...runAttrs("5151", "1"),
                  { key: "cicd.pipeline.task.run.result", value: { stringValue: "unknown" } },
                ],
              },
              {
                spanId: "bbbb000000000002",
                parentSpanId: "bbbb000000000001",
                name: "child",
                startTimeUnixNano: childStartNs,
                endTimeUnixNano: childEndNs,
                attributes: [
                  ...runAttrs("5151", "1"),
                  { key: "cicd.pipeline.task.run.result", value: { stringValue: "in_progress" } },
                ],
              },
            ],
          },
        ],
      },
    ],
  };

  const out = enrichArtifactRecordsWithRunTiming([rec], new Map());
  const outSpans = (
    out[0]?.resourceSpans as {
      scopeSpans: {
        spans: {
          startTimeUnixNano: string;
          endTimeUnixNano: string;
          attributes: { key: string; value: { stringValue?: string } }[];
        }[];
      }[];
    }[]
  )?.[0]?.scopeSpans?.[0]?.spans;
  assert.equal(
    outSpans?.[0]?.attributes.find((a) => a.key === "cicd.pipeline.task.run.result")?.value
      .stringValue,
    "unknown",
  );
  assert.equal(
    outSpans?.[1]?.attributes.find((a) => a.key === "cicd.pipeline.task.run.result")?.value
      .stringValue,
    "in_progress",
  );

  const cached = new Map<number, CachedArtifactEntry>([
    [
      77,
      {
        id: 77,
        repository: "acme/app",
        cachedAtMs: 1,
        records: [rec],
        spanRunIds: ["5151:1"],
        laneOutcomeRunIds: [],
      },
    ],
  ]);
  backfillCachedArtifactEntries(
    [...cached.values()],
    new Map([["9999:1", { startMs: 1000, endMs: 2000, durationMs: 1000 }]]),
    (id, entry) => cached.set(id, entry),
  );
  const persistedBefore = (
    cached.get(77)?.records[0]?.resourceSpans as {
      scopeSpans: { spans: { startTimeUnixNano: string; endTimeUnixNano: string }[] }[];
    }[]
  )?.[0]?.scopeSpans?.[0]?.spans?.[0];
  assert.equal(persistedBefore?.startTimeUnixNano, zeroNs);
  assert.equal(persistedBefore?.endTimeUnixNano, zeroNs);

  const authStartMs = Date.parse("2026-12-22T10:00:00Z");
  const authEndMs = Date.parse("2026-12-22T10:02:00Z");
  backfillCachedArtifactEntries(
    [...cached.values()],
    new Map([["5151:1", { startMs: authStartMs, endMs: authEndMs, durationMs: 120_000 }]]),
    (id, entry) => cached.set(id, entry),
  );
  const persistedAfter = (
    cached.get(77)?.records[0]?.resourceSpans as {
      scopeSpans: { spans: { startTimeUnixNano: string; endTimeUnixNano: string }[] }[];
    }[]
  )?.[0]?.scopeSpans?.[0]?.spans?.[0];
  assert.equal(persistedAfter?.endTimeUnixNano, String(BigInt(authEndMs) * 1_000_000n));
});

test("enrichArtifactRecordsWithRunTiming does not backfill a childless 0ms root span from an unrelated sibling root in the same run", () => {
  const t0 = String(BigInt(Date.parse("2026-12-22T10:00:00Z")) * 1_000_000n);
  const t1 = String(BigInt(Date.parse("2026-12-22T10:00:30Z")) * 1_000_000n);
  const rec = {
    resourceSpans: [
      {
        scopeSpans: [
          {
            spans: [
              {
                spanId: "cccc000000000001",
                name: "root-zero",
                startTimeUnixNano: t0,
                endTimeUnixNano: t0,
                attributes: runAttrs("6161", "1"),
              },
              {
                spanId: "cccc000000000002",
                name: "root-positive",
                startTimeUnixNano: t0,
                endTimeUnixNano: t1,
                attributes: runAttrs("6161", "1"),
              },
            ],
          },
        ],
      },
    ],
  };
  const out = enrichArtifactRecordsWithRunTiming(
    [
      rec,
      {
        kind: "lane-outcome",
        repository: "acme/app",
        runId: "6161",
        runAttempt: 1,
        lane: "checks",
        spanId: "cccc000000000001",
        durationMs: 0,
      },
    ],
    new Map(),
  );
  const spans = (
    out[0]?.resourceSpans as {
      scopeSpans: { spans: { startTimeUnixNano: string; endTimeUnixNano: string }[] }[];
    }[]
  )?.[0]?.scopeSpans?.[0]?.spans;
  assert.equal(spans?.[0]?.startTimeUnixNano, t0);
  assert.equal(spans?.[0]?.endTimeUnixNano, t0);
  assert.equal(spans?.[1]?.endTimeUnixNano, t1);
  assert.equal(out[1]?.durationMs, 0);
});

test("parseTelemetryArtifactZip deduplicates identical lane-outcomes across telemetry.jsonl and lifecycle-event.v1.jsonl and backfills rollup cost", () => {
  const traceId = "a".repeat(32);
  const spanId = "b".repeat(16);
  const recordedAt = "2026-12-26T12:00:00.000Z";
  const laneOutcome = {
    schemaVersion: 1,
    repository: "acme/app",
    traceId,
    spanId,
    runAttempt: 1,
    lane: "code-review",
    stage: "code-review",
    legId: "p01-primary",
    shardId: "p01-primary",
    entityKind: "pr",
    entityId: "42",
    recordedAt,
    runId: "9001",
    kind: "lane-outcome",
    outcome: "success",
  };
  const lifecycleEvent = {
    schemaVersion: 1,
    eventId: "evt-9001",
    eventType: "stage.completed",
    timestamp: recordedAt,
    traceparent: `00-${traceId}-${spanId}-01`,
    repository: "acme/app",
    stage: "code-review",
    status: "success",
    changeRef: { kind: "pr", number: 42 },
    runRef: { id: "9001", attempt: 1 },
    deepLinks: { runUrl: "https://github.com/acme/app/actions/runs/9001" },
    dispatchMetadata: { lane: "code-review", legId: "p01-primary", shardId: "p01-primary" },
  };

  const { records, laneOutcomeRunIds } = parseTelemetryArtifactZip(
    buildTestZip([
      {
        name: "telemetry.jsonl",
        content: [
          JSON.stringify(laneOutcome),
          JSON.stringify({
            resourceSpans: [
              { scopeSpans: [{ spans: [{ traceId, spanId, attributes: runAttrs("9001", "1") }] }] },
            ],
          }),
        ].join("\n"),
      },
      { name: "lifecycle-event.v1.jsonl", content: JSON.stringify(lifecycleEvent) },
      { name: "rollup.jsonl", content: JSON.stringify({ kind: "kpi-rollup", totalCostUsd: 0.75 }) },
    ]),
    { id: 99, name: "automation-otel-code-review-9001-1" },
    "acme/app",
  );

  const outcomes = records.filter((rec) => rec.kind === "lane-outcome");
  assert.equal(outcomes.length, 1);
  assert.equal(outcomes[0]?.costUsd, 0.75);
  assert.deepEqual(laneOutcomeRunIds, ["9001:1"]);
});

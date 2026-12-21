import assert from "node:assert/strict";
import { test } from "node:test";

import {
  buildAutomationSpanAttributes,
  buildOtlpSpanRecord,
  deriveTraceContext,
} from "../../shared/contracts/index.ts";
import { buildConsoleOutcomeEvent } from "../../shared/telemetry-events.ts";
import { queryTraces, renderTraceOutput } from "./index.ts";

function makeReviewSpanAttrs(runId: string) {
  return buildAutomationSpanAttributes({
    capability: "pull-request-review",
    stage: "code-review",
    harness: "claude-code",
    provider: "anthropic",
    workType: "review",
    capabilityTier: "balanced",
    routingEnforcement: "catalog-enforced",
    stopReason: "completed",
    status: "pass",
    runId,
    model: "claude-sonnet-4-6",
    turnsUsed: 1,
    durationMs: 1000,
    inputTokens: 100,
    outputTokens: 20,
  });
}

test("trace slice correlates OTLP spans and lane-outcome records across stages", () => {
  const root = deriveTraceContext({
    stage: "intake",
    runId: "101",
    runAttempt: 1,
  });
  const child = deriveTraceContext({
    stage: "pr-pipeline",
    runId: "102",
    runAttempt: 1,
  });

  const otlpSpan = buildOtlpSpanRecord({
    traceparent: root.traceparent,
    spanName: "automation.intake",
    startTimeUnixNano: "1700000000000000000",
    endTimeUnixNano: "1700000005000000000",
    statusCode: "OK",
    attributes: {
      ...buildAutomationSpanAttributes({
        capability: "work-triage",
        stage: "intake",
        harness: "claude-code",
        provider: "anthropic",
        workType: "triage",
        capabilityTier: "balanced",
        routingEnforcement: "catalog-enforced",
        stopReason: "completed",
        status: "pass",
        runId: "101",
        model: "claude-sonnet-4-6",
        turnsUsed: 1,
        durationMs: 5000,
        inputTokens: 100,
        outputTokens: 20,
      }),
      "automation.entity.kind": "issue",
      "automation.entity.id": "1333",
    },
  });
  const outcomeEvent = buildConsoleOutcomeEvent({
    lane: "code-review",
    stage: "pr-pipeline",
    outcome: "success",
    traceId: root.traceId,
    spanId: child.spanId,
    parentSpanId: root.spanId,
    entityKind: "pr",
    entityId: 99,
    durationMs: 2500,
    recordedAt: "2026-12-03T12:05:00Z",
  });

  const report = queryTraces([otlpSpan, outcomeEvent], {
    traceId: root.traceId,
    observedAt: "2026-12-03T12:10:00Z",
  });
  assert.equal(report.traces.length, 1);
  assert.equal(report.traces[0]?.spanCount, 2);
  assert.equal(report.traces[0]?.spans[0]?.parentSpanId, null);
  assert.equal(report.traces[0]?.spans[1]?.parentSpanId, root.spanId);

  const byPr = queryTraces([otlpSpan, outcomeEvent], {
    entityKind: "pr",
    entityId: 99,
  });
  assert.equal(byPr.traces.length, 1);

  const json = JSON.parse(renderTraceOutput(report, { ndjson: true })) as {
    readonly kind: string;
  };
  assert.equal(json.kind, "trace");

  const pretty = renderTraceOutput(report, { pretty: true });
  assert.match(pretty, /Correlated OTel Traces/u);
  assert.match(pretty, /lane-outcome\.code-review/u);
});

test("queryTraces deduplicates OTLP resourceSpans and lane-outcome records sharing (traceId, spanId) so durations never double", () => {
  const ctxA = deriveTraceContext({
    stage: "code-review",
    runId: "9001",
    runAttempt: 1,
  });
  const ctxB = deriveTraceContext({
    stage: "code-review",
    runId: "9002",
    runAttempt: 1,
  });

  const makePair = (
    ctx: typeof ctxA,
    runId: number,
    prNum: number,
    durationMs: number,
    startMs: number,
  ) => [
    buildOtlpSpanRecord({
      traceparent: ctx.traceparent,
      spanName: "automation.code-review.pull-request-review",
      startTimeUnixNano: String(BigInt(startMs) * 1_000_000n),
      endTimeUnixNano: String(BigInt(startMs + durationMs) * 1_000_000n),
      statusCode: "OK",
      attributes: {
        ...makeReviewSpanAttrs(String(runId)),
        "automation.entity.kind": "pr",
        "automation.entity.id": String(prNum),
      },
    }),
    buildConsoleOutcomeEvent({
      lane: "pull-request-review",
      stage: "code-review",
      outcome: "success",
      traceId: ctx.traceId,
      spanId: ctx.spanId,
      runId,
      entityKind: "pr",
      entityId: prNum,
      durationMs,
      recordedAt: new Date(startMs + durationMs).toISOString(),
    }),
  ];

  const records = [
    ...makePair(ctxA, 9001, 501, 98_000, Date.parse("2026-12-10T10:00:00Z")),
    ...makePair(ctxB, 9002, 502, 41_000, Date.parse("2026-12-10T10:05:00Z")),
  ];

  const report = queryTraces(records, { observedAt: "2026-12-10T10:10:00Z" });
  assert.equal(report.traces.length, 2);
  const allSpans = report.traces.flatMap((t) => t.spans);
  assert.equal(
    allSpans.length,
    2,
    "expected 1 deduplicated span per (traceId, spanId), not paired duplicates",
  );
  const durations = allSpans.map((s) => s.durationMs).sort((a, b) => (b ?? 0) - (a ?? 0));
  assert.deepEqual(durations, [98_000, 41_000]);
  assert.equal(allSpans[0]?.name, "automation.code-review.pull-request-review");
});

test("queryTraces merges missing duration or metadata across OTLP span and lane-outcome regardless of record order", () => {
  const ctx = deriveTraceContext({
    stage: "code-review",
    runId: "9101",
    runAttempt: 1,
  });
  const startMs = Date.parse("2026-12-10T11:00:00Z");
  const zeroOtlp = buildOtlpSpanRecord({
    traceparent: ctx.traceparent,
    spanName: "automation.code-review.pull-request-review",
    startTimeUnixNano: String(BigInt(startMs) * 1_000_000n),
    endTimeUnixNano: String(BigInt(startMs) * 1_000_000n),
    statusCode: "OK",
    attributes: makeReviewSpanAttrs("9101"),
  });
  const richOutcome = buildConsoleOutcomeEvent({
    lane: "pull-request-review",
    stage: "code-review",
    outcome: "success",
    traceId: ctx.traceId,
    spanId: ctx.spanId,
    runId: 9101,
    entityKind: "pr",
    entityId: 601,
    durationMs: 73_000,
    recordedAt: "2026-12-10T11:01:13Z",
  });

  for (const ordered of [
    [zeroOtlp, richOutcome],
    [richOutcome, zeroOtlp],
  ]) {
    const report = queryTraces(ordered, { observedAt: "2026-12-10T11:05:00Z" });
    assert.equal(report.traces.length, 1);
    assert.equal(report.traces[0]?.spanCount, 1);
    const sp = report.traces[0]?.spans[0];
    assert.equal(sp?.name, "automation.code-review.pull-request-review");
    assert.equal(sp?.durationMs, 73_000);
    assert.equal(sp?.entityKind, "pr");
    assert.equal(sp?.entityId, "601");
  }
});

test("queryTraces skips malformed non-integer span nanosecond timestamps without throwing", () => {
  const report = queryTraces(
    [
      {
        resourceSpans: [
          {
            scopeSpans: [
              {
                spans: [
                  {
                    traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
                    spanId: "00f067aa012902b7",
                    name: "automation.work",
                    startTimeUnixNano: "1.7e18",
                    endTimeUnixNano: "not-a-number",
                    status: { code: 1 },
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
    { observedAt: "2026-12-16T01:00:00Z" },
  );
  assert.equal(report.traces.length, 1);
  assert.equal(report.traces[0]?.spans[0]?.durationMs, null);

  const numericAndOversized = queryTraces(
    [
      {
        resourceSpans: [
          {
            scopeSpans: [
              {
                spans: [
                  {
                    traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
                    spanId: "00f067aa012902b8",
                    name: "automation.num",
                    startTimeUnixNano: 1_700_000_000_000_000_000,
                    endTimeUnixNano: 1_700_000_002_000_000_000,
                    status: { code: 1 },
                  },
                  {
                    traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
                    spanId: "00f067aa012902b9",
                    name: "automation.huge",
                    startTimeUnixNano: "9999999999999999999999999",
                    endTimeUnixNano: "9999999999999999999999999",
                    status: { code: 1 },
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
    { observedAt: "2026-12-16T01:00:00Z" },
  );
  assert.equal(numericAndOversized.traces[0]?.spans.length, 2);
  const numSpan = numericAndOversized.traces[0]?.spans.find((s) => s.spanId === "00f067aa012902b8");
  assert.equal(numSpan?.durationMs, 2000);
  const hugeSpan = numericAndOversized.traces[0]?.spans.find(
    (s) => s.spanId === "00f067aa012902b9",
  );
  assert.equal(hugeSpan?.recordedAt, "");
});

test("queryTraces preserves repository attribution on canonical lifecycle events and OTLP spans", () => {
  const traceId = "7bf92f3577b34da6a3ce929d0e0e4736";
  const spanId = "10f067aa012902b7";
  const report = queryTraces(
    [
      {
        schemaVersion: 1,
        eventId: "lc-1",
        eventType: "stage.completed",
        timestamp: "2026-12-16T02:00:00Z",
        repository: "acme/app",
        stage: "work",
        status: "completed",
        traceparent: `00-${traceId}-${spanId}-01`,
        runRef: { id: "run-lc-1", runner: "github-actions", attempt: 1 },
        changeRef: { kind: "pull-request", id: "42" },
        dispatchMetadata: {
          capability: "work-implementation",
          outcome: "success",
        },
      },
      {
        kind: "lane-outcome",
        repository: "acme/cli",
        stage: "checks",
        lane: "checks",
        outcome: "success",
        traceId: "9bf92f3577b34da6a3ce929d0e0e4736",
        spanId: "30f067aa012902b7",
        entityKind: "pr",
        entityId: "7",
        durationMs: 4200,
        recordedAt: "2026-12-16T02:01:00Z",
      },
      {
        resourceSpans: [
          {
            resource: {
              attributes: [
                {
                  key: "automation.repository",
                  value: { stringValue: "acme/other" },
                },
              ],
            },
            scopeSpans: [
              {
                spans: [
                  {
                    traceId: "8bf92f3577b34da6a3ce929d0e0e4736",
                    spanId: "20f067aa012902b8",
                    name: "automation.review.agent",
                    startTimeUnixNano: "1700000000000000000",
                    endTimeUnixNano: "1700000005000000000",
                    status: { code: 1 },
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
    { observedAt: "2026-12-16T02:05:00Z" },
  );

  const lcTrace = report.traces.find((t) => t.traceId === traceId);
  assert.equal(lcTrace?.spans[0]?.repository, "acme/app");
  const loTrace = report.traces.find((t) => t.traceId === "9bf92f3577b34da6a3ce929d0e0e4736");
  assert.equal(loTrace?.spans[0]?.repository, "acme/cli");
  const otlpTrace = report.traces.find((t) => t.traceId === "8bf92f3577b34da6a3ce929d0e0e4736");
  assert.equal(otlpTrace?.spans[0]?.repository, "acme/other");
});

test("queryTraces preserves runId across merged spans and reads automation.lane + automation.duration_ms", () => {
  const traceId = "4bf92f3577b34da6a3ce929d0e0e4799";
  const spanId = "00f067aa01290299";
  const report = queryTraces(
    [
      {
        resourceSpans: [
          {
            resource: { attributes: [] },
            scopeSpans: [
              {
                spans: [
                  {
                    traceId,
                    spanId,
                    name: "automation.work",
                    status: { code: 1 },
                    attributes: [
                      { key: "automation.stage", value: { stringValue: "work" } },
                      { key: "automation.lane", value: { stringValue: "work-implementation" } },
                      { key: "automation.duration_ms", value: { intValue: 4500 } },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
      {
        kind: "lane-outcome",
        traceId,
        spanId,
        runId: 8842,
        stage: "work",
        lane: "work-implementation",
        outcome: "success",
        recordedAt: "2026-12-16T03:00:00Z",
      },
    ],
    { observedAt: "2026-12-16T03:05:00Z" },
  );
  const sp = report.traces[0]?.spans[0];
  assert.equal(sp?.lane, "work-implementation");
  assert.equal(sp?.durationMs, 4500);
  assert.equal(sp?.runId, "8842");
});

test("queryTraces requires entityKind and entityId to match on the same span when both are specified", () => {
  const traceId = "5bf92f3577b34da6a3ce929d0e0e4701";
  const records = [
    buildConsoleOutcomeEvent({
      lane: "work-triage",
      stage: "intake",
      outcome: "success",
      traceId,
      spanId: "11f067aa01290201",
      entityKind: "issue",
      entityId: 42,
      durationMs: 1000,
      recordedAt: "2026-12-21T10:00:00Z",
    }),
    buildConsoleOutcomeEvent({
      lane: "pull-request-review",
      stage: "pr-pipeline",
      outcome: "success",
      traceId,
      spanId: "11f067aa01290202",
      parentSpanId: "11f067aa01290201",
      entityKind: "pr",
      entityId: 99,
      durationMs: 2000,
      recordedAt: "2026-12-21T10:01:00Z",
    }),
  ];

  assert.equal(queryTraces(records, { entityKind: "pr", entityId: 42 }).traces.length, 0);
  assert.equal(queryTraces(records, { entityKind: "issue", entityId: 99 }).traces.length, 0);
  assert.equal(queryTraces(records, { entityKind: "issue", entityId: 42 }).traces.length, 1);
  assert.equal(queryTraces(records, { entityKind: "pr", entityId: 99 }).traces.length, 1);
  assert.equal(queryTraces(records, { entityKind: "pr" }).traces.length, 1);
  assert.equal(queryTraces(records, { entityId: 42 }).traces.length, 1);
});

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  buildAutomationSpanAttributes,
  buildOtlpSpanRecord,
  deriveTraceContext,
} from "../src/shared/contracts/index.ts";
import { computeKpiRollup } from "../src/shared/kpi-rollup.ts";
import { normalizeConsoleTelemetryRecord } from "../src/shared/telemetry-normalizer.ts";
import { reconcileTelemetryEvents } from "../src/shared/telemetry-reconciler.ts";
import { parseTelemetryArtifactZip } from "../src/slices/daemon/index.ts";
import { buildTestZip } from "../src/slices/daemon/test-zip.ts";

function otlpStr(key: string, value: string) {
  return { key, value: { stringValue: value } };
}

function otlpInt(key: string, value: number) {
  return { key, value: { intValue: String(value) } };
}

function otlpDouble(key: string, value: number) {
  return { key, value: { doubleValue: value } };
}

function buildRawOtlpRecord(params: {
  readonly traceId: string;
  readonly spanId: string;
  readonly name?: string;
  readonly startMs?: number;
  readonly endMs?: number;
  readonly statusCode?: number;
  readonly resourceAttrs?: readonly Record<string, unknown>[];
  readonly spanAttrs: readonly Record<string, unknown>[];
}): Record<string, unknown> {
  const startMs = params.startMs ?? Date.parse("2026-12-18T10:00:00Z");
  const endMs = params.endMs ?? Date.parse("2026-12-18T10:02:00Z");
  return {
    resourceSpans: [
      {
        resource: {
          attributes: params.resourceAttrs ?? [otlpStr("service.name", "ci-workflows")],
        },
        scopeSpans: [
          {
            scope: { name: "ci-workflows", version: "1.0.0" },
            spans: [
              {
                traceId: params.traceId,
                spanId: params.spanId,
                name: params.name ?? "automation.work",
                kind: 3,
                startTimeUnixNano: String(BigInt(startMs) * 1_000_000n),
                endTimeUnixNano: String(BigInt(endMs) * 1_000_000n),
                attributes: params.spanAttrs,
                status: { code: params.statusCode ?? 1 },
              },
            ],
          },
        ],
      },
    ],
  };
}

test("lifecycle-event with usage, costUsd, turns, maxTurns, models, and credential in dispatchMetadata rolls up into automation KPI breakdowns", () => {
  const ctx = deriveTraceContext({ stage: "work", runId: "9801", runAttempt: 1 });
  const lifecycleEvent = {
    schemaVersion: 1,
    eventId: "lc-work-9801",
    eventType: "stage.failed",
    timestamp: "2026-12-18T10:05:00Z",
    traceparent: ctx.traceparent,
    repository: "acme/service",
    stage: "work",
    status: "failed",
    runRef: {
      id: "9801",
      url: "https://github.com/acme/service/actions/runs/9801",
      runner: "ubuntu-24.04",
      attempt: 1,
    },
    dispatchMetadata: {
      capability: "work-implementation",
      usage: {
        inputTokens: 18_000,
        outputTokens: 4_500,
        cacheReadTokens: 12_000,
        cacheCreationTokens: 3_200,
      },
      costUsd: 0.64,
      turns: 25,
      maxTurns: 25,
      stopReason: "max-turns",
      failureClass: "max-turns",
      models: ["claude-sonnet-4-6"],
      credential: "CLAUDE_WORK_OAUTH_TOKEN",
    },
  };

  const normalized = normalizeConsoleTelemetryRecord(lifecycleEvent);
  assert.equal(normalized.kind, "lane-outcome");
  assert.deepEqual(normalized.usage, {
    input: 18_000,
    output: 4_500,
    cacheRead: 12_000,
    cacheCreation: 3_200,
  });
  assert.equal(normalized.costUsd, 0.64);
  assert.equal(normalized.turns, 25);
  assert.equal(normalized.maxTurns, 25);
  assert.deepEqual(normalized.models, ["claude-sonnet-4-6"]);
  assert.equal(normalized.credential, "CLAUDE_WORK_OAUTH_TOKEN");

  const rollup = computeKpiRollup([lifecycleEvent], {
    generatedAt: "2026-12-18T10:10:00Z",
  });

  assert.equal(rollup.workflowSkipRepeat.totalRuns, 1);
  assert.equal(rollup.tokenUsage.totalInputTokens, 18_000);
  assert.equal(rollup.tokenUsage.totalOutputTokens, 4_500);
  assert.equal(rollup.tokenUsage.totalCacheReadTokens, 12_000);
  assert.equal(rollup.tokenUsage.totalCacheCreationTokens, 3_200);
  assert.equal(rollup.tokenUsage.totalCostUsd, 0.64);
  assert.equal(rollup.spendByCategory.automation.runs, 1);
  assert.equal(rollup.spendByCategory.automation.costUsd, 0.64);
  assert.equal(rollup.spendByCategory.automation.inputTokens, 18_000);
  assert.equal(rollup.spendByCategory.automation.outputTokens, 4_500);
  assert.equal(rollup.spendByCategory.automation.cacheReadTokens, 12_000);
  assert.equal(rollup.spendByCategory.automation.cacheCreationTokens, 3_200);

  const lane = rollup.spendByLane.find((entry) => entry.lane === "work-implementation");
  assert.ok(lane);
  assert.equal(lane.category, "automation");
  assert.equal(lane.runs, 1);
  assert.equal(lane.failedRuns, 1);
  assert.equal(lane.maxTurnsCount, 1);
  assert.equal(lane.costUsd, 0.64);
  assert.equal(lane.inputTokens, 18_000);
  assert.equal(lane.outputTokens, 4_500);
  assert.equal(lane.cacheReadTokens, 12_000);
  assert.equal(lane.cacheCreationTokens, 3_200);

  assert.deepEqual(rollup.spendByModel["claude-sonnet-4-6"], { costUsd: 0.64, runs: 1 });
  assert.deepEqual(rollup.spendByCredential.CLAUDE_WORK_OAUTH_TOKEN, {
    costUsd: 0.64,
    runs: 1,
    handoffs: 0,
  });
  assert.equal(rollup.wasteSummary.maxTurnsCount, 1);
  assert.equal(rollup.wasteSummary.maxTurnsCostUsd, 0.64);
});

test("paired OTLP resourceSpans and metric-less lifecycle-event sharing (traceId, spanId) enrich metrics without double-counting runs in either order", () => {
  const ctx = deriveTraceContext({ stage: "pr-pipeline", runId: "9810", runAttempt: 1 });
  const otlpRecord = buildRawOtlpRecord({
    traceId: ctx.traceId,
    spanId: ctx.spanId,
    name: "automation.pr-pipeline.review",
    spanAttrs: [
      otlpStr("automation.lane", "pull-request-review"),
      otlpStr("automation.stage", "pr-pipeline"),
      otlpStr("automation.run_id", "9810"),
      otlpInt("automation.run_attempt", 1),
      otlpStr("automation.status", "pass"),
      otlpStr("gen_ai.request.model", "claude-opus-4-6"),
      otlpStr("automation.credential_ref", "CLAUDE_REVIEW_KEY"),
      otlpInt("gen_ai.usage.input_tokens", 22_000),
      otlpInt("gen_ai.usage.output_tokens", 5_500),
      otlpInt("gen_ai.usage.cache_read_input_tokens", 14_000),
      otlpInt("gen_ai.usage.cache_creation_input_tokens", 2_500),
      otlpInt("automation.turns_used", 7),
      otlpInt("automation.max_turns", 20),
      otlpDouble("automation.cost_usd", 1.15),
    ],
  });
  const lifecycleEvent = {
    schemaVersion: 1,
    eventId: "lc-review-9810",
    eventType: "stage.completed",
    timestamp: "2026-12-18T10:02:00Z",
    traceparent: ctx.traceparent,
    repository: "acme/service",
    stage: "pr-pipeline",
    status: "completed",
    runRef: {
      id: "9810",
      url: "https://github.com/acme/service/actions/runs/9810",
      runner: "ubuntu-24.04",
      attempt: 1,
    },
    dispatchMetadata: { capability: "pull-request-review" },
  };

  for (const [label, records] of [
    ["otlp before lifecycle", [otlpRecord, lifecycleEvent]],
    ["lifecycle before otlp", [lifecycleEvent, otlpRecord]],
  ] as const) {
    const rollup = computeKpiRollup(records, { generatedAt: "2026-12-18T10:10:00Z" });
    assert.equal(rollup.workflowSkipRepeat.totalRuns, 1, label);
    assert.equal(rollup.workflowSkipRepeat.repeatRuns, 0, label);
    assert.equal(rollup.tokenUsage.totalInputTokens, 22_000, label);
    assert.equal(rollup.tokenUsage.totalOutputTokens, 5_500, label);
    assert.equal(rollup.tokenUsage.totalCacheReadTokens, 14_000, label);
    assert.equal(rollup.tokenUsage.totalCacheCreationTokens, 2_500, label);
    assert.equal(rollup.tokenUsage.totalCostUsd, 1.15, label);
    assert.equal(rollup.spendByCategory.automation.runs, 1, label);
    assert.equal(rollup.spendByCategory.automation.costUsd, 1.15, label);
    assert.equal(rollup.spendByLane.length, 1, label);
    assert.equal(rollup.spendByLane[0]?.lane, "pull-request-review", label);
    assert.equal(rollup.spendByLane[0]?.runs, 1, label);
    assert.equal(rollup.spendByLane[0]?.costUsd, 1.15, label);
    assert.deepEqual(rollup.spendByModel["claude-opus-4-6"], { costUsd: 1.15, runs: 1 }, label);
    assert.deepEqual(
      rollup.spendByCredential.CLAUDE_REVIEW_KEY,
      { costUsd: 1.15, runs: 1, handoffs: 0 },
      label,
    );
  }
});

test("paired OTLP resourceSpans and metric-less lifecycle-event sharing (runId, lane) with distinct spanIds enrich without double-counting runs", () => {
  const spanCtx = deriveTraceContext({ stage: "dossier", runId: "9820-span", runAttempt: 1 });
  const lcCtx = deriveTraceContext({ stage: "dossier", runId: "9820-lc", runAttempt: 1 });
  const otlpRecord = buildRawOtlpRecord({
    traceId: spanCtx.traceId,
    spanId: spanCtx.spanId,
    name: "automation.dossier.explore",
    spanAttrs: [
      otlpStr("automation.capability", "explore"),
      otlpStr("automation.stage", "dossier"),
      otlpStr("automation.run_id", "9820"),
      otlpInt("automation.run_attempt", 1),
      otlpStr("automation.status", "fail"),
      otlpStr("automation.stop_reason", "max-turns"),
      otlpStr("gen_ai.request.model", "claude-sonnet-4-6"),
      otlpStr("automation.credential_ref", "CLAUDE_DOSSIER_KEY"),
      otlpInt("gen_ai.usage.input_tokens", 9_000),
      otlpInt("gen_ai.usage.output_tokens", 2_000),
      otlpInt("gen_ai.usage.cache_read_input_tokens", 4_000),
      otlpInt("gen_ai.usage.cache_creation_input_tokens", 1_000),
      otlpInt("automation.turns_used", 20),
      otlpInt("automation.max_turns", 20),
      otlpDouble("automation.cost_usd", 0.35),
    ],
  });
  const lifecycleEvent = {
    schemaVersion: 1,
    eventId: "lc-dossier-9820",
    eventType: "stage.failed",
    timestamp: "2026-12-18T10:02:00Z",
    traceparent: lcCtx.traceparent,
    repository: "acme/service",
    stage: "dossier",
    status: "failed",
    runRef: {
      id: "9820",
      url: "https://github.com/acme/service/actions/runs/9820",
      runner: "ubuntu-24.04",
      attempt: 1,
    },
    dispatchMetadata: { capability: "explore" },
  };

  const rollup = computeKpiRollup([otlpRecord, lifecycleEvent], {
    generatedAt: "2026-12-18T10:10:00Z",
  });
  assert.equal(rollup.workflowSkipRepeat.totalRuns, 1);
  assert.equal(rollup.workflowSkipRepeat.repeatRuns, 0);
  assert.equal(rollup.tokenUsage.totalInputTokens, 9_000);
  assert.equal(rollup.tokenUsage.totalOutputTokens, 2_000);
  assert.equal(rollup.tokenUsage.totalCacheReadTokens, 4_000);
  assert.equal(rollup.tokenUsage.totalCacheCreationTokens, 1_000);
  assert.equal(rollup.tokenUsage.totalCostUsd, 0.35);
  assert.equal(rollup.spendByCategory.automation.runs, 1);
  assert.equal(rollup.spendByLane.length, 1);
  assert.equal(rollup.spendByLane[0]?.lane, "explore");
  assert.equal(rollup.spendByLane[0]?.runs, 1);
  assert.equal(rollup.spendByLane[0]?.maxTurnsCount, 1);
  assert.deepEqual(rollup.spendByModel["claude-sonnet-4-6"], { costUsd: 0.35, runs: 1 });
  assert.deepEqual(rollup.spendByCredential.CLAUDE_DOSSIER_KEY, {
    costUsd: 0.35,
    runs: 1,
    handoffs: 0,
  });
  assert.equal(rollup.wasteSummary.maxTurnsCount, 1);
  assert.equal(rollup.wasteSummary.maxTurnsCostUsd, 0.35);
  assert.deepEqual(rollup.wasteSummary.maxTurnsByRepo, {
    "acme/service": { count: 1, costUsd: 0.35 },
  });
});

test("standalone OTLP resourceSpans with gen_ai.usage.* attributes rolls up tokens, cost, model, credential, and strips secrets", () => {
  const ctx = deriveTraceContext({ stage: "unblock", runId: "9830", runAttempt: 1 });
  const standalone = buildRawOtlpRecord({
    traceId: ctx.traceId,
    spanId: ctx.spanId,
    name: "automation.unblock",
    resourceAttrs: [
      otlpStr("service.name", "ci-workflows"),
      otlpStr("automation.repository", "acme/service"),
    ],
    spanAttrs: [
      otlpStr("automation.lane", "unblock-pull-request"),
      otlpStr("automation.stage", "unblock"),
      otlpStr("automation.run_id", "9830"),
      otlpInt("automation.run_attempt", 1),
      otlpStr("automation.status", "pass"),
      otlpStr("gen_ai.request.model", "claude-sonnet-4-6"),
      otlpStr("automation.credential_ref", "CLAUDE_UNBLOCK_KEY"),
      otlpInt("gen_ai.usage.input_tokens", 11_000),
      otlpInt("gen_ai.usage.output_tokens", 2_400),
      otlpInt("gen_ai.usage.cache_read_input_tokens", 6_000),
      otlpInt("gen_ai.usage.cache_creation_input_tokens", 1_500),
      otlpInt("automation.turns_used", 5),
      otlpInt("automation.max_turns", 30),
      otlpDouble("automation.cost_usd", 0.28),
    ],
  });

  const leakedCtx = deriveTraceContext({ stage: "work", runId: "9831", runAttempt: 1 });
  const leakedCredSpan = buildRawOtlpRecord({
    traceId: leakedCtx.traceId,
    spanId: leakedCtx.spanId,
    spanAttrs: [
      otlpStr("automation.lane", "work-implementation"),
      otlpStr("automation.stage", "work"),
      otlpStr("automation.run_id", "9831"),
      otlpStr("gen_ai.request.model", "unknown"),
      otlpStr("automation.credential_ref", "sk-ant-api03-leaked-secret-value"),
      otlpInt("gen_ai.usage.input_tokens", 500),
      otlpInt("gen_ai.usage.output_tokens", 100),
    ],
  });

  const rollup = computeKpiRollup([standalone, leakedCredSpan], {
    generatedAt: "2026-12-18T10:10:00Z",
  });
  assert.equal(rollup.workflowSkipRepeat.totalRuns, 2);
  assert.equal(rollup.tokenUsage.totalInputTokens, 11_500);
  assert.equal(rollup.tokenUsage.totalOutputTokens, 2_500);
  assert.equal(rollup.tokenUsage.totalCacheReadTokens, 6_000);
  assert.equal(rollup.tokenUsage.totalCacheCreationTokens, 1_500);
  assert.equal(rollup.tokenUsage.totalCostUsd, 0.28);
  assert.equal(rollup.spendByCategory.automation.runs, 2);
  assert.deepEqual(rollup.spendByModel, {
    "claude-sonnet-4-6": { costUsd: 0.28, runs: 1 },
  });
  assert.deepEqual(rollup.spendByCredential, {
    CLAUDE_UNBLOCK_KEY: { costUsd: 0.28, runs: 1, handoffs: 0 },
    unattributed: { costUsd: 0, runs: 1, handoffs: 0 },
  });
});

test("a trace with both model fields counts under the model that answered, and an older trace under the requested one", () => {
  const span = (runId: string, modelAttrs: readonly Record<string, unknown>[]) => {
    const ctx = deriveTraceContext({ stage: "work", runId, runAttempt: 1 });
    return buildRawOtlpRecord({
      traceId: ctx.traceId,
      spanId: ctx.spanId,
      spanAttrs: [
        otlpStr("automation.lane", "work-implementation"),
        otlpStr("automation.stage", "work"),
        otlpStr("automation.run_id", runId),
        ...modelAttrs,
        otlpDouble("automation.cost_usd", 0.5),
      ],
    });
  };
  const rollup = computeKpiRollup(
    [
      span("9835", [
        otlpStr("gen_ai.request.model", "opus"),
        otlpStr("gen_ai.response.model", "claude-opus-exact"),
      ]),
      span("9836", [otlpStr("gen_ai.request.model", "claude-opus-older")]),
    ],
    { generatedAt: "2026-12-18T10:10:00Z" },
  );
  assert.deepEqual(rollup.spendByModel, {
    "claude-opus-exact": { costUsd: 0.5, runs: 1 },
    "claude-opus-older": { costUsd: 0.5, runs: 1 },
  });
});

test("parseTelemetryArtifactZip backfills missing costUsd from rollup.jsonl without double-counting when spans or outcomes already carry cost", () => {
  const ctx1 = deriveTraceContext({ stage: "work", runId: "9840", runAttempt: 1 });
  const spanWithoutCost = buildRawOtlpRecord({
    traceId: ctx1.traceId,
    spanId: ctx1.spanId,
    spanAttrs: [
      otlpStr("automation.lane", "work-implementation"),
      otlpStr("automation.stage", "work"),
      otlpStr("automation.run_id", "9840"),
      otlpInt("automation.run_attempt", 1),
      otlpStr("gen_ai.request.model", "claude-sonnet-4-6"),
      otlpInt("gen_ai.usage.input_tokens", 7_000),
      otlpInt("gen_ai.usage.output_tokens", 1_400),
      otlpInt("automation.turns_used", 4),
    ],
  });
  const metriclessLifecycle = {
    schemaVersion: 1,
    eventId: "lc-9840",
    eventType: "stage.completed",
    timestamp: "2026-12-18T10:02:00Z",
    traceparent: ctx1.traceparent,
    repository: "acme/service",
    stage: "work",
    status: "completed",
    runRef: {
      id: "9840",
      url: "https://github.com/acme/service/actions/runs/9840",
      runner: "ubuntu-24.04",
      attempt: 1,
    },
    dispatchMetadata: { capability: "work-implementation" },
  };
  const rollupJsonl = {
    schemaVersion: 1,
    kind: "kpi-rollup",
    rollup: {
      tokenUsage: {
        totalInputTokens: 7_000,
        totalOutputTokens: 1_400,
        totalCacheReadTokens: 0,
        totalCostUsd: 0.44,
      },
    },
  };

  const zipWithoutSpanCost = buildTestZip([
    {
      name: "telemetry.jsonl",
      content: `${JSON.stringify(spanWithoutCost)}\n${JSON.stringify(metriclessLifecycle)}\n`,
    },
    {
      name: "rollup.jsonl",
      content: `${JSON.stringify(rollupJsonl)}\n`,
    },
  ]);

  const parsed1 = parseTelemetryArtifactZip(
    zipWithoutSpanCost,
    { name: "automation-telemetry-work-9840-1", workflow_run: { id: 9840, run_attempt: 1 } },
    "acme/service",
  );
  assert.ok(parsed1.spanRunIds.includes("9840:1"));
  const rollup1 = computeKpiRollup(parsed1.records, { generatedAt: "2026-12-18T10:10:00Z" });
  assert.equal(rollup1.workflowSkipRepeat.totalRuns, 1);
  assert.equal(rollup1.tokenUsage.totalInputTokens, 7_000);
  assert.equal(rollup1.tokenUsage.totalOutputTokens, 1_400);
  assert.equal(rollup1.tokenUsage.totalCostUsd, 0.44);
  assert.deepEqual(rollup1.spendByModel["claude-sonnet-4-6"], { costUsd: 0.44, runs: 1 });

  const spanWithCost = buildRawOtlpRecord({
    traceId: ctx1.traceId,
    spanId: ctx1.spanId,
    spanAttrs: [
      otlpStr("automation.lane", "work-implementation"),
      otlpStr("automation.stage", "work"),
      otlpStr("automation.run_id", "9840"),
      otlpInt("automation.run_attempt", 1),
      otlpStr("gen_ai.request.model", "claude-sonnet-4-6"),
      otlpInt("gen_ai.usage.input_tokens", 7_000),
      otlpInt("gen_ai.usage.output_tokens", 1_400),
      otlpDouble("automation.cost_usd", 0.44),
    ],
  });
  const zipWithSpanCost = buildTestZip([
    {
      name: "telemetry.jsonl",
      content: `${JSON.stringify(spanWithCost)}\n${JSON.stringify(metriclessLifecycle)}\n`,
    },
    {
      name: "rollup.jsonl",
      content: `${JSON.stringify(rollupJsonl)}\n`,
    },
  ]);

  const parsed2 = parseTelemetryArtifactZip(
    zipWithSpanCost,
    { name: "automation-telemetry-work-9840-1", workflow_run: { id: 9840, run_attempt: 1 } },
    "acme/service",
  );
  const rollup2 = computeKpiRollup(parsed2.records, { generatedAt: "2026-12-18T10:10:00Z" });
  assert.equal(rollup2.workflowSkipRepeat.totalRuns, 1);
  assert.equal(rollup2.tokenUsage.totalCostUsd, 0.44);

  const zipSpanOnlyWithRollup = buildTestZip([
    {
      name: "telemetry.jsonl",
      content: `${JSON.stringify(spanWithoutCost)}\n`,
    },
    {
      name: "rollup.jsonl",
      content: `${JSON.stringify(rollupJsonl)}\n`,
    },
  ]);
  const parsed3 = parseTelemetryArtifactZip(
    zipSpanOnlyWithRollup,
    { name: "automation-telemetry-work-9840-1", workflow_run: { id: 9840, run_attempt: 1 } },
    "acme/service",
  );
  const rollup3 = computeKpiRollup(parsed3.records, { generatedAt: "2026-12-18T10:10:00Z" });
  assert.equal(rollup3.workflowSkipRepeat.totalRuns, 1);
  assert.equal(rollup3.tokenUsage.totalInputTokens, 7_000);
  assert.equal(rollup3.tokenUsage.totalCostUsd, 0.44);
});

test("cached metric-less lane-outcome + OTLP resourceSpans preserves turns/maxTurns, and synthetic fallback spans never pollute models or double-count runs", () => {
  const ctx = deriveTraceContext({ stage: "work", runId: "9850", runAttempt: 1 });
  const cachedSpan = buildRawOtlpRecord({
    traceId: ctx.traceId,
    spanId: ctx.spanId,
    spanAttrs: [
      otlpStr("automation.lane", "work-implementation"),
      otlpStr("automation.stage", "work"),
      otlpStr("automation.run_id", "9850"),
      otlpInt("automation.run_attempt", 1),
      otlpStr("gen_ai.request.model", "claude-sonnet-4-6"),
      otlpStr("automation.credential_ref", "CLAUDE_WORK_KEY"),
      otlpInt("gen_ai.usage.input_tokens", 15_000),
      otlpInt("gen_ai.usage.output_tokens", 3_000),
      otlpInt("automation.turns_used", 14),
      otlpInt("automation.max_turns", 35),
      otlpDouble("automation.cost_usd", 0.52),
    ],
  });
  const cachedOutcome = {
    schemaVersion: 1,
    kind: "lane-outcome",
    repository: "acme/service",
    runId: "9850",
    runAttempt: 1,
    traceId: ctx.traceId,
    spanId: ctx.spanId,
    lane: "work-implementation",
    stage: "work",
    outcome: "success",
    recordedAt: "2026-12-18T10:02:00Z",
  };

  const reconciled = reconcileTelemetryEvents([cachedSpan, cachedOutcome]);
  assert.equal(reconciled.length, 1);
  assert.equal(reconciled[0]?.turns, 14);
  assert.equal(reconciled[0]?.maxTurns, 35);
  assert.equal(reconciled[0]?.costUsd, 0.52);
  assert.equal(reconciled[0]?.credential, "CLAUDE_WORK_KEY");
  assert.deepEqual(reconciled[0]?.models, ["claude-sonnet-4-6"]);

  const synthCtx = deriveTraceContext({ stage: "intake", runId: "9851", runAttempt: 1 });
  const syntheticSpan = buildOtlpSpanRecord({
    traceparent: synthCtx.traceparent,
    spanName: "triage (acme/service)",
    startTimeUnixNano: String(BigInt(Date.parse("2026-12-18T10:00:00Z")) * 1_000_000n),
    endTimeUnixNano: String(BigInt(Date.parse("2026-12-18T10:01:00Z")) * 1_000_000n),
    statusCode: "OK",
    attributes: {
      ...buildAutomationSpanAttributes({
        capability: "triage",
        stage: "intake",
        harness: "claude-code",
        provider: "anthropic",
        workType: "triage",
        routingEnforcement: "catalog-enforced",
        stopReason: "completed",
        status: "pass",
        runId: "9851",
        model: "unknown",
        turnsUsed: 0,
        durationMs: 60_000,
        inputTokens: 0,
        outputTokens: 0,
      }),
      "cicd.pipeline.run.attempt": 1,
    },
  }) as unknown as Record<string, unknown>;
  const pairedWorkflowRun = {
    kind: "workflow-run",
    repository: "acme/service",
    lane: "triage",
    stage: "intake",
    outcome: "success",
    skipped: false,
    runId: 9851,
    runAttempt: 1,
    durationMs: 60_000,
    recordedAt: "2026-12-18T10:01:00Z",
  };

  const synthRollup = computeKpiRollup([pairedWorkflowRun, syntheticSpan], {
    generatedAt: "2026-12-18T10:10:00Z",
  });
  assert.equal(synthRollup.workflowSkipRepeat.totalRuns, 1);
  assert.equal(synthRollup.workflowSkipRepeat.repeatRuns, 0);
  assert.deepEqual(synthRollup.spendByModel, {});
  assert.deepEqual(synthRollup.spendByCredential, {});

  const standaloneSynth = computeKpiRollup([syntheticSpan], {
    generatedAt: "2026-12-18T10:10:00Z",
  });
  assert.equal(standaloneSynth.workflowSkipRepeat.totalRuns, 0);
  assert.deepEqual(standaloneSynth.spendByModel, {});
});

test("offline computeKpiRollup with paired resourceSpans, metric-less lifecycle-event, and run-result never double-counts tokens or cost", () => {
  const ctx = deriveTraceContext({ stage: "work", runId: "9860", runAttempt: 1 });
  const span = buildRawOtlpRecord({
    traceId: ctx.traceId,
    spanId: ctx.spanId,
    spanAttrs: [
      otlpStr("automation.lane", "work-implementation"),
      otlpStr("automation.stage", "work"),
      otlpStr("automation.run_id", "9860"),
      otlpInt("automation.run_attempt", 1),
      otlpStr("gen_ai.request.model", "claude-sonnet-4-6"),
      otlpStr("automation.credential_ref", "CLAUDE_WORK_KEY"),
      otlpInt("gen_ai.usage.input_tokens", 10_000),
      otlpInt("gen_ai.usage.output_tokens", 2_000),
      otlpDouble("automation.cost_usd", 0.4),
    ],
  });
  const metriclessLifecycle = {
    schemaVersion: 1,
    eventId: "lc-9860",
    eventType: "stage.completed",
    timestamp: "2026-12-18T10:02:00Z",
    traceparent: ctx.traceparent,
    repository: "acme/service",
    stage: "work",
    status: "completed",
    runRef: {
      id: "9860",
      url: "https://github.com/acme/service/actions/runs/9860",
      runner: "ubuntu-24.04",
      attempt: 1,
    },
    dispatchMetadata: { capability: "work-implementation" },
  };
  const runResult = {
    schemaVersion: 1,
    repository: "acme/service",
    runId: "9860",
    runAttempt: 1,
    traceId: ctx.traceId,
    spanId: ctx.spanId,
    capability: "work-implementation",
    stage: "work",
    status: "pass",
    model: "claude-sonnet-4-6",
    usage: { inputTokens: 10_000, outputTokens: 2_000, cacheReadTokens: 0 },
    cost: { amountUsd: 0.4, source: "api" },
    turnsUsed: 6,
    recordedAt: "2026-12-18T10:02:00Z",
  };

  const rollup = computeKpiRollup([metriclessLifecycle, runResult, span], {
    generatedAt: "2026-12-18T10:10:00Z",
  });
  assert.equal(rollup.tokenUsage.totalInputTokens, 10_000);
  assert.equal(rollup.tokenUsage.totalOutputTokens, 2_000);
  assert.equal(rollup.tokenUsage.totalCostUsd, 0.4);
  assert.deepEqual(rollup.spendByCredential.CLAUDE_WORK_KEY, {
    costUsd: 0.4,
    runs: 1,
    handoffs: 0,
  });
});

test("paired metric-bearing lifecycle-event and run-result sharing (traceId, spanId) merge without double-counting", () => {
  const ctx = deriveTraceContext({ stage: "work", runId: "9870", runAttempt: 1 });
  const metricLifecycle = {
    schemaVersion: 1,
    eventId: "lc-9870",
    eventType: "stage.completed",
    timestamp: "2026-12-18T10:02:00Z",
    traceparent: ctx.traceparent,
    repository: "acme/service",
    stage: "work",
    status: "completed",
    runRef: {
      id: "9870",
      url: "https://github.com/acme/service/actions/runs/9870",
      runner: "ubuntu-24.04",
      attempt: 1,
    },
    dispatchMetadata: {
      capability: "work-implementation",
      usage: { inputTokens: 10_000, outputTokens: 2_000, cacheReadTokens: 0 },
      costUsd: 0.4,
      turns: 6,
      models: ["claude-sonnet-4-6"],
      credential: "CLAUDE_WORK_KEY",
    },
  };
  const runResult = {
    schemaVersion: 1,
    repository: "acme/service",
    runId: "9870",
    runAttempt: 1,
    traceId: ctx.traceId,
    spanId: ctx.spanId,
    capability: "work-implementation",
    stage: "work",
    status: "pass",
    model: "claude-sonnet-4-6",
    usage: { inputTokens: 10_000, outputTokens: 2_000, cacheReadTokens: 0 },
    cost: { amountUsd: 0.4, source: "api" },
    turnsUsed: 6,
    recordedAt: "2026-12-18T10:02:00Z",
  };

  const rollup = computeKpiRollup([metricLifecycle, runResult], {
    generatedAt: "2026-12-18T10:10:00Z",
  });
  assert.equal(rollup.tokenUsage.totalInputTokens, 10_000);
  assert.equal(rollup.tokenUsage.totalOutputTokens, 2_000);
  assert.equal(rollup.tokenUsage.totalCostUsd, 0.4);
  assert.equal(rollup.spendByLane[0]?.runs, 1);
});

test("exact-span enrichment excludes that outcome from absorbing a second distinct span on the same run/lane", () => {
  const ctx1 = deriveTraceContext({ stage: "work", runId: "9880", runAttempt: 1 });
  const ctx2 = deriveTraceContext({ stage: "work", runId: "9880", runAttempt: 2 });
  const lifecycle = {
    schemaVersion: 1,
    eventId: "lc-9880",
    eventType: "stage.completed",
    timestamp: "2026-12-18T10:02:00Z",
    traceparent: ctx1.traceparent,
    repository: "acme/service",
    stage: "work",
    status: "completed",
    runRef: {
      id: "9880",
      url: "https://github.com/acme/service/actions/runs/9880",
      runner: "ubuntu-24.04",
      attempt: 1,
    },
    dispatchMetadata: { capability: "work-implementation" },
  };
  const span1 = buildRawOtlpRecord({
    traceId: ctx1.traceId,
    spanId: ctx1.spanId,
    name: "automation.work.1",
    resourceAttrs: [otlpStr("automation.repository", "acme/service")],
    spanAttrs: [
      otlpStr("automation.lane", "work-implementation"),
      otlpStr("automation.stage", "work"),
      otlpStr("automation.run_id", "9880"),
      otlpInt("automation.run_attempt", 1),
      otlpInt("gen_ai.usage.input_tokens", 10_000),
      otlpDouble("automation.cost_usd", 0.4),
    ],
  });
  const span2 = buildRawOtlpRecord({
    traceId: ctx2.traceId,
    spanId: ctx2.spanId,
    name: "automation.work.2",
    resourceAttrs: [otlpStr("automation.repository", "acme/service")],
    spanAttrs: [
      otlpStr("automation.lane", "work-implementation"),
      otlpStr("automation.stage", "work"),
      otlpStr("automation.run_id", "9880"),
      otlpInt("automation.run_attempt", 1),
      otlpInt("gen_ai.usage.input_tokens", 10_000),
      otlpDouble("automation.cost_usd", 0.4),
    ],
  });

  const rollup = computeKpiRollup([lifecycle, span1, span2], {
    generatedAt: "2026-12-18T10:10:00Z",
  });
  assert.equal(rollup.tokenUsage.totalInputTokens, 20_000);
  assert.equal(rollup.tokenUsage.totalCostUsd, 0.8);
  assert.equal(rollup.spendByLane[0]?.costUsd, 0.8);
  assert.equal(rollup.spendByLane[0]?.runs, 1);
});

import assert from "node:assert/strict";
import { test } from "node:test";

import { renderAutomationDashboardHtml } from "../slices/dashboard/index.ts";
import { queryTraces } from "../slices/trace/index.ts";
import { buildAutomationSpanAttributes, buildOtlpSpanRecord } from "./contracts/index.ts";
import { computeKpiRollup } from "./kpi-rollup.ts";
import { extractOtlpSpanOutcomes } from "./otlp-span-outcomes.ts";
import { reconcileTelemetryEvents } from "./telemetry-reconciler.ts";
import {
  normalizeLifecycleEventRecord,
  normalizeRunResultRecord,
} from "./telemetry-schema-records.ts";

test("reconciler preserves sibling lanes and multi-partition legs sharing (traceId, spanId) while deduping exact duplicates", () => {
  const sharedTrace = "0b699b05d11ae902eb3f4afc2fcf0c6e";
  const sharedSpan = "6615a86106bc0d2f";
  const base = {
    schemaVersion: 1,
    kind: "lane-outcome",
    repository: "acme/repo",
    runId: "90001",
    runAttempt: 1,
    traceId: sharedTrace,
    spanId: sharedSpan,
    outcome: "success",
    credential: "CLAUDE_CODE_OAUTH_TOKEN",
    recordedAt: "2026-12-20T02:00:00Z",
  };
  const events = [
    {
      ...base,
      lane: "security-review",
      stage: "security-review",
      legId: "p01-primary",
      shardId: "p01-primary",
      costUsd: 0.11,
    },
    {
      ...base,
      lane: "security-review",
      stage: "security-review",
      legId: "p01-primary",
      shardId: "p01-primary",
      costUsd: 0.11,
    },
    {
      ...base,
      lane: "code-review",
      stage: "code-review",
      legId: "p01-primary",
      shardId: "p01-primary",
      costUsd: 0.22,
    },
    {
      ...base,
      lane: "code-review",
      stage: "code-review",
      legId: "p02-primary",
      shardId: "p02-primary",
      costUsd: 0.33,
    },
  ];

  const reconciled = reconcileTelemetryEvents(events);
  assert.equal(reconciled.length, 3);
  const rollup = computeKpiRollup(events, { generatedAt: "2026-12-20T03:00:00Z" });
  assert.equal(rollup.tokenUsage.totalCostUsd, 0.66);
});

test("reconciler retains unmatched deterministic and failed CI OTLP spans lacking AI token metrics", () => {
  const startNs = String(BigInt(Date.parse("2026-12-20T02:00:00Z")) * 1_000_000n);
  const endNs = String(BigInt(Date.parse("2026-12-20T02:00:15Z")) * 1_000_000n);
  const ciFailSpan = {
    resourceSpans: [
      {
        resource: { attributes: [] },
        scopeSpans: [
          {
            scope: { name: "automation" },
            spans: [
              {
                traceId: "11111111111111111111111111111111",
                spanId: "2222222222222222",
                name: "automation.checks.run-checks",
                startTimeUnixNano: startNs,
                endTimeUnixNano: endNs,
                status: { code: 2 },
                attributes: [
                  { key: "automation.repository", value: { stringValue: "acme/repo" } },
                  { key: "automation.run_id", value: { stringValue: "90002" } },
                  { key: "automation.stage", value: { stringValue: "checks" } },
                  { key: "automation.lane", value: { stringValue: "checks" } },
                  { key: "automation.status", value: { stringValue: "fail" } },
                ],
              },
            ],
          },
        ],
      },
    ],
  };

  const reconciled = reconcileTelemetryEvents([ciFailSpan]);
  assert.equal(reconciled.length, 1);
  assert.equal(reconciled[0]?.outcome, "failure");
  assert.equal(reconciled[0]?.durationMs, 15_000);
});

test("cost.source distinguishes subscription-included OAuth vs metered USD and preserves reasoningTokens", () => {
  const oauthResult = normalizeRunResultRecord({
    schemaVersion: 1,
    repository: "acme/repo",
    runId: "90010",
    runAttempt: 1,
    traceId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    spanId: "1111111111111111",
    capability: "code-review",
    stage: "code-review",
    status: "pass",
    credential: "CLAUDE_CODE_OAUTH_TOKEN",
    cost: { amountUsd: 1.25, source: "subscription-included" },
    usage: { inputTokens: 1000, outputTokens: 200, reasoningTokens: 450, cacheReadTokens: 300 },
    recordedAt: "2026-12-20T02:10:00Z",
  });
  assert.equal(oauthResult.costSource, "subscription-included");
  assert.equal((oauthResult.usage as Record<string, number>).reasoning, 450);

  const meteredResult = normalizeRunResultRecord({
    schemaVersion: 1,
    repository: "acme/repo",
    runId: "90011",
    runAttempt: 1,
    traceId: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    spanId: "2222222222222222",
    capability: "work-implementation",
    stage: "work",
    status: "pass",
    credential: "ANTHROPIC_API_KEY",
    cost: { amountUsd: 0.75, source: "cli-reported" },
    usage: { inputTokens: 500, outputTokens: 100, reasoningTokens: 150 },
    recordedAt: "2026-12-20T02:15:00Z",
  });
  assert.equal(meteredResult.costSource, "cli-reported");

  const rollup = computeKpiRollup([oauthResult, meteredResult], {
    generatedAt: "2026-12-20T03:00:00Z",
  });
  assert.equal(rollup.tokenUsage.totalCostUsd, 2.0);
  assert.equal(rollup.tokenUsage.subscriptionIncludedCostUsd, 1.25);
  assert.equal(rollup.tokenUsage.meteredCostUsd, 0.75);
  assert.equal(rollup.tokenUsage.totalReasoningTokens, 600);

  const html = renderAutomationDashboardHtml(rollup, { generatedAt: "2026-12-20T03:00:00Z" });
  assert.match(html, /Metered/u);
  assert.match(html, /OAuth|Subscription/iu);
});

test("executionKey detects repeated workflow runs across distinct runIds on same entity/headSha without flagging sibling partitions", () => {
  const events = [
    {
      kind: "lane-outcome",
      repository: "acme/repo",
      runId: "7001",
      lane: "code-review",
      stage: "pr-pipeline",
      legId: "p01-primary",
      entityKind: "pr",
      entityId: "42",
      headSha: "abcdef123456",
      outcome: "success",
      recordedAt: "2026-12-20T01:00:00Z",
    },
    {
      kind: "lane-outcome",
      repository: "acme/repo",
      runId: "7001",
      lane: "code-review",
      stage: "pr-pipeline",
      legId: "p02-primary",
      entityKind: "pr",
      entityId: "42",
      headSha: "abcdef123456",
      outcome: "success",
      recordedAt: "2026-12-20T01:01:00Z",
    },
    {
      kind: "lane-outcome",
      repository: "acme/repo",
      runId: "7002",
      lane: "code-review",
      stage: "pr-pipeline",
      legId: "p01-primary",
      entityKind: "pr",
      entityId: "42",
      headSha: "abcdef123456",
      outcome: "success",
      recordedAt: "2026-12-20T01:10:00Z",
    },
  ];
  const rollup = computeKpiRollup(events, { generatedAt: "2026-12-20T02:00:00Z" });
  assert.equal(rollup.workflowSkipRepeat.totalRuns, 2);
  assert.equal(rollup.workflowSkipRepeat.repeatRuns, 1);
  assert.equal(rollup.workflowSkipRepeat.repeatRate, 0.5);
});

test("workItemRef matching runId or /actions/runs/ URL is never mislabeled as issue #<runId>", () => {
  const lifecycle = normalizeLifecycleEventRecord({
    schemaVersion: 1,
    eventId: "ev-d1",
    eventType: "stage.completed",
    timestamp: "2026-12-20T03:00:00Z",
    traceparent: "00-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-bbbbbbbbbbbbbbbb-01",
    repository: "acme/repo",
    stage: "security-review",
    status: "pass",
    workItemRef: {
      provider: "github",
      id: "50570376267",
      url: "https://github.com/acme/repo/actions/runs/50570376267",
    },
    runRef: {
      id: "50570376267",
      url: "https://github.com/acme/repo/actions/runs/50570376267",
      runner: "ubuntu-24.04",
      attempt: 1,
    },
    dispatchMetadata: { capability: "security-review" },
  });
  assert.notEqual(lifecycle.entityKind, "issue");
  assert.notEqual(lifecycle.entityId, "50570376267");

  const prUrlLifecycle = normalizeLifecycleEventRecord({
    schemaVersion: 1,
    eventId: "ev-d1-pr",
    eventType: "stage.completed",
    timestamp: "2026-12-20T03:00:00Z",
    traceparent: "00-cccccccccccccccccccccccccccccccc-dddddddddddddddd-01",
    repository: "acme/repo",
    stage: "security-review",
    status: "pass",
    workItemRef: {
      provider: "github",
      id: "22639",
      url: "https://github.com/acme/repo/pull/22639",
    },
    runRef: {
      id: "50570376267",
      url: "https://github.com/acme/repo/actions/runs/50570376267",
      runner: "ubuntu-24.04",
      attempt: 1,
    },
    dispatchMetadata: { capability: "security-review" },
  });
  assert.equal(prUrlLifecycle.entityKind, "pr");
  assert.equal(prUrlLifecycle.entityId, "22639");

  const cachedPolluted = {
    schemaVersion: 1,
    kind: "lane-outcome",
    repository: "acme/repo",
    runId: "50570376267",
    traceId: "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
    spanId: "ffffffffffffffff",
    lane: "security-review",
    stage: "security-review",
    outcome: "success",
    entityKind: "issue",
    entityId: "50570376267",
    recordedAt: "2026-12-20T03:00:00Z",
  };
  const traces = queryTraces([cachedPolluted], { observedAt: "2026-12-20T03:05:00Z" });
  assert.equal(traces.traces[0]?.entityKind, null);
  assert.equal(traces.traces[0]?.entityId, null);
});

test("automation.duration_ms: 0 never overrides positive endTimeUnixNano - startTimeUnixNano", () => {
  const startNs = String(BigInt(Date.parse("2026-12-20T03:00:00Z")) * 1_000_000n);
  const endNs = String(BigInt(Date.parse("2026-12-20T03:00:16Z")) * 1_000_000n);
  const otlp = buildOtlpSpanRecord({
    traceparent: "00-1234567890abcdef1234567890abcdef-1234567890abcdef-01",
    spanName: "automation.checks.run-checks",
    startTimeUnixNano: startNs,
    endTimeUnixNano: endNs,
    statusCode: "OK",
    attributes: buildAutomationSpanAttributes({
      capability: "checks",
      stage: "checks",
      harness: "claude-code",
      provider: "github",
      workType: "triage",
      capabilityTier: "balanced",
      routingEnforcement: "catalog-enforced",
      stopReason: "completed",
      status: "pass",
      runId: "90055",
      model: "none",
      turnsUsed: 0,
      durationMs: 0,
      inputTokens: 0,
      outputTokens: 0,
    }),
  }) as unknown as Record<string, unknown>;

  const candidates = extractOtlpSpanOutcomes(otlp);
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0]?.record.durationMs, 16_000);
});

test("computeKpiRollup excludes <synthetic> pseudo-model so real models receive 100% of spend and run counts reconcile", () => {
  const rollup = computeKpiRollup([
    {
      kind: "lane-outcome",
      repository: "acme/app",
      runId: "508300001",
      lane: "code-review",
      outcome: "failure",
      handoff: true,
      handoffReason: "limit-stop",
      credential: "CLAUDE_CODE_OAUTH_TOKEN",
      models: ["claude-opus-5-5", "<synthetic>"],
      costUsd: 0.4,
      inputTokens: 1000,
      outputTokens: 200,
      recordedAt: "2026-12-21T10:00:00Z",
    },
    {
      kind: "lane-outcome",
      repository: "acme/app",
      runId: "508300002",
      lane: "code-review",
      outcome: "success",
      credential: "CLAUDE_CODE_OAUTH_TOKEN",
      models: ["<synthetic>"],
      costUsd: 0,
      recordedAt: "2026-12-21T10:01:00Z",
    },
  ]);
  assert.equal(rollup.spendByModel["<synthetic>"], undefined);
  assert.equal(rollup.spendByModel["claude-opus-5-5"]?.costUsd, 0.4);
  assert.equal(rollup.spendByModel["claude-opus-5-5"]?.runs, 1);
});

test("reconcileTelemetryEvents preserves harnessProblems and discloseLimits regardless of duplicate arrival order", () => {
  const plainOutcome = {
    kind: "lane-outcome",
    repository: "acme/app",
    runId: "60001",
    runAttempt: 1,
    lane: "code-review",
    stage: "code-review",
    spanId: "abcdef0123456789",
    outcome: "success",
    recordedAt: "2026-12-22T10:00:00Z",
  };
  const enrichedOutcome = {
    ...plainOutcome,
    harnessProblems: ["stale lockfile", "missing ripgrep"],
    harnessProblemsCount: 2,
    discloseLimits: { maxTurns: true, timeoutMs: 300_000, notice: "budget disclosed" },
  };

  const plainFirst = reconcileTelemetryEvents([plainOutcome, enrichedOutcome]);
  assert.equal(plainFirst.length, 1);
  assert.deepEqual(plainFirst[0]?.harnessProblems, ["stale lockfile", "missing ripgrep"]);
  assert.equal(plainFirst[0]?.harnessProblemsCount, 2);
  assert.deepEqual(plainFirst[0]?.discloseLimits, {
    maxTurns: true,
    timeoutMs: 300_000,
    notice: "budget disclosed",
  });

  const enrichedFirst = reconcileTelemetryEvents([enrichedOutcome, plainOutcome]);
  assert.equal(enrichedFirst.length, 1);
  assert.deepEqual(enrichedFirst[0]?.harnessProblems, ["stale lockfile", "missing ripgrep"]);
  assert.equal(enrichedFirst[0]?.harnessProblemsCount, 2);
  assert.deepEqual(enrichedFirst[0]?.discloseLimits, {
    maxTurns: true,
    timeoutMs: 300_000,
    notice: "budget disclosed",
  });
});

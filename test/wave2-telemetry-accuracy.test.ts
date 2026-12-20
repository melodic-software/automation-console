import assert from "node:assert/strict";
import { test } from "node:test";

import {
  buildAutomationSpanAttributes,
  buildOtlpSpanRecord,
} from "../src/shared/contracts/index.ts";
import { computeKpiRollup } from "../src/shared/kpi-rollup.ts";
import { extractOtlpSpanOutcomes } from "../src/shared/otlp-span-outcomes.ts";
import { reconcileTelemetryEvents } from "../src/shared/telemetry-reconciler.ts";
import {
  normalizeLifecycleEventRecord,
  normalizeRunResultRecord,
} from "../src/shared/telemetry-schema-records.ts";
import { analyzeBottlenecks } from "../src/slices/bottlenecks/index.ts";
import { computeMainRedBreakdown } from "../src/slices/daemon/main-branch-red.ts";
import { mapWorkflowRunsToEvents } from "../src/slices/daemon/telemetry-mappers.ts";
import {
  buildDashboardViewModel,
  renderAutomationDashboardHtml,
  renderMonitor,
} from "../src/slices/dashboard/index.ts";
import { queryTraces } from "../src/slices/trace/index.ts";

test("D7: reconciler preserves sibling lanes and multi-partition legs sharing (traceId, spanId) while deduping exact duplicates", () => {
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
    // Exact duplicate copy (as stored twice in artifact-cache.jsonl)
    {
      ...base,
      lane: "security-review",
      stage: "security-review",
      legId: "p01-primary",
      shardId: "p01-primary",
      costUsd: 0.11,
    },
    // Sibling review lane sharing exact same traceId:spanId
    {
      ...base,
      lane: "code-review",
      stage: "code-review",
      legId: "p01-primary",
      shardId: "p01-primary",
      costUsd: 0.22,
    },
    // Second partition leg sharing exact same traceId:spanId and lane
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

test("D7: reconciler retains unmatched deterministic and failed CI OTLP spans lacking AI token metrics", () => {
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

test("D7: cost.source distinguishes subscription-included OAuth vs metered USD and preserves reasoningTokens", () => {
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

test("D7: executionKey detects repeated workflow runs across distinct runIds on same entity/headSha without flagging sibling partitions", () => {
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
    // Sibling partition within same runId=7001 -> NOT a repeat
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
    // Separate runId=7002 repeating the exact same (repo, lane, entity, headSha) -> IS a repeat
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

test("D7: perfBudget scores deterministic check jobs only, excluding AI agent lanes", () => {
  const events = [
    {
      kind: "perf-check",
      repository: "acme/repo",
      runId: 8001,
      workflow: "pr-require-checks",
      jobName: "unit-tests",
      durationMs: 120_000,
    },
    {
      kind: "lane-outcome",
      repository: "acme/repo",
      runId: 8002,
      lane: "code-review",
      stage: "agent-leg",
      outcome: "success",
      durationMs: 900_000,
    },
    {
      kind: "workflow-run",
      repository: "acme/repo",
      runId: 8003,
      lane: "work-implementation",
      stage: "work",
      outcome: "success",
      durationMs: 1_200_000,
    },
  ];
  const report = analyzeBottlenecks({ events, observedAt: "2026-12-20T02:00:00Z" });
  assert.equal(report.kpiRollup.perfBudget.checksCount, 1);
  assert.equal(report.kpiRollup.perfBudget.budgetBreaches, 0);
});

test("D7: main-branch-red isolates incomplete coverage per repo so 1 truncated repo never wipes healthy repos", () => {
  const observedAt = "2026-12-20T12:00:00Z";
  const events = [
    {
      kind: "main-branch-ci-coverage",
      repository: "acme/truncated",
      branch: "main",
      complete: false,
      recordedAt: observedAt,
    },
    {
      kind: "main-branch-ci",
      repository: "acme/healthy-red",
      workflow: "pr-require-checks",
      branch: "main",
      conclusion: "failure",
      runId: 101,
      recordedAt: "2026-12-20T10:00:00Z",
    },
    {
      kind: "main-branch-ci",
      repository: "acme/healthy-red",
      workflow: "pr-require-checks",
      branch: "main",
      conclusion: "success",
      runId: 102,
      recordedAt: "2026-12-20T10:30:00Z",
    },
    {
      kind: "main-branch-ci",
      repository: "acme/healthy-green",
      workflow: "pr-require-checks",
      branch: "main",
      conclusion: "success",
      runId: 201,
      recordedAt: "2026-12-20T11:00:00Z",
    },
  ];

  const breakdown = computeMainRedBreakdown(events, observedAt);
  assert.equal(breakdown.mainRedDurationMs, 1_800_000);
  assert.equal(breakdown.mainRedByRepo.length, 1);
  assert.equal(breakdown.mainRedByRepo[0]?.repository, "acme/healthy-red");
});

test("D1: workItemRef matching runId or /actions/runs/ URL is never mislabeled as issue #<runId>", () => {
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

  // Also ensure already-cached polluted lane-outcome records are scrubbed in trace correlation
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

test("D2: automation.duration_ms: 0 never overrides positive endTimeUnixNano - startTimeUnixNano", () => {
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

test("D2: failed workflow run still emits synthetic CI failure span even when an earlier job uploaded a passing span", () => {
  const events = mapWorkflowRunsToEvents(
    [
      {
        id: 90077,
        run_attempt: 1,
        name: "PR Require Checks",
        path: ".github/workflows/pr-require-checks.yml",
        status: "completed",
        conclusion: "failure",
        event: "pull_request",
        pull_requests: [{ number: 22639 }],
        created_at: "2026-12-20T03:00:00Z",
        run_started_at: "2026-12-20T03:00:05Z",
        updated_at: "2026-12-20T03:02:05Z",
      },
    ],
    "acme/repo",
    new Set(["90077:1"]),
    new Set(["90077:1"]),
    "2026-12-20T03:05:00Z",
  );
  const otlpSpans = events.filter((e) => Array.isArray(e.resourceSpans));
  assert.equal(otlpSpans.length, 1, "expected synthetic failure span for failed workflow run");
});

test("D2: diagnostics styles pass/fail/error/timeout badges properly and html-renderer avoids '2 spans (No spans yet)'", () => {
  const traces = {
    schemaVersion: 1 as const,
    observedAt: "2026-12-20T03:05:00Z",
    traces: [
      {
        traceId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        entityKind: "pr",
        entityId: "22639",
        spanCount: 2,
        spans: [
          {
            spanId: "1111111111111111",
            parentSpanId: null,
            name: "automation.checks.run-checks",
            stage: "pr-pipeline",
            lane: "checks",
            status: "pass",
            durationMs: 0,
            recordedAt: "2026-12-20T03:01:00Z",
            repository: "acme/repo",
          },
          {
            spanId: "2222222222222222",
            parentSpanId: null,
            name: "automation.checks.ci-status",
            stage: "pr-pipeline",
            lane: "checks",
            status: "fail",
            durationMs: 0,
            recordedAt: "2026-12-20T03:02:00Z",
            repository: "acme/repo",
          },
        ],
      },
    ],
  };

  const vm = buildDashboardViewModel({ traces }, { generatedAt: "2026-12-20T03:05:00Z" });
  const traceHtml = renderMonitor(vm, new URLSearchParams("view=traces"));
  assert.match(traceHtml, /class="signal ok">pass</u);
  assert.match(traceHtml, /class="signal danger">fail</u);

  const reportHtml = renderAutomationDashboardHtml(
    { traces },
    { generatedAt: "2026-12-20T03:05:00Z" },
  );
  assert.doesNotMatch(reportHtml, /2 spans \(No spans yet\)/u);
  assert.match(reportHtml, /2 spans \(unmeasured\)/u);
});

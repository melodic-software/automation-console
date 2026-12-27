import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { EFFORT_ESCALATION } from "#automation-config/configuration";

import { HARNESS_PROBLEM_CATEGORIES } from "../harness-problems.ts";
import {
  AGENT_RUN_STATUSES,
  ALLOWED_EFFECTS,
  AUTH_MODES,
  BoundaryParseError,
  buildAutomationSpanAttributes,
  buildOtlpSpanRecord,
  CANONICAL_TRANSCRIPT_KINDS,
  CAPABILITY_IDS,
  CAPABILITY_METADATA,
  COST_SOURCES,
  calculateBackoffMs,
  DEFAULT_PR_PIPELINE_STAGE_ORDER,
  deriveTraceContext,
  EFFORT_LEVELS,
  evaluatePrReadiness,
  evaluateStackFrontier,
  FAILURE_CLASSES,
  HARNESS_IDS,
  inferWorkTypeForStage,
  isRetryableHttpStatus,
  isValidTraceparent,
  JUDGED_STAGE_IDS,
  LIFECYCLE_EVENT_STATUSES,
  LIFECYCLE_EVENT_TYPES,
  parseAgentExecutionResult,
  parseCanonicalTranscriptEvent,
  parseGitHubPrSnapshot,
  parseLifecycleEvent,
  parseRateLimitResetMs,
  parseRetryAfterMs,
  parseTraceparent,
  REMEDIATION_KINDS,
  ROUTING_ENFORCEMENTS,
  SECRET_PROVIDERS,
  STOP_REASONS,
  sha256Hex,
  WORK_TYPES,
} from "./index.ts";

const PKG_ROOT = path.resolve(import.meta.dirname, "..", "..", "..");
const SCHEMAS_DIR = path.join(PKG_ROOT, "schemas", "v1");

function readMirroredSchema(name: string): Record<string, unknown> {
  const fullPath = path.join(SCHEMAS_DIR, name);
  assert.equal(existsSync(fullPath), true, `missing mirrored schema ${name}`);
  return JSON.parse(readFileSync(fullPath, "utf8")) as Record<string, unknown>;
}

test("contract domain enums match mirrored v1 JSON schemas 1:1", () => {
  const automation = readMirroredSchema("automation.schema.json");
  const autoDefs = automation.$defs as Record<string, { enum: string[] }>;
  assert.deepEqual([...HARNESS_IDS], autoDefs.harnessId?.enum);
  assert.deepEqual([...EFFORT_ESCALATION], autoDefs.effort?.enum);
  assert.deepEqual([...WORK_TYPES], autoDefs.workType?.enum);
  assert.deepEqual([...AUTH_MODES], autoDefs.authMode?.enum);
  assert.deepEqual([...SECRET_PROVIDERS], autoDefs.secretProvider?.enum);
  assert.deepEqual([...ALLOWED_EFFECTS], autoDefs.allowedEffects?.enum);

  const runResult = readMirroredSchema("agent-execution-result.schema.json");
  const rrProps = runResult.properties as Record<string, { enum: string[] }>;
  const rrDefs = runResult.$defs as Record<string, { enum: string[] }>;
  const rrIf = runResult.if as {
    properties: { stage: { enum: string[] } };
  };
  assert.deepEqual([...AGENT_RUN_STATUSES], rrProps.status?.enum);
  assert.deepEqual([...HARNESS_IDS], rrDefs.harnessId?.enum);
  assert.deepEqual([...EFFORT_LEVELS], rrDefs.effort?.enum);
  assert.deepEqual([...WORK_TYPES], rrDefs.workType?.enum);
  assert.deepEqual([...REMEDIATION_KINDS], rrDefs.remediationKind?.enum);
  assert.deepEqual([...COST_SOURCES], rrDefs.costSource?.enum);
  assert.deepEqual([...ROUTING_ENFORCEMENTS], rrDefs.routingEnforcement?.enum);
  assert.deepEqual([...STOP_REASONS], rrDefs.stopReason?.enum);
  assert.deepEqual([...FAILURE_CLASSES], rrDefs.failureClass?.enum);
  assert.deepEqual([...JUDGED_STAGE_IDS], rrIf.properties.stage.enum);

  const lifecycle = readMirroredSchema("lifecycle-event.schema.json");
  const lcProps = lifecycle.properties as Record<string, { enum: string[] }>;
  assert.deepEqual([...LIFECYCLE_EVENT_TYPES], lcProps.eventType?.enum);
  assert.deepEqual([...LIFECYCLE_EVENT_STATUSES], lcProps.status?.enum);

  const transcript = readMirroredSchema("canonical-transcript.schema.json");
  const trProps = transcript.properties as Record<string, { enum: string[] }>;
  assert.deepEqual([...CANONICAL_TRANSCRIPT_KINDS], trProps.kind?.enum);
  assert.deepEqual([...HARNESS_IDS], trProps.harness?.enum);
  assert.deepEqual([...STOP_REASONS], trProps.stopReason?.enum);

  const manifest = readMirroredSchema("prompt-manifest.schema.json");
  const mfProps = manifest.properties as {
    capability: { enum: string[] };
    workType: { enum: string[] };
    allowedEffects: { items: { enum: string[] } };
  };
  assert.deepEqual([...CAPABILITY_IDS], mfProps.capability.enum);
  assert.deepEqual([...WORK_TYPES], mfProps.workType.enum);
  assert.deepEqual([...ALLOWED_EFFECTS], mfProps.allowedEffects.items.enum);

  const summary = readMirroredSchema("telemetry-summary.schema.json");
  const sumDefs = summary.$defs as Record<
    string,
    { enum?: string[]; properties?: Record<string, unknown> }
  >;
  const sumProps = summary.properties as Record<string, unknown>;
  assert.deepEqual([...REMEDIATION_KINDS], sumDefs.remediationKind?.enum);
  assert.deepEqual([...HARNESS_PROBLEM_CATEGORIES], rrDefs.harnessProblemCategory?.enum);
  assert.deepEqual([...HARNESS_PROBLEM_CATEGORIES], sumDefs.harnessProblemCategory?.enum);
  assert.ok(sumProps.harnessProblems, "telemetry-summary.schema.json must declare harnessProblems");
  assert.ok(sumDefs.harnessProblemsSummary?.properties?.totalProblems);
  assert.ok(sumDefs.harnessProblemsSummary?.properties?.affectedRuns);
  assert.ok(sumDefs.harnessProblemsSummary?.properties?.countWithoutTextViolations);
  assert.ok(sumDefs.harnessProblemsSummary?.properties?.byCategory);
  assert.ok(sumDefs.harnessProblemsSummary?.properties?.byStage);
  assert.ok(sumDefs.harnessProblemsSummary?.properties?.topProblems);

  const otel = readMirroredSchema("otel-span.schema.json");
  assert.ok(Array.isArray(otel.required) && otel.required.includes("resourceSpans"));
  assert.equal(DEFAULT_PR_PIPELINE_STAGE_ORDER.length, 4);
  assert.equal(inferWorkTypeForStage("pull-request-review"), "review");
  assert.equal(inferWorkTypeForStage("security-review"), "security");
  assert.equal(inferWorkTypeForStage("tidy-code"), "tidying");
  assert.ok("work-implementation" in CAPABILITY_METADATA);
});

test("parseLifecycleEvent, parseCanonicalTranscriptEvent, and parseAgentExecutionResult validate schema contracts", () => {
  const ctx = deriveTraceContext({
    runId: "9001",
    runAttempt: 1,
    stage: "code-review",
  });
  assert.equal(isValidTraceparent(ctx.traceparent), true);
  assert.equal(parseTraceparent(ctx.traceparent)?.traceId, ctx.traceId);
  assert.equal(
    sha256Hex("abc"),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  );

  const validLifecycle = parseLifecycleEvent({
    schemaVersion: 1,
    eventId: "evt-1",
    eventType: "human.action_required",
    timestamp: "2026-12-16T00:00:00Z",
    traceparent: ctx.traceparent,
    repository: "acme/app",
    stage: "code-review",
    status: "waiting-human",
    workItemRef: {
      provider: "github",
      id: "42",
      url: "https://github.com/acme/app/issues/42",
    },
    changeRef: {
      provider: "github",
      id: "77",
      url: "https://github.com/acme/app/pull/77",
      headSha: "a".repeat(40),
    },
    runRef: {
      id: "1001",
      url: "https://github.com/acme/app/actions/runs/1001",
      runner: "ubuntu-24.04",
      attempt: 1,
    },
    humanActionRequired: {
      tier: 2,
      kind: "approval",
      summary: "Approve architectural shift",
      options: ["approve", "reject"],
      deepLinks: [{ label: "PR #77", url: "https://github.com/acme/app/pull/77" }],
    },
    deepLinks: [{ label: "Run", url: "https://github.com/acme/app/actions/runs/1001" }],
    dispatchMetadata: { triggeredBy: "console" },
  });
  assert.equal(validLifecycle.eventType, "human.action_required");
  assert.equal(validLifecycle.humanActionRequired?.tier, 2);

  assert.throws(
    () => parseLifecycleEvent({ schemaVersion: 1, traceparent: "invalid" }),
    BoundaryParseError,
  );

  const validTranscript = parseCanonicalTranscriptEvent({
    schemaVersion: 1,
    sequence: 0,
    timestamp: "2026-12-16T00:00:00Z",
    kind: "rate_limit",
    harness: "claude-code",
    stopReason: "rate-limited",
    rateLimit: {
      window: "5h",
      utilization: 0.9,
      resetsAt: "2026-12-16T01:00:00Z",
      status: "throttled",
    },
  });
  assert.equal(validTranscript.kind, "rate_limit");
  assert.throws(
    () =>
      parseCanonicalTranscriptEvent({
        schemaVersion: 1,
        sequence: 0,
        timestamp: "2026-12-16T00:00:00Z",
        kind: "bogus",
        harness: "claude-code",
      }),
    BoundaryParseError,
  );

  const validRunResult = parseAgentExecutionResult({
    schemaVersion: 1,
    runId: "1001",
    stage: "code-review",
    status: "pass",
    harness: "claude-code",
    provider: "anthropic",
    model: "claude-sonnet-5-5",
    routing: {
      workType: "review",
      effort: "medium",
      enforcement: "catalog-enforced",
    },
    stopReason: "completed",
    usage: {
      inputTokens: 100,
      outputTokens: 50,
      cacheReadTokens: 20,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
      contextWindowTokens: 200_000,
    },
    cost: { amountUsd: null, source: "subscription-included" },
    durationMs: 1200,
    turnsUsed: 1,
    judgeProvenance: {
      catalogSha: "b".repeat(40),
      resolvedModelId: "claude-sonnet-5-5",
      rubricHash: "c".repeat(64),
    },
    recordedAt: "2026-12-16T00:00:00Z",
  });
  assert.equal(validRunResult.stage, "code-review");
  assert.throws(
    () =>
      parseAgentExecutionResult({
        ...validRunResult,
        judgeProvenance: undefined,
      }),
    BoundaryParseError,
  );

  const otlp = buildOtlpSpanRecord({
    traceparent: ctx.traceparent,
    spanName: "automation.code-review",
    startTimeUnixNano: String(BigInt(1_700_000_000) * 1_000_000_000n),
    endTimeUnixNano: String(BigInt(1_700_000_005) * 1_000_000_000n),
    statusCode: "OK",
    attributes: buildAutomationSpanAttributes({
      capability: "pull-request-review",
      stage: "code-review",
      harness: "claude-code",
      provider: "anthropic",
      workType: "review",
      routingEnforcement: "catalog-enforced",
      stopReason: "completed",
      status: "pass",
      runId: "1001",
      model: "claude-sonnet-5-5",
      turnsUsed: 1,
      durationMs: 5000,
      inputTokens: 100,
      outputTokens: 50,
    }),
  });
  assert.equal(otlp.resourceSpans[0].scopeSpans[0].spans[0].traceId, ctx.traceId);
});

test("PR readiness, stack frontier, and HTTP retry helpers behave deterministically", () => {
  const openPr = {
    baseRef: "main",
    state: "OPEN",
    isDraft: false,
    mergeable: "MERGEABLE",
    reviewDecision: "APPROVED",
    checks: [],
    unresolvedThreads: [],
  };
  const readyPr = parseGitHubPrSnapshot({
    ...openPr,
    number: 10,
    headSha: "d".repeat(40),
    checks: [{ name: "CI Status", kind: "check", state: "SUCCESS" }],
  });
  const blockedPr = parseGitHubPrSnapshot({
    ...openPr,
    number: 11,
    headSha: "e".repeat(40),
    mergeable: "CONFLICTING",
  });
  assert.equal(evaluatePrReadiness(readyPr).status, "READY");
  const frontier = evaluateStackFrontier([readyPr, blockedPr]);
  assert.equal(frontier.frontierPr, 11);
  assert.equal(frontier.verdicts[1]?.status, "BLOCKED");

  assert.equal(isRetryableHttpStatus(429), true);
  assert.equal(isRetryableHttpStatus(404), false);
  assert.equal(parseRetryAfterMs({ "retry-after": "5" }, 1000), 5000);
  assert.equal(parseRateLimitResetMs({ "x-ratelimit-reset": "100" }, 90_000), 11_000);
  assert.equal(
    calculateBackoffMs(2, {
      baseDelayMs: 500,
      maxDelayMs: 5000,
      jitterRatio: 0,
    }),
    1000,
  );

  const pendingGatePr = parseGitHubPrSnapshot({
    ...openPr,
    number: 12,
    headSha: "f".repeat(40),
    ownerGatePending: false,
    checks: [{ name: "Review Gate", kind: "code-review-gate", state: "PENDING" }],
  });
  const pendingVerdict = evaluatePrReadiness(pendingGatePr);
  assert.equal(pendingVerdict.status, "WAITING");
  assert.equal(pendingVerdict.ownerGatePending, true);

  const failedGatePr = parseGitHubPrSnapshot({
    ...openPr,
    number: 13,
    headSha: "9".repeat(40),
    checks: [{ name: "Review Gate", kind: "code-review-gate", state: "FAILURE" }],
  });
  const failedVerdict = evaluatePrReadiness(failedGatePr);
  assert.equal(failedVerdict.status, "BLOCKED");
  if (failedVerdict.status === "BLOCKED") {
    assert.equal(failedVerdict.tier, "merge-gate");
    assert.deepEqual(failedVerdict.reasons, ["Review Gate failed"]);
  }

  const completedNoConclusion = parseGitHubPrSnapshot({
    ...openPr,
    number: 14,
    headSha: "8".repeat(40),
    checks: [{ name: "CI Status", status: "COMPLETED", conclusion: null }],
  });
  assert.equal(evaluatePrReadiness(completedNoConclusion).status, "BLOCKED");
});

test("optional workItemRef and rich run-result fields", () => {
  const lifecycleNoWorkItem = parseLifecycleEvent({
    schemaVersion: 1,
    eventId: "evt-no-work-item",
    eventType: "stage.completed",
    timestamp: "2026-04-15T00:00:00Z",
    repository: "acme/repo",
    stage: "work-implementation",
    status: "completed",
    traceparent: `00-${"a".repeat(32)}-${"b".repeat(16)}-01`,
    runRef: { id: "99", url: "https://example.com/runs/99", runner: "ubuntu-24.04", attempt: 1 },
    deepLinks: [],
    dispatchMetadata: {},
  });
  assert.equal(lifecycleNoWorkItem.workItemRef, undefined);
  assert.equal(lifecycleNoWorkItem.status, "completed");

  const richRunResult = parseAgentExecutionResult({
    schemaVersion: 1,
    runId: "100",
    stage: "pull-request-review",
    capability: "pull-request-review",
    harness: "claude-code",
    provider: "anthropic",
    model: "claude-sonnet-4-6",
    modelsUsed: ["claude-sonnet-4-6"],
    routing: { workType: "review", capabilityTier: "balanced", enforcement: "catalog-enforced" },
    stopReason: "completed",
    status: "hold",
    durationMs: 1200,
    turnsUsed: 4,
    usage: {
      inputTokens: 10,
      outputTokens: 5,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
      contextWindowTokens: 200_000,
    },
    cost: { amountUsd: 0.01, source: "cli-reported" },
    partition: { id: "shard-1", index: 0, count: 2 },
    harnessProblems: [
      "legacy string fault",
      {
        schemaVersion: 1,
        category: "tool-missing",
        tool: "ripgrep",
        silentFailure: true,
        summary: "rg binary missing in runner PATH",
        runId: "100",
        stage: "work-implementation",
        recordedAt: "2026-04-15T00:05:30Z",
      },
    ],
    discloseLimits: {
      maxTurns: true,
      timeoutMs: 60_000,
      startedAt: "2026-04-15T00:04:00Z",
      deadlineAt: "2026-04-15T00:05:00Z",
      notice: "1m wall-clock cap",
    },
    delivery: { headSha: "a".repeat(40), outcome: "success" },
    recovery: { restoredAt: "2026-04-15T00:05:00Z" },
    rework: { revisionCount: 1, unblockRounds: 0, reverted: false },
    artifacts: { otelPath: "otel.json" },
    recordedAt: "2026-04-15T00:06:00Z",
  });
  assert.equal(richRunResult.status, "hold");
  assert.deepEqual(richRunResult.routing, {
    workType: "review",
    enforcement: "catalog-enforced",
  });
  assert.deepEqual(richRunResult.modelsUsed, ["claude-sonnet-4-6"]);
  assert.equal(richRunResult.partition?.id, "shard-1");
  assert.equal(richRunResult.discloseLimits?.maxTurns, true);
  assert.equal(richRunResult.discloseLimits?.startedAt, "2026-04-15T00:04:00Z");
  assert.equal(richRunResult.discloseLimits?.deadlineAt, "2026-04-15T00:05:00Z");
  assert.deepEqual(richRunResult.harnessProblems, [
    "legacy string fault",
    "[tool-missing/ripgrep] rg binary missing in runner PATH (silent failure)",
  ]);
  assert.equal(richRunResult.structuredHarnessProblems?.length, 1);
  assert.equal(richRunResult.structuredHarnessProblems?.[0]?.category, "tool-missing");
  assert.equal(richRunResult.structuredHarnessProblems?.[0]?.tool, "ripgrep");
  assert.equal(richRunResult.structuredHarnessProblems?.[0]?.silentFailure, true);
  assert.equal(richRunResult.delivery?.headSha, "a".repeat(40));
  assert.equal(richRunResult.recovery?.restoredAt, "2026-04-15T00:05:00Z");
  assert.equal(richRunResult.rework?.revisionCount, 1);
  assert.equal(richRunResult.artifacts?.otelPath, "otel.json");

  const attrs = buildAutomationSpanAttributes({
    stage: "work-implementation",
    harness: "claude-code",
    provider: "anthropic",
    workType: "coding",
    routingEnforcement: "catalog-enforced",
    stopReason: "completed",
    status: "pass",
    runId: "100",
    model: "claude-sonnet-4-6",
    turnsUsed: 4,
    maxTurns: 25,
    costUsd: 0.42,
    durationMs: 1200,
    inputTokens: 10,
    outputTokens: 5,
    entityKind: "pr",
    entityId: "42",
    repository: "acme/repo",
  });
  assert.equal(attrs["automation.max_turns"], 25);
  assert.equal(attrs["automation.cost_usd"], 0.42);
  assert.equal(attrs["automation.entity.kind"], "pr");
  assert.equal(attrs["automation.entity.id"], "42");
  assert.equal(attrs["automation.repository"], "acme/repo");
});

test("parseCanonicalTranscriptEvent keeps error details and rejects a fractional status", () => {
  const errTranscript = parseCanonicalTranscriptEvent({
    schemaVersion: 1,
    sequence: 4,
    timestamp: "2026-12-21T00:00:00Z",
    kind: "error",
    harness: "claude-code",
    isError: true,
    error: { code: "rate_limit", status: 429, message: "Too many requests" },
  });
  assert.deepEqual(errTranscript.error, {
    code: "rate_limit",
    status: 429,
    message: "Too many requests",
  });
  assert.throws(
    () =>
      parseCanonicalTranscriptEvent({
        schemaVersion: 1,
        sequence: 5,
        timestamp: "2026-12-21T00:00:00Z",
        kind: "error",
        harness: "claude-code",
        error: { status: 429.5 },
      }),
    BoundaryParseError,
  );
});

test("parseLifecycleEvent rejects a traceparent that W3C Trace Context calls invalid", () => {
  const traceId = "a".repeat(32);
  const spanId = "b".repeat(16);
  const parse = (traceparent: string) =>
    parseLifecycleEvent({
      schemaVersion: 1,
      eventId: "evt-trace",
      eventType: "stage.completed",
      timestamp: "2026-12-23T00:00:00Z",
      traceparent,
      repository: "acme/app",
      stage: "code-review",
      status: "completed",
      runRef: { id: "1", url: "https://example.com/runs/1", runner: "ubuntu-24.04", attempt: 1 },
      deepLinks: [],
      dispatchMetadata: {},
    });
  const valid = `00-${traceId}-${spanId}-01`;

  assert.equal(parse(valid).traceparent, valid);
  assert.throws(() => parse(`ff-${traceId}-${spanId}-01`), BoundaryParseError);
  assert.throws(() => parse(`00-${"0".repeat(32)}-${spanId}-01`), BoundaryParseError);
  assert.throws(() => parse(`00-${traceId}-${"0".repeat(16)}-01`), BoundaryParseError);
  assert.throws(() => parse(valid.toUpperCase()), BoundaryParseError);
});

test("parseCanonicalTranscriptEvent accepts null metrics and rejects non-numeric ones", () => {
  const parse = (fields: Record<string, unknown>) =>
    parseCanonicalTranscriptEvent({
      schemaVersion: 1,
      sequence: 1,
      timestamp: "2026-12-23T00:00:00Z",
      kind: "session.result",
      harness: "claude-code",
      ...fields,
    });
  const accepted = parse({ costUsd: null, durationMs: 1200 });

  assert.equal(accepted.costUsd, null);
  assert.equal(accepted.durationMs, 1200);
  assert.throws(() => parse({ costUsd: "abc" }), BoundaryParseError);
  assert.throws(() => parse({ durationMs: {} }), BoundaryParseError);
  assert.throws(
    () => parse({ rateLimit: { window: "5h", status: "throttled", utilization: "high" } }),
    BoundaryParseError,
  );
});

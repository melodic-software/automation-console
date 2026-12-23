import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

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
  ConfigValidationError,
  calculateBackoffMs,
  DEFAULT_AUTOMATION_CONFIG,
  DEFAULT_CONFIG_PATH,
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
  loadConfig,
  loadConfigStrict,
  normalizeCapabilityId,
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

function findUpContaining(startDir: string, marker: string): string | null {
  let current = path.resolve(startDir);
  while (true) {
    if (existsSync(path.join(current, marker))) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

const PKG_ROOT = findUpContaining(import.meta.dirname, "package.json") ?? "";
assert.ok(PKG_ROOT, "Could not locate automation-console package root");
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
  assert.deepEqual([...EFFORT_LEVELS], autoDefs.effort?.enum);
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
  const sumDefs = summary.$defs as Record<string, { enum: string[] }>;
  assert.deepEqual([...REMEDIATION_KINDS], sumDefs.remediationKind?.enum);

  const otel = readMirroredSchema("otel-span.schema.json");
  assert.ok(Array.isArray(otel.required) && otel.required.includes("resourceSpans"));
  assert.equal(DEFAULT_PR_PIPELINE_STAGE_ORDER.length, 4);
  assert.equal(inferWorkTypeForStage("pull-request-review"), "review");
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

test("loadConfig validates repo automation.json and rejects divergent payloads", () => {
  assert.equal(DEFAULT_CONFIG_PATH, "automation.json");
  const repoAutomationPath = path.join(PKG_ROOT, "automation.json");
  assert.equal(existsSync(repoAutomationPath), true);
  const repoJson = readFileSync(repoAutomationPath, "utf8");
  const parsedRepo = loadConfigStrict(repoJson);
  assert.equal(parsedRepo.stages["code-review"]?.enabled, true);
  assert.equal(parsedRepo.checks.ratchets.banEnvScripts, "error");

  const valid = loadConfig({
    jsonText: JSON.stringify({
      schemaVersion: 1,
      stages: {
        "work-triage": { enabled: true },
        "merge-risk": { enabled: false },
      },
      execution: {
        catalogRef: "standards/components/model-routing/catalog.json",
        policy: { blockedCapabilityTiers: ["fast"] },
        defaultHarness: "claude-code",
        stages: {
          "security-review": {
            harness: "codex-cli",
            model: "gpt-5",
            profile: { capabilityTier: "frontier" },
          },
        },
      },
      workAdmission: { enabled: true, lowWater: 2, highWater: 6 },
    }),
    strict: true,
  });
  assert.equal(valid.workAdmission.highWater, 6);
  assert.equal(valid.stages["merge-risk"]?.enabled, false);

  const validCascade = loadConfig({
    jsonText: JSON.stringify({
      schemaVersion: 1,
      policyCascade: {
        enabled: true,
        repoPolicyPath: "docs/review/policy.md",
        failClosedOnSelfEdit: true,
        breakGlassLabels: ["break-glass"],
      },
    }),
    strict: true,
  });
  assert.equal(validCascade.policy.path, DEFAULT_CONFIG_PATH);

  for (const badCascade of [
    { enabled: "false", repoPolicyPath: 42 },
    { breakGlassLabels: ["break-glass", "break-glass"] },
    { unknownField: true },
  ]) {
    assert.throws(
      () =>
        loadConfig({
          jsonText: JSON.stringify({ schemaVersion: 1, policyCascade: badCascade }),
          strict: true,
        }),
      ConfigValidationError,
    );
  }

  assert.throws(
    () =>
      loadConfig({
        jsonText: JSON.stringify({
          schemaVersion: 1,
          reviewers: ["platform-team"],
        }),
        strict: true,
      }),
    ConfigValidationError,
  );
  assert.throws(
    () =>
      loadConfig({
        jsonText: JSON.stringify({ schemaVersion: 1, unknownField: true }),
        strict: true,
      }),
    ConfigValidationError,
  );
  const customRatchets = loadConfigStrict({
    schemaVersion: 1,
    checks: { ratchets: { contextBudgetsKb: { "CUSTOM.md": 12 } } },
    investigation: { enabled: false, branchPrefix: "investigate/case-" },
    implementation: { inlineRefine: { enabled: false } },
    simplification: {
      cadence: { kind: "commit-count", threshold: 10 },
      trigger: "pre-review",
      everyMerges: 10,
      intervalHours: 12,
    },
    dependabot: {
      autoTierEnabled: false,
      reviewOnlyDependencies: ["typescript"],
      protectedPathPrefixes: [".github/"],
    },
    capabilities: {
      review: {
        enabled: true,
        activities: { comment: { enabled: true, effect: "comment" } },
      },
    },
  });
  assert.equal(customRatchets.checks.ratchets.contextBudgetsKb["CUSTOM.md"], 12);
  assert.equal(customRatchets.investigation.branchPrefix, "investigate/case-");
  assert.equal(customRatchets.implementation.inlineRefine.enabled, false);
  assert.equal(customRatchets.simplification.everyMerges, 10);
  assert.deepEqual(customRatchets.dependabot.protectedPathPrefixes, [".github/"]);
  assert.equal(customRatchets.capabilities.review?.activities?.comment?.effect, "comment");
  assert.throws(
    () =>
      loadConfigStrict({
        schemaVersion: 1,
        checks: { ratchets: { unknownRatchet: true } },
      }),
    ConfigValidationError,
  );
  assert.throws(
    () =>
      loadConfigStrict({
        schemaVersion: 1,
        checks: { ratchets: { contextBudgetsKb: { bad: 0 } } },
      }),
    ConfigValidationError,
  );

  const fromJsonTextOpt = loadConfigStrict({
    jsonText: JSON.stringify({ schemaVersion: 1 }),
  });
  assert.deepEqual(fromJsonTextOpt.stages, DEFAULT_AUTOMATION_CONFIG.stages);
});

test("PR readiness, stack frontier, and HTTP retry helpers behave deterministically", () => {
  const readyPr = parseGitHubPrSnapshot({
    number: 10,
    headSha: "d".repeat(40),
    baseRef: "main",
    state: "OPEN",
    isDraft: false,
    mergeable: "MERGEABLE",
    reviewDecision: "APPROVED",
    checks: [{ name: "CI Status", kind: "check", state: "SUCCESS" }],
    unresolvedThreads: [],
  });
  const blockedPr = parseGitHubPrSnapshot({
    number: 11,
    headSha: "e".repeat(40),
    baseRef: "main",
    state: "OPEN",
    isDraft: false,
    mergeable: "CONFLICTING",
    reviewDecision: "APPROVED",
    checks: [],
    unresolvedThreads: [],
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
    number: 12,
    headSha: "f".repeat(40),
    baseRef: "main",
    state: "OPEN",
    isDraft: false,
    mergeable: "MERGEABLE",
    reviewDecision: "APPROVED",
    ownerGatePending: false,
    checks: [{ name: "Review Gate", kind: "code-review-gate", state: "PENDING" }],
    unresolvedThreads: [],
  });
  const pendingVerdict = evaluatePrReadiness(pendingGatePr);
  assert.equal(pendingVerdict.status, "WAITING");
  assert.equal(pendingVerdict.ownerGatePending, true);

  const failedGatePr = parseGitHubPrSnapshot({
    number: 13,
    headSha: "9".repeat(40),
    baseRef: "main",
    state: "OPEN",
    isDraft: false,
    mergeable: "MERGEABLE",
    reviewDecision: "APPROVED",
    checks: [{ name: "Review Gate", kind: "code-review-gate", state: "FAILURE" }],
    unresolvedThreads: [],
  });
  const failedVerdict = evaluatePrReadiness(failedGatePr);
  assert.equal(failedVerdict.status, "BLOCKED");
  if (failedVerdict.status === "BLOCKED") {
    assert.equal(failedVerdict.tier, "merge-gate");
    assert.deepEqual(failedVerdict.reasons, ["Review Gate failed"]);
  }

  const completedNoConclusion = parseGitHubPrSnapshot({
    number: 14,
    headSha: "8".repeat(40),
    baseRef: "main",
    state: "OPEN",
    isDraft: false,
    mergeable: "MERGEABLE",
    reviewDecision: "APPROVED",
    checks: [{ name: "CI Status", status: "COMPLETED", conclusion: null }],
    unresolvedThreads: [],
  });
  assert.equal(evaluatePrReadiness(completedNoConclusion).status, "BLOCKED");
});

test("synced schemas, optional workItemRef, explicitStages, and rich run-result fields", () => {
  assert.equal(DEFAULT_AUTOMATION_CONFIG.workTracking.statusField, "Work status");
  assert.equal(inferWorkTypeForStage("security-review"), "security");
  assert.equal(normalizeCapabilityId("implement-work-item"), "work-implementation");
  assert.equal(normalizeCapabilityId("work-implementation"), "work-implementation");

  const config = loadConfigStrict({
    schemaVersion: 1,
    stages: {
      implementation: { enabled: true },
      simplification: { enabled: false },
    },
    checks: {
      runChecks: { pyright: true, dotnetFormat: true, shellGlobs: ["dot_bash*", "bin/*"] },
      staticAnalysis: { mode: "enforcing" },
      ratchets: { requireShaPinsStrict: true },
    },
  });
  assert.deepEqual(config.checks.runChecks, {
    pyright: true,
    dotnetFormat: true,
    shellGlobs: ["dot_bash*", "bin/*"],
  });
  assert.deepEqual(config.checks.staticAnalysis, { mode: "enforcing" });
  assert.equal(config.checks.ratchets.requireShaPinsStrict, true);
  assert.deepEqual(
    Object.keys(config.explicitStages).sort((a, b) => a.localeCompare(b)),
    ["code-simplification", "work-implementation"],
  );
  assert.equal(config.explicitStages["work-implementation"]?.enabled, true);
  assert.equal(config.explicitStages["code-simplification"]?.enabled, false);

  assert.throws(
    () =>
      loadConfig({
        raw: { schemaVersion: 1, checks: { ratchets: { requireShaPin: true } } },
      }),
    ConfigValidationError,
  );
  const tolerantConfig = loadConfig({
    raw: { schemaVersion: 1, checks: { ratchets: { requireShaPin: true } } },
    strict: false,
  });
  assert.equal(tolerantConfig.checks.ratchets.requireShaPinsStrict, undefined);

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
    discloseLimits: { maxTurns: true, timeoutMs: 60_000 },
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

test("automation-config parser parity covers mutation, customChecks, statefulVerification, mcpServers, specialized stages, and transcript error", () => {
  const full = loadConfigStrict({
    schemaVersion: 1,
    checks: {
      mutation: {
        setupCommand: "npm ci",
        coveringTestCommand: "npm test",
        mutateGlobs: ["src/**/*.ts"],
        excludePaths: ["src/**/*.test.ts"],
        partitionRules: [
          {
            name: "core",
            paths: ["src/shared/**"],
            excludePaths: ["src/shared/*.test.ts"],
            maxMutants: 25,
          },
        ],
        maxMutants: 100,
        maxMutantsPerPartition: 25,
        timeoutMs: 60_000,
      },
      customChecks: [
        { id: "arch-check", command: "npm run test:arch", mode: "enforcing", paths: ["src/**"] },
      ],
      statefulVerification: { command: "npm run verify", mode: "web", seedFlag: "--seed" },
    },
    execution: {
      mcpServers: [
        {
          name: "github-mcp",
          transport: "stdio",
          command: "npx",
          args: ["-y", "github-mcp"],
          envSecretRefs: ["GH_TOKEN"],
          allowedStages: ["code-review"],
        },
      ],
    },
    stages: {
      mutationTesting: {
        enabled: true,
        mutateGlobs: ["src/slices/**"],
        maxMutants: 40,
        timeoutMs: 120_000,
      },
      scanArchitecture: {
        enabled: true,
        maxOpenIssues: 10,
        maxProposalsPerRun: 3,
        cadenceDays: 14,
        labels: ["architecture"],
        telemetrySummaryEnabled: true,
        telemetrySummaryPath: "artifacts/summary.json",
        sealPublicKey: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAA",
      },
    },
  });

  assert.equal(full.checks.mutation?.maxMutants, 100);
  assert.equal(full.checks.mutation?.partitionRules?.[0]?.name, "core");
  assert.equal(full.checks.customChecks?.[0]?.id, "arch-check");
  assert.equal(full.checks.customChecks?.[0]?.mode, "enforcing");
  assert.equal(full.checks.statefulVerification?.mode, "web");
  assert.equal(full.checks.statefulVerification?.seedFlag, "--seed");
  assert.equal(full.execution.mcpServers?.[0]?.name, "github-mcp");
  assert.deepEqual(full.execution.mcpServers?.[0]?.envSecretRefs, ["GH_TOKEN"]);
  assert.equal(full.execution.stages["mutation-testing"]?.maxMutants, 40);
  assert.deepEqual(full.execution.stages["mutation-testing"]?.mutateGlobs, ["src/slices/**"]);
  assert.equal(full.execution.stages["architecture-scanning"]?.maxOpenIssues, 10);
  assert.equal(full.execution.stages["architecture-scanning"]?.cadenceDays, 14);
  assert.equal(full.execution.stages["architecture-scanning"]?.telemetrySummaryEnabled, true);
  assert.deepEqual(full.execution.stages["architecture-scanning"]?.labels, ["architecture"]);

  assert.throws(
    () =>
      loadConfigStrict({
        schemaVersion: 1,
        checks: { customChecks: [{ id: "Bad_Id", command: "echo hi" }] },
      }),
    ConfigValidationError,
  );
  assert.throws(
    () =>
      loadConfigStrict({
        schemaVersion: 1,
        checks: { statefulVerification: { command: "npm run verify", mode: "desktop" } },
      }),
    ConfigValidationError,
  );
  assert.throws(
    () =>
      loadConfigStrict({
        schemaVersion: 1,
        execution: {
          mcpServers: [{ name: "srv", transport: "stdio", envSecretRefs: ["lowercase_bad"] }],
        },
      }),
    ConfigValidationError,
  );
  assert.throws(
    () =>
      loadConfigStrict({
        schemaVersion: 1,
        stages: { scanArchitecture: { maxOpenIssues: 500 } },
      }),
    ConfigValidationError,
  );
  assert.throws(
    () =>
      loadConfig({
        schemaVersion: 1,
        checks: { customChecks: [{ id: 123, command: "echo ok" }] },
      }),
    (err: unknown) =>
      err instanceof ConfigValidationError &&
      err.rejections.length === 1 &&
      err.rejections[0]?.code === "invalid-string",
    "non-string required customCheck.id must emit a single type rejection without duplicate missing-required-field",
  );
  assert.throws(
    () =>
      loadConfig({
        schemaVersion: 1,
        checks: { mutation: { partitionRules: [{ paths: 123 }] } },
      }),
    (err: unknown) =>
      err instanceof ConfigValidationError &&
      err.rejections.length === 1 &&
      err.rejections[0]?.code === "invalid-string-array",
    "non-array mutation partitionRules.paths must emit a single rejection without duplicate missing-required-field",
  );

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

  assert.equal(DEFAULT_AUTOMATION_CONFIG.execution.stages["work-triage"]?.maxTurns, 25);
  assert.equal(DEFAULT_AUTOMATION_CONFIG.execution.stages["code-review"]?.maxTurns, 35);
  assert.equal(DEFAULT_AUTOMATION_CONFIG.execution.stages["security-review"]?.maxTurns, 40);
  assert.equal(DEFAULT_AUTOMATION_CONFIG.execution.stages["work-implementation"]?.maxTurns, 80);
  assert.equal(
    DEFAULT_AUTOMATION_CONFIG.execution.stages["work-implementation"]?.prePushSimplify,
    false,
  );
  assert.equal(DEFAULT_AUTOMATION_CONFIG.execution.stages["pull-request-unblocking"]?.maxTurns, 60);
  assert.equal(DEFAULT_AUTOMATION_CONFIG.stages["spec-verify"]?.enabled, false);
  assert.equal(DEFAULT_AUTOMATION_CONFIG.implementation.inlineRefine.enabled, false);
});

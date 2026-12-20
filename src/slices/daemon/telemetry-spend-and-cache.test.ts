import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { deriveTraceContext } from "../../shared/contracts/index.ts";
import { computeKpiRollup } from "../../shared/kpi-rollup.ts";
import {
  AUTOMATION_LIFECYCLE_STAGES,
  resolveAiWorkflowCategory,
  summarizeLifecycleStages,
} from "../dashboard/index.ts";
import { computeFleetStatus } from "../status/index.ts";
import { queryTraces } from "../trace/index.ts";
import {
  AI_WORKFLOW_MAP,
  createGitHubEtagClient,
  createTelemetryCollector,
  DEFAULT_MAX_ARTIFACT_PAGES,
  DEFAULT_MAX_COLD_ARTIFACTS_PER_REPO,
  loadArtifactDiskCache,
  MAX_ARTIFACT_CACHE_SIZE,
  mapWorkflowRunsToEvents,
  normalizeArtifactRecord,
  resolveDefaultArtifactCachePath,
  saveArtifactDiskCache,
} from "./index.ts";
import { buildTestZip } from "./test-zip.ts";

test("createTelemetryCollector paginates /actions/artifacts?per_page=100 up to maxArtifactPages and stops early on expired/pre-cutoff pages", async () => {
  assert.equal(DEFAULT_MAX_ARTIFACT_PAGES, 10);
  assert.equal(DEFAULT_MAX_COLD_ARTIFACTS_PER_REPO, 200);
  assert.equal(MAX_ARTIFACT_CACHE_SIZE, 6000);

  const page2OtelZip = buildTestZip([
    {
      name: "otel.jsonl",
      content: `${JSON.stringify({
        kind: "lane-outcome",
        lane: "pr-run-plugin-evals",
        stage: "evals",
        outcome: "success",
        runId: 7701,
        credential: {
          role: "eval-primary",
          kind: "oauth",
          secret: "CLAUDE_EVAL_OAUTH_TOKEN",
        },
        tokenUsage: {
          inputTokens: 15_000,
          outputTokens: 4_000,
          cacheReadTokens: 8_000,
          cache_creation_input_tokens: 3_500,
          costUsd: 0.42,
        },
        models: ["claude-sonnet-4-6"],
        recordedAt: "2026-12-10T10:00:00Z",
      })}\n`,
    },
  ]);

  const artifactPagesRequested: string[] = [];

  const page1Artifacts = Array.from({ length: 100 }, (_, idx) => ({
    id: 10_000 + idx,
    name: `ci-build-log-${idx}`,
    expired: false,
    updated_at: "2026-12-10T11:00:00Z",
  }));
  const page2Artifacts = [
    {
      id: 20_001,
      name: "automation-otel-evals-7701",
      expired: false,
      updated_at: "2026-12-10T10:00:00Z",
      workflow_run: { id: 7701 },
    },
    ...Array.from({ length: 99 }, (_, idx) => ({
      id: 20_100 + idx,
      name: `ci-build-log-p2-${idx}`,
      expired: false,
      updated_at: "2026-12-10T09:30:00Z",
    })),
  ];
  const page3Artifacts = Array.from({ length: 100 }, (_, idx) => ({
    id: 30_000 + idx,
    name: `automation-otel-old-${idx}`,
    expired: true,
    updated_at: "2026-12-01T00:00:00Z",
  }));

  const client = createGitHubEtagClient({
    token: "ghs_paginated_artifacts_token",
    fetchImpl: async (url, init) => {
      const target = String(url);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      if (target.includes("/actions/artifacts?")) {
        artifactPagesRequested.push(target);
        const pageNum = Number(new URL(target).searchParams.get("page") ?? "1");
        const tag = `"arts-p${pageNum}"`;
        if (headers["if-none-match"] === tag) {
          return new Response(null, { status: 304, headers: { etag: tag } });
        }
        const payload =
          pageNum === 1
            ? page1Artifacts
            : pageNum === 2
              ? page2Artifacts
              : pageNum === 3
                ? page3Artifacts
                : [];
        return new Response(JSON.stringify({ total_count: 500, artifacts: payload }), {
          status: 200,
          headers: { etag: tag },
        });
      }
      if (target.endsWith("/actions/artifacts/20001/zip")) {
        return new Response(Buffer.from(page2OtelZip), { status: 200 });
      }
      if (target.includes("/actions/runs") || target.includes("/actions/workflows/")) {
        return new Response(JSON.stringify({ workflow_runs: [] }), {
          status: 200,
        });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    },
  });

  const collector = createTelemetryCollector({ client });
  const events = await collector.collectCycle({
    targets: [{ owner: "acme", repo: "active" }],
    snapshots: [],
    observedAt: "2026-12-10T12:00:00Z",
  });

  assert.equal(
    artifactPagesRequested.length,
    3,
    "must paginate past page 1 to find page-2 automation-otel artifact and stop early on page-3 all-expired page",
  );
  assert.match(artifactPagesRequested[0] ?? "", /per_page=100&page=1/u);
  assert.match(artifactPagesRequested[1] ?? "", /per_page=100&page=2/u);
  assert.match(artifactPagesRequested[2] ?? "", /per_page=100&page=3/u);

  const rollup = computeKpiRollup(events, {
    generatedAt: "2026-12-10T12:00:00Z",
  });
  assert.equal(rollup.tokenUsage.totalInputTokens, 15_000);
  assert.equal(rollup.tokenUsage.totalOutputTokens, 4_000);
  assert.equal(rollup.tokenUsage.totalCacheReadTokens, 8_000);
  assert.equal(rollup.tokenUsage.totalCacheCreationTokens, 3_500);
  assert.equal(rollup.tokenUsage.totalCostUsd, 0.42);
  assert.equal(rollup.spendByCategory.evals.costUsd, 0.42);
  assert.equal(rollup.spendByCredential.CLAUDE_EVAL_OAUTH_TOKEN?.costUsd, 0.42);
  assert.equal(rollup.spendByModel["claude-sonnet-4-6"]?.costUsd, 0.42);
});

test("artifact disk cache persists across collector restarts, prunes expired/corrupt lines, respects XDG_STATE_HOME, and degrades gracefully", async () => {
  assert.equal(
    resolveDefaultArtifactCachePath({ XDG_STATE_HOME: "/tmp/custom-state" }),
    path.join("/tmp/custom-state", "automation-console", "artifact-cache.jsonl"),
  );

  const tempDir = mkdtempSync(path.join(tmpdir(), "fm-art-cache-"));
  const cacheFilePath = path.join(tempDir, "artifact-cache.jsonl");
  try {
    const now = Date.parse("2026-12-10T12:00:00Z");
    const otelZip = buildTestZip([
      {
        name: "telemetry.jsonl",
        content: `${JSON.stringify({
          kind: "lane-outcome",
          lane: "work-implementation",
          stage: "work",
          outcome: "failure",
          failureClass: "max-turns",
          stopReason: "error_max_turns",
          handoff: true,
          handoffReason: "quota-exhausted",
          credential: "CLAUDE_PRIMARY_KEY",
          turns: 40,
          maxTurns: 40,
          models: ["claude-opus-4-6"],
          runId: 8801,
          costUsd: 1.5,
          usage: {
            input: 20_000,
            output: 5_000,
            cacheRead: 10_000,
            cacheCreation: 4_000,
          },
          recordedAt: "2026-12-10T11:00:00Z",
        })}\n`,
      },
    ]);

    let zipDownloads = 0;
    const makeClient = (includeArtifactInList: boolean) =>
      createGitHubEtagClient({
        token: "ghs_disk_cache_token",
        fetchImpl: async (url) => {
          const target = String(url);
          if (target.includes("/actions/artifacts?")) {
            return new Response(
              JSON.stringify({
                artifacts: includeArtifactInList
                  ? [
                      {
                        id: 40_001,
                        name: "automation-otel-work-8801",
                        expired: false,
                        updated_at: "2026-12-10T11:00:00Z",
                        workflow_run: { id: 8801 },
                      },
                    ]
                  : [],
              }),
              { status: 200 },
            );
          }
          if (target.endsWith("/actions/artifacts/40001/zip")) {
            zipDownloads += 1;
            return new Response(Buffer.from(otelZip), { status: 200 });
          }
          if (target.includes("/actions/runs") || target.includes("/actions/workflows/")) {
            return new Response(JSON.stringify({ workflow_runs: [] }), {
              status: 200,
            });
          }
          return new Response(JSON.stringify([]), { status: 200 });
        },
      });

    const collector1 = createTelemetryCollector({
      client: makeClient(true),
      cacheFilePath,
      nowMs: () => now,
    });
    await collector1.collectCycle({
      targets: [{ owner: "acme", repo: "svc" }],
      snapshots: [],
      observedAt: "2026-12-10T12:00:00Z",
    });
    assert.equal(zipDownloads, 1);

    const existingRaw = readFileSync(cacheFilePath, "utf8");
    const expiredEntry = JSON.stringify({
      schemaVersion: 1,
      id: 39_999,
      repository: "acme/svc",
      cachedAtMs: now - 10 * 24 * 60 * 60 * 1000,
      records: [{ kind: "lane-outcome", lane: "work-implementation", costUsd: 99 }],
      spanRunIds: [],
      laneOutcomeRunIds: [],
    });
    writeFileSync(cacheFilePath, `${existingRaw}not-json-corrupt-line\n${expiredEntry}\n`, "utf8");

    const collector2 = createTelemetryCollector({
      client: makeClient(false),
      cacheFilePath,
      nowMs: () => now + 60_000,
    });
    assert.equal(collector2.getArtifactCacheSize(), 1);
    const eventsAfterRestart = await collector2.collectCycle({
      targets: [{ owner: "acme", repo: "svc" }],
      snapshots: [],
      observedAt: "2026-12-10T12:01:00Z",
    });
    assert.equal(
      zipDownloads,
      1,
      "restart must hydrate cached artifact from disk with zero ZIP re-downloads",
    );
    const rollup = computeKpiRollup(eventsAfterRestart, {
      generatedAt: "2026-12-10T12:01:00Z",
    });
    assert.equal(rollup.tokenUsage.totalCacheCreationTokens, 4_000);
    assert.equal(rollup.wasteSummary.maxTurnsCount, 1);
    assert.equal(rollup.wasteSummary.maxTurnsCostUsd, 1.5);
    assert.equal(rollup.wasteSummary.fallbackHandoffCount, 1);
    assert.equal(rollup.wasteSummary.handoffReasons["quota-exhausted"], 1);

    const loaded = loadArtifactDiskCache({
      filePath: cacheFilePath,
      maxEntries: 1,
      nowMs: () => now,
    });
    assert.equal(loaded.length, 1);

    const warnings: string[] = [];
    const savedBad = saveArtifactDiskCache({
      filePath: path.join(cacheFilePath, "impossible-child.jsonl"),
      entries: loaded,
      nowMs: () => now,
      onWarning: (_repo, msg) => warnings.push(msg),
    });
    assert.equal(savedBad, false);
    assert.equal(warnings.length, 1);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("normalizeArtifactRecord preserves new OTel fields, normalizes object credentials, and strips raw secrets", () => {
  const fromObjectCred = normalizeArtifactRecord({
    lane: "upstream-apply-changelog",
    stage: "maintenance",
    outcome: "failure",
    credential: {
      role: "maint-role",
      kind: "api-key",
      secret: "ANTHROPIC_MAINT_KEY",
    },
    tokenUsage: {
      inputTokens: 1000,
      outputTokens: 250,
      cacheReadTokens: 500,
      cacheCreationTokens: 300,
      costUsd: 0.11,
    },
    stop_reason: "error_max_turns",
    fallback_reason: "rate-limit",
    failure_class: "max-turns",
    handoff: true,
    handoff_reason: "quota-exhausted",
    turns: 25,
    max_turns: 25,
    model: "claude-sonnet-4-6",
  });

  assert.equal(fromObjectCred.kind, "lane-outcome");
  assert.equal(fromObjectCred.credential, "ANTHROPIC_MAINT_KEY");
  assert.equal(fromObjectCred.spendCategory, "maintenance");
  assert.deepEqual(fromObjectCred.usage, {
    input: 1000,
    output: 250,
    cacheRead: 500,
    cacheCreation: 300,
  });
  assert.equal(fromObjectCred.stopReason, "error_max_turns");
  assert.equal(fromObjectCred.fallbackReason, "rate-limit");
  assert.equal(fromObjectCred.failureClass, "max-turns");
  assert.equal(fromObjectCred.handoff, true);
  assert.equal(fromObjectCred.handoffReason, "quota-exhausted");
  assert.equal(fromObjectCred.turns, 25);
  assert.equal(fromObjectCred.maxTurns, 25);
  assert.deepEqual(fromObjectCred.models, ["claude-sonnet-4-6"]);

  const leakedSecret = normalizeArtifactRecord({
    kind: "lane-outcome",
    lane: "work-implementation",
    credential: "sk-ant-api03-super-secret-token-value",
  });
  assert.equal("credential" in leakedSecret, false);

  const roleFallback = normalizeArtifactRecord({
    kind: "lane-outcome",
    lane: "pr-run-plugin-evals",
    credential: { role: "eval-bot", secret: "ghp_rawSecretLeakValue12345" },
  });
  assert.equal(roleFallback.credential, "eval-bot");
  assert.equal(roleFallback.spendCategory, "evals");
});

test("evals and all scheduled AI maintenance workflows map into KPI breakdowns while keeping 7 core lifecycle stages intact", () => {
  const expectedAiWorkflows: readonly (readonly [string, "evals" | "maintenance"])[] = [
    ["pr-run-plugin-evals", "evals"],
    ["upstream-apply-changelog", "maintenance"],
    ["run-mutation-tests", "maintenance"],
    ["tidy-code", "maintenance"],
    ["scan-architecture", "maintenance"],
    ["measure-skill-edit", "maintenance"],
    ["file-demotion-issues", "maintenance"],
  ];

  for (const [stem, category] of expectedAiWorkflows) {
    assert.equal(AI_WORKFLOW_MAP[stem]?.category, category);
    assert.equal(resolveAiWorkflowCategory("", stem), category);
  }

  const runs = expectedAiWorkflows.map(([stem], idx) => ({
    id: 6000 + idx,
    path: `.github/workflows/${stem}.yml`,
    status: "completed",
    conclusion: "success",
    run_started_at: "2026-12-10T09:00:00Z",
    updated_at: "2026-12-10T09:01:00Z",
  }));
  const events = mapWorkflowRunsToEvents({
    runs,
    repoKey: "acme/plugins",
    artifactSpanRunIds: new Set(),
    artifactLaneOutcomeRunIds: new Set(),
    observedAt: "2026-12-10T10:00:00Z",
  });

  const rollup = computeKpiRollup(events, {
    generatedAt: "2026-12-10T10:00:00Z",
  });
  assert.equal(rollup.spendByCategory.evals.runs, 1);
  assert.equal(rollup.spendByCategory.maintenance.runs, 6);
  assert.equal(rollup.spendByLane.length, 7);

  const traces = queryTraces(events, { observedAt: "2026-12-10T10:00:00Z" });
  const status = computeFleetStatus([], { observedAt: "2026-12-10T10:00:00Z" });
  const stages = summarizeLifecycleStages(traces, status, rollup);
  assert.equal(stages.length, 7);
  assert.equal(AUTOMATION_LIFECYCLE_STAGES.length, 7);
  for (const stage of stages) {
    assert.equal(
      stage.spanCount,
      0,
      `auxiliary AI workflows must not pollute core stage ${stage.id}`,
    );
  }
});

test("computeKpiRollup excludes nonterminal lifecycle events from run/repeat/failure totals, counts hyphenated max-turns, and strips secret-like credentials", async () => {
  const ctx = deriveTraceContext({
    runId: "9501",
    runAttempt: 1,
    stage: "work",
  });
  const sharedRef = {
    id: "9501",
    url: "https://github.com/acme/service/actions/runs/9501",
    runner: "ubuntu-24.04",
    attempt: 1,
  };
  const lifecycleEvents = [
    {
      schemaVersion: 1,
      eventId: "lc-1",
      eventType: "stage.queued",
      timestamp: "2026-12-16T01:00:00Z",
      traceparent: ctx.traceparent,
      repository: "acme/service",
      stage: "work",
      status: "queued",
      runRef: sharedRef,
      dispatchMetadata: {},
    },
    {
      schemaVersion: 1,
      eventId: "lc-2",
      eventType: "stage.started",
      timestamp: "2026-12-16T01:00:05Z",
      traceparent: ctx.traceparent,
      repository: "acme/service",
      stage: "work",
      status: "running",
      runRef: sharedRef,
      dispatchMetadata: {},
    },
    {
      schemaVersion: 1,
      eventId: "lc-3",
      eventType: "stage.completed",
      timestamp: "2026-12-16T01:01:05Z",
      traceparent: ctx.traceparent,
      repository: "acme/service",
      stage: "work",
      status: "completed",
      runRef: sharedRef,
      dispatchMetadata: {},
    },
  ];

  const lcRollup = computeKpiRollup(lifecycleEvents, {
    generatedAt: "2026-12-16T01:02:00Z",
  });
  assert.equal(lcRollup.workflowSkipRepeat.totalRuns, 1);
  assert.equal(lcRollup.workflowSkipRepeat.repeatRuns, 0);
  assert.equal(lcRollup.wasteSummary.failedRunCostUsd, 0);
  assert.equal(lcRollup.spendByLane[0]?.failedRuns, 0);

  const traces = queryTraces(lifecycleEvents, {
    observedAt: "2026-12-16T01:02:00Z",
  });
  assert.equal(traces.traces.length, 1);
  assert.equal(traces.traces[0]?.spans.length, 1);
  assert.equal(traces.traces[0]?.spans[0]?.status, "success");

  for (const leak of [
    ["AKIA", "IOSFODNN7EXAMPLE"].join(""),
    "a".repeat(64),
    "Bearer secretToken",
  ]) {
    const scrubbed = normalizeArtifactRecord({
      kind: "lane-outcome",
      lane: "work",
      credential: leak,
    });
    assert.equal("credential" in scrubbed, false);
  }

  const maxTurnsRollup = computeKpiRollup(
    [
      {
        schemaVersion: 1,
        runId: "9502",
        stage: "work",
        status: "fail",
        failureClass: "incomplete",
        stopReason: "max-turns",
        usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 0 },
        cost: { amountUsd: 1.75, source: "api" },
      },
    ],
    { generatedAt: "2026-12-16T01:02:00Z" },
  );
  assert.equal(maxTurnsRollup.wasteSummary.maxTurnsCount, 1);
  assert.equal(maxTurnsRollup.wasteSummary.maxTurnsCostUsd, 1.75);

  const parallelPartitionsRollup = computeKpiRollup(
    [
      {
        schemaVersion: 1,
        runId: "9601",
        stage: "review",
        partition: { index: 0, count: 2, id: "part-0" },
        status: "pass",
        usage: { inputTokens: 100, outputTokens: 10, cacheReadTokens: 0 },
        cost: { amountUsd: 0.25, source: "api" },
      },
      {
        schemaVersion: 1,
        runId: "9601",
        stage: "review",
        partition: { index: 1, count: 2, id: "part-1" },
        status: "pass",
        usage: { inputTokens: 200, outputTokens: 20, cacheReadTokens: 0 },
        cost: { amountUsd: 0.5, source: "api" },
      },
    ],
    { generatedAt: "2026-12-16T01:02:00Z" },
  );
  assert.equal(parallelPartitionsRollup.workflowSkipRepeat.totalRuns, 1);
  assert.equal(parallelPartitionsRollup.workflowSkipRepeat.repeatRuns, 0);
  assert.equal(parallelPartitionsRollup.tokenUsage.totalCostUsd, 0.75);

  for (const [label, filesFirst] of [
    ["lifecycle before run-result", true],
    ["run-result before lifecycle", false],
  ] as const) {
    const artZip = buildTestZip(
      filesFirst
        ? [
            {
              name: "a-lifecycle.jsonl",
              content: `${JSON.stringify({
                schemaVersion: 1,
                eventId: "lc-term",
                eventType: "stage.completed",
                timestamp: "2026-12-16T02:00:00Z",
                traceparent: ctx.traceparent,
                repository: "acme/service",
                stage: "work",
                status: "completed",
                runRef: sharedRef,
                dispatchMetadata: { capability: "work-implementation" },
              })}\n`,
            },
            {
              name: "b-run-result.json",
              content: JSON.stringify({
                schemaVersion: 1,
                runId: "9501",
                runAttempt: 1,
                traceId: ctx.traceId,
                spanId: ctx.spanId,
                capability: "work-implementation",
                stage: "work",
                status: "pass",
                harness: "claude-code",
                provider: "anthropic",
                model: "claude-sonnet-4-6",
                routing: {
                  workType: "coding",
                  capabilityTier: "balanced",
                  enforcement: "catalog-enforced",
                },
                stopReason: "completed",
                usage: {
                  inputTokens: 1200,
                  outputTokens: 300,
                  cacheReadTokens: 100,
                  cacheWriteTokens: 0,
                  reasoningTokens: 0,
                  contextWindowTokens: 200_000,
                },
                cost: { amountUsd: 0.85, source: "api" },
                durationMs: 4200,
                turnsUsed: 3,
                recordedAt: "2026-12-16T02:00:00Z",
              }),
            },
          ]
        : [
            {
              name: "a-run-result.json",
              content: JSON.stringify({
                schemaVersion: 1,
                runId: "9501",
                runAttempt: 1,
                traceId: ctx.traceId,
                spanId: ctx.spanId,
                capability: "work-implementation",
                stage: "work",
                status: "pass",
                harness: "claude-code",
                provider: "anthropic",
                model: "claude-sonnet-4-6",
                routing: {
                  workType: "coding",
                  capabilityTier: "balanced",
                  enforcement: "catalog-enforced",
                },
                stopReason: "completed",
                usage: {
                  inputTokens: 1200,
                  outputTokens: 300,
                  cacheReadTokens: 100,
                  cacheWriteTokens: 0,
                  reasoningTokens: 0,
                  contextWindowTokens: 200_000,
                },
                cost: { amountUsd: 0.85, source: "api" },
                durationMs: 4200,
                turnsUsed: 3,
                recordedAt: "2026-12-16T02:00:00Z",
              }),
            },
            {
              name: "b-lifecycle.jsonl",
              content: `${JSON.stringify({
                schemaVersion: 1,
                eventId: "lc-term",
                eventType: "stage.completed",
                timestamp: "2026-12-16T02:00:00Z",
                traceparent: ctx.traceparent,
                repository: "acme/service",
                stage: "work",
                status: "completed",
                runRef: sharedRef,
                dispatchMetadata: { capability: "work-implementation" },
              })}\n`,
            },
          ],
    );
    const collector = createTelemetryCollector({
      cacheFilePath: null,
      client: createGitHubEtagClient({
        token: "ghs_test_token",
        fetchImpl: async (url) => {
          const u = String(url);
          if (u.includes("/actions/artifacts?")) {
            return Response.json({
              artifacts: [
                {
                  id: 7771,
                  name: "automation-telemetry-1",
                  expired: false,
                  created_at: "2026-12-16T02:00:00Z",
                  archive_download_url:
                    "https://api.github.com/repos/acme/service/actions/artifacts/7771/zip",
                },
              ],
            });
          }
          if (u.endsWith("/7771/zip")) {
            return new Response(Buffer.from(artZip), { status: 200 });
          }
          return Response.json({ workflow_runs: [], pulls: [] });
        },
      }),
    });
    const out = await collector.collectCycle({
      targets: [{ owner: "acme", repo: "service" }],
      snapshots: [],
      observedAt: "2026-12-16T02:01:00Z",
    });
    const outcomeRollup = computeKpiRollup(out, {
      generatedAt: "2026-12-16T02:01:00Z",
    });
    assert.equal(outcomeRollup.tokenUsage.totalInputTokens, 1200, label);
    assert.equal(outcomeRollup.tokenUsage.totalCostUsd, 0.85, label);
  }
});

test("dedupeAndMergeOutcomeRecords merges numeric and string runId representations across console outcomes and run-results", async () => {
  const { buildConsoleOutcomeEvent } = await import("../../shared/telemetry-events.ts");
  const { deriveTraceContext } = await import("../../shared/contracts/index.ts");
  const { dedupeAndMergeOutcomeRecords } = await import("./outcome-dedupe.ts");

  const ctx = deriveTraceContext({
    stage: "work",
    runId: "123",
    runAttempt: 1,
  });
  const consoleOutcome = buildConsoleOutcomeEvent({
    lane: "work-implementation",
    stage: "work",
    outcome: "success",
    traceId: ctx.traceId,
    spanId: ctx.spanId,
    runId: "123",
    costUsd: 2,
    durationMs: 4000,
    recordedAt: "2026-12-16T03:00:00Z",
  });
  assert.equal(typeof consoleOutcome.runId, "number");

  const runResultRecord = {
    schemaVersion: 1,
    kind: "lane-outcome",
    repository: "acme/service",
    runId: "123",
    runAttempt: 1,
    lane: "work-implementation",
    stage: "work",
    outcome: "success",
    traceId: ctx.traceId,
    spanId: ctx.spanId,
    costUsd: 2,
    usage: { input: 500, output: 100, cacheRead: 0 },
    recordedAt: "2026-12-16T03:00:00Z",
  };

  // Same artifact ZIP containing both numeric-runId console outcome and string-runId run-result
  const artZip = buildTestZip([
    {
      name: "a-console-outcome.jsonl",
      content: `${JSON.stringify(consoleOutcome)}\n`,
    },
    {
      name: "b-run-result.json",
      content: JSON.stringify({
        schemaVersion: 1,
        runId: "123",
        runAttempt: 1,
        traceId: ctx.traceId,
        spanId: ctx.spanId,
        capability: "work-implementation",
        stage: "work",
        status: "pass",
        harness: "claude-code",
        provider: "anthropic",
        model: "claude-sonnet-4-6",
        routing: {
          workType: "coding",
          capabilityTier: "balanced",
          enforcement: "catalog-enforced",
        },
        stopReason: "completed",
        usage: {
          inputTokens: 500,
          outputTokens: 100,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          reasoningTokens: 0,
          contextWindowTokens: 200_000,
        },
        cost: { amountUsd: 2, source: "api" },
        durationMs: 4000,
        turnsUsed: 2,
        recordedAt: "2026-12-16T03:00:00Z",
      }),
    },
  ]);

  const directMerged = dedupeAndMergeOutcomeRecords([
    { ...consoleOutcome, repository: "acme/service", runAttempt: 1 },
    runResultRecord,
  ]);
  assert.equal(directMerged.length, 1);

  const collector = createTelemetryCollector({
    cacheFilePath: null,
    client: createGitHubEtagClient({
      token: "ghs_test_token",
      fetchImpl: async (url) => {
        const u = String(url);
        if (u.includes("/actions/artifacts?")) {
          return Response.json({
            artifacts: [
              {
                id: 7772,
                name: "automation-telemetry-123-1",
                expired: false,
                created_at: "2026-12-16T03:00:00Z",
                workflow_run: { id: 123, run_attempt: 1 },
                archive_download_url:
                  "https://api.github.com/repos/acme/service/actions/artifacts/7772/zip",
              },
            ],
          });
        }
        if (u.endsWith("/7772/zip")) {
          return new Response(Buffer.from(artZip), { status: 200 });
        }
        return Response.json({ workflow_runs: [], pulls: [] });
      },
    }),
  });
  const out = await collector.collectCycle({
    targets: [{ owner: "acme", repo: "service" }],
    snapshots: [],
    observedAt: "2026-12-16T03:01:00Z",
  });
  const rollup = computeKpiRollup(out, {
    generatedAt: "2026-12-16T03:01:00Z",
  });
  assert.equal(rollup.workflowSkipRepeat.totalRuns, 1);
  assert.equal(rollup.workflowSkipRepeat.repeatRuns, 0);
  assert.equal(rollup.tokenUsage.totalInputTokens, 500);
  assert.equal(rollup.tokenUsage.totalCostUsd, 2);
});

test("collectCycle normalizes canonical file telemetry before deduplicating with artifact outcomes", async () => {
  const { deriveTraceContext } = await import("../../shared/contracts/index.ts");
  const ctx = deriveTraceContext({
    stage: "work",
    runId: "456",
    runAttempt: 1,
  });
  const canonicalRunResult = {
    schemaVersion: 1,
    repository: "acme/service",
    runId: "456",
    traceId: ctx.traceId,
    spanId: ctx.spanId,
    capability: "work-implementation",
    stage: "work",
    status: "pass",
    harness: "claude-code",
    provider: "anthropic",
    model: "claude-sonnet-4-6",
    routing: {
      workType: "coding",
      capabilityTier: "balanced",
      enforcement: "catalog-enforced",
    },
    stopReason: "completed",
    usage: {
      inputTokens: 500,
      outputTokens: 100,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
      contextWindowTokens: 200_000,
    },
    cost: { amountUsd: 2, source: "api" },
    durationMs: 4000,
    turnsUsed: 2,
    recordedAt: "2026-12-16T04:00:00Z",
  };
  const canonicalLifecycle = {
    schemaVersion: 1,
    eventId: "lc-file-456",
    eventType: "stage.completed",
    timestamp: "2026-12-16T04:00:00Z",
    traceparent: ctx.traceparent,
    repository: "acme/service",
    stage: "work",
    status: "completed",
    runRef: {
      id: "456",
      url: "https://github.com/acme/service/actions/runs/456",
      runner: "ubuntu-24.04",
      attempt: 1,
    },
    dispatchMetadata: { capability: "work-implementation" },
  };
  const artZip = buildTestZip([
    {
      name: "run-result.json",
      content: JSON.stringify(canonicalRunResult),
    },
  ]);

  const collector = createTelemetryCollector({
    cacheFilePath: null,
    client: createGitHubEtagClient({
      token: "ghs_test_token",
      fetchImpl: async (url) => {
        const u = String(url);
        if (u.includes("/actions/artifacts?")) {
          return Response.json({
            artifacts: [
              {
                id: 7773,
                name: "automation-telemetry-456-1",
                expired: false,
                created_at: "2026-12-16T04:00:00Z",
                workflow_run: { id: 456, run_attempt: 1 },
                archive_download_url:
                  "https://api.github.com/repos/acme/service/actions/artifacts/7773/zip",
              },
            ],
          });
        }
        if (u.endsWith("/7773/zip")) {
          return new Response(Buffer.from(artZip), { status: 200 });
        }
        return Response.json({ workflow_runs: [], pulls: [] });
      },
    }),
  });

  const out = await collector.collectCycle({
    targets: [{ owner: "acme", repo: "service" }],
    snapshots: [],
    fileEvents: [canonicalRunResult, canonicalLifecycle],
    observedAt: "2026-12-16T04:01:00Z",
  });
  const rollup = computeKpiRollup(out, {
    generatedAt: "2026-12-16T04:01:00Z",
  });
  assert.equal(rollup.workflowSkipRepeat.totalRuns, 1);
  assert.equal(rollup.workflowSkipRepeat.repeatRuns, 0);
  assert.equal(rollup.tokenUsage.totalInputTokens, 500);
  assert.equal(rollup.tokenUsage.totalCostUsd, 2);
});

test("artifact collector stops at per-repo cache capacity instead of thrashing the LRU across cycles", async () => {
  const zip = buildTestZip([
    {
      name: "lane-outcome.json",
      content: JSON.stringify({
        kind: "lane-outcome",
        lane: "pr-review",
        stage: "review",
        outcome: "success",
        recordedAt: "2026-12-16T04:00:00Z",
      }),
    },
  ]);
  const downloadedIds: number[] = [];
  const artifacts = [9001, 9002, 9003, 9004, 9005, 9006].map((id, idx) => ({
    id,
    name: `automation-telemetry-${id}-1`,
    expired: false,
    created_at: `2026-12-16T04:0${6 - idx}:00Z`,
    workflow_run: { id, run_attempt: 1 },
    archive_download_url: `https://api.github.com/repos/acme/busy/actions/artifacts/${id}/zip`,
  }));

  const collector = createTelemetryCollector({
    cacheFilePath: null,
    maxArtifactCacheEntriesPerRepo: 4,
    maxColdArtifactsPerRepo: 2,
    client: createGitHubEtagClient({
      token: "ghs_test_token",
      fetchImpl: async (url) => {
        const u = String(url);
        if (u.includes("/actions/artifacts?")) {
          return Response.json({ total_count: artifacts.length, artifacts });
        }
        const m = /\/actions\/artifacts\/(\d+)\/zip$/u.exec(u);
        if (m) {
          downloadedIds.push(Number(m[1]));
          return new Response(Buffer.from(zip), { status: 200 });
        }
        return Response.json({ workflow_runs: [], pulls: [] });
      },
    }),
  });

  const target = [{ owner: "acme", repo: "busy" }];
  for (let cycle = 1; cycle <= 4; cycle += 1) {
    await collector.collectCycle({
      targets: target,
      snapshots: [],
      observedAt: `2026-12-16T04:1${cycle}:00Z`,
    });
  }

  assert.deepEqual(
    downloadedIds.slice().sort((a, b) => a - b),
    [9001, 9002, 9003, 9004],
  );
});

test("artifact collector enforces a shared per-cycle cold download cap across repositories", async () => {
  const zip = buildTestZip([
    {
      name: "lane-outcome.json",
      content: JSON.stringify({
        kind: "lane-outcome",
        lane: "pr-review",
        stage: "review",
        outcome: "success",
        recordedAt: "2026-12-16T04:00:00Z",
      }),
    },
  ]);
  const downloadsPerCycle: number[] = [];
  let cycleDownloads = 0;

  const collector = createTelemetryCollector({
    cacheFilePath: null,
    repoConcurrency: 1,
    maxColdArtifactsPerRepo: 5,
    maxColdArtifactsPerCycle: 3,
    client: createGitHubEtagClient({
      token: "ghs_test_token",
      fetchImpl: async (url) => {
        const u = String(url);
        const listMatch = /\/repos\/acme\/(r1|r2)\/actions\/artifacts\?/u.exec(u);
        if (listMatch) {
          const base = listMatch[1] === "r1" ? 1000 : 2000;
          return Response.json({
            total_count: 3,
            artifacts: [1, 2, 3].map((n) => ({
              id: base + n,
              name: `automation-telemetry-${base + n}-1`,
              expired: false,
              created_at: `2026-12-16T04:0${4 - n}:00Z`,
              workflow_run: { id: base + n, run_attempt: 1 },
              archive_download_url: `https://api.github.com/repos/acme/${listMatch[1]}/actions/artifacts/${base + n}/zip`,
            })),
          });
        }
        if (/\/actions\/artifacts\/\d+\/zip$/u.test(u)) {
          cycleDownloads += 1;
          return new Response(Buffer.from(zip), { status: 200 });
        }
        return Response.json({ workflow_runs: [], pulls: [] });
      },
    }),
  });

  const targets = [
    { owner: "acme", repo: "r1" },
    { owner: "acme", repo: "r2" },
  ];
  for (let cycle = 1; cycle <= 3; cycle += 1) {
    cycleDownloads = 0;
    await collector.collectCycle({
      targets,
      snapshots: [],
      observedAt: `2026-12-16T04:1${cycle}:00Z`,
    });
    downloadsPerCycle.push(cycleDownloads);
  }

  assert.deepEqual(downloadsPerCycle, [3, 3, 0]);
});

test("artifact collector rotates repo order across cycles and still emits cached entries when cycle cold budget is exhausted", async () => {
  const zip = buildTestZip([
    {
      name: "lane-outcome.json",
      content: JSON.stringify({
        kind: "lane-outcome",
        lane: "pr-review",
        stage: "review",
        outcome: "success",
        recordedAt: "2026-12-16T04:00:00Z",
      }),
    },
  ]);
  const zip2 = buildTestZip([
    {
      name: "lane-outcome.json",
      content: JSON.stringify({
        kind: "lane-outcome",
        lane: "pr-security",
        stage: "security",
        outcome: "success",
        recordedAt: "2026-12-16T04:01:00Z",
      }),
    },
  ]);
  const downloadedByRepo = { bad: 0, good: 0 };
  let goodHasNewArtifact = false;

  const collector = createTelemetryCollector({
    cacheFilePath: null,
    repoConcurrency: 1,
    maxColdArtifactsPerRepo: 5,
    maxColdArtifactsPerCycle: 2,
    client: createGitHubEtagClient({
      token: "ghs_test_token",
      fetchImpl: async (url) => {
        const u = String(url);
        if (u.includes("/repos/acme/bad/actions/artifacts?")) {
          return Response.json({
            total_count: 2,
            artifacts: [
              {
                id: 3001,
                name: "automation-telemetry-3001-1",
                expired: false,
                created_at: "2026-12-16T04:05:00Z",
                workflow_run: { id: 3001, run_attempt: 1 },
                archive_download_url:
                  "https://api.github.com/repos/acme/bad/actions/artifacts/3001/zip",
              },
              {
                id: 3002,
                name: "automation-telemetry-3002-1",
                expired: false,
                created_at: "2026-12-16T04:04:00Z",
                workflow_run: { id: 3002, run_attempt: 1 },
                archive_download_url:
                  "https://api.github.com/repos/acme/bad/actions/artifacts/3002/zip",
              },
            ],
          });
        }
        if (u.includes("/repos/acme/good/actions/artifacts?")) {
          const list = [
            ...(goodHasNewArtifact
              ? [
                  {
                    id: 4003,
                    name: "automation-telemetry-4003-1",
                    expired: false,
                    created_at: "2026-12-16T04:07:00Z",
                    workflow_run: { id: 4003, run_attempt: 1 },
                    archive_download_url:
                      "https://api.github.com/repos/acme/good/actions/artifacts/4003/zip",
                  },
                ]
              : []),
            {
              id: 4001,
              name: "automation-telemetry-4001-1",
              expired: false,
              created_at: "2026-12-16T04:05:00Z",
              workflow_run: { id: 4001, run_attempt: 1 },
              archive_download_url:
                "https://api.github.com/repos/acme/good/actions/artifacts/4001/zip",
            },
            {
              id: 4002,
              name: "automation-telemetry-4002-1",
              expired: false,
              created_at: "2026-12-16T04:04:00Z",
              workflow_run: { id: 4002, run_attempt: 1 },
              archive_download_url:
                "https://api.github.com/repos/acme/good/actions/artifacts/4002/zip",
            },
          ];
          return Response.json({ total_count: list.length, artifacts: list });
        }
        if (u.endsWith("/3001/zip") || u.endsWith("/3002/zip")) {
          downloadedByRepo.bad += 1;
          return new Response("forbidden", { status: 403 });
        }
        if (u.endsWith("/4001/zip")) {
          downloadedByRepo.good += 1;
          return new Response(Buffer.from(zip), { status: 200 });
        }
        if (u.endsWith("/4002/zip") || u.endsWith("/4003/zip")) {
          downloadedByRepo.good += 1;
          return new Response(Buffer.from(zip2), { status: 200 });
        }
        return Response.json({ workflow_runs: [], pulls: [] });
      },
    }),
  });

  const targets = [
    { owner: "acme", repo: "bad" },
    { owner: "acme", repo: "good" },
  ];
  await collector.collectCycle({ targets, snapshots: [], observedAt: "2026-12-16T04:10:00Z" });
  assert.equal(downloadedByRepo.good, 0);

  await collector.collectCycle({ targets, snapshots: [], observedAt: "2026-12-16T04:11:00Z" });
  assert.equal(downloadedByRepo.good, 2);

  goodHasNewArtifact = true;
  const out = await collector.collectCycle({
    targets,
    snapshots: [],
    observedAt: "2026-12-16T04:12:00Z",
  });
  assert.ok(
    out.some((r) => r.repository === "acme/good" && r.lane === "pr-review"),
    "expected first cached artifact record for acme/good to remain emitted when cycle cold budget is exhausted",
  );
  assert.ok(
    out.some((r) => r.repository === "acme/good" && r.lane === "pr-security"),
    "expected subsequent cached artifact records after the first cached item to remain emitted when cycle cold budget is exhausted",
  );
});

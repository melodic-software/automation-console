import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { buildConsoleOutcomeEvent } from "../../shared/console-outcome-event.ts";
import { deriveTraceContext } from "../../shared/contracts/index.ts";
import { computeKpiRollup } from "../../shared/kpi-rollup.ts";
import { analyzeBottlenecks } from "../bottlenecks/index.ts";
import {
  AUTOMATION_LIFECYCLE_STAGES,
  renderAutomationDashboardHtml,
  resolveAiWorkflowCategory,
  summarizeLifecycleStages,
} from "../dashboard/index.ts";
import { computeFleetStatus } from "../status/index.ts";
import { queryTraces } from "../trace/index.ts";
import { buildCycleReports } from "./cycle-reports.ts";
import {
  classifyWorkflowStem,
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
import { dedupeAndMergeOutcomeRecords } from "./outcome-dedupe.ts";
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
        lane: "pr-run-evals",
        stage: "evals",
        outcome: "success",
        runId: 7701,
        credential: { role: "eval-primary", kind: "oauth", secret: "CLAUDE_EVAL_OAUTH_TOKEN" },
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

  const artifactPages = new Map<number, readonly unknown[]>([
    [1, page1Artifacts],
    [2, page2Artifacts],
    [3, page3Artifacts],
  ]);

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
        const payload = artifactPages.get(pageNum) ?? [];
        return Response.json({ total_count: 500, artifacts: payload }, { headers: { etag: tag } });
      }
      if (target.endsWith("/actions/artifacts/20001/zip")) {
        return new Response(Buffer.from(page2OtelZip), { status: 200 });
      }
      if (target.includes("/actions/runs") || target.includes("/actions/workflows/")) {
        return Response.json({ workflow_runs: [] });
      }
      return Response.json([]);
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

  const rollup = computeKpiRollup(events, { generatedAt: "2026-12-10T12:00:00Z" });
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
          usage: { input: 20_000, output: 5_000, cacheRead: 10_000, cacheCreation: 4_000 },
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
            return Response.json({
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
            });
          }
          if (target.endsWith("/actions/artifacts/40001/zip")) {
            zipDownloads += 1;
            return new Response(Buffer.from(otelZip), { status: 200 });
          }
          if (target.includes("/actions/runs") || target.includes("/actions/workflows/")) {
            return Response.json({ workflow_runs: [] });
          }
          return Response.json([]);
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
    const rollup = computeKpiRollup(eventsAfterRestart, { generatedAt: "2026-12-10T12:01:00Z" });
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
    lane: "maintenance-bump-pinned-versions",
    stage: "maintenance",
    outcome: "failure",
    credential: { role: "maint-role", kind: "api-key", secret: "ANTHROPIC_MAINT_KEY" },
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
    lane: "pr-run-evals",
    credential: { role: "eval-bot", secret: "ghp_rawSecretLeakValue12345" },
  });
  assert.equal(roleFallback.credential, "eval-bot");
  assert.equal(roleFallback.spendCategory, "evals");
});

test("evals and all scheduled AI maintenance workflows map into KPI breakdowns while keeping 7 core lifecycle stages intact", () => {
  const expectedAiWorkflows: readonly (readonly [string, "evals" | "maintenance"])[] = [
    ["pr-run-evals", "evals"],
    ["maintenance-bump-pinned-versions", "maintenance"],
    ["tidy-code", "maintenance"],
    ["scan-architecture", "maintenance"],
    ["maintenance-check-links", "maintenance"],
    ["file-demotion-issues", "maintenance"],
  ];

  for (const [stem, category] of expectedAiWorkflows) {
    assert.equal(classifyWorkflowStem(stem)?.spendCategory, category);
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

  const rollup = computeKpiRollup(events, { generatedAt: "2026-12-10T10:00:00Z" });
  assert.equal(rollup.spendByCategory.evals.runs, 1);
  assert.equal(rollup.spendByCategory.maintenance.runs, 5);
  assert.equal(rollup.spendByLane.length, 6);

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

test("past runs and saved records of the deleted run-mutation-tests.yml stay in the maintenance spend and on the dashboard", () => {
  const observedAt = "2026-12-10T10:00:00Z";
  const savedRecords = [
    { lane: "run-mutation-tests", runId: 6201 },
    { capability: "mutation-testing", runId: 6202 },
  ].map((saved) =>
    normalizeArtifactRecord({
      kind: "lane-outcome",
      repository: "acme/plugins",
      outcome: "success",
      recordedAt: "2026-12-10T09:00:00Z",
      ...saved,
    }),
  );
  const pastRuns = mapWorkflowRunsToEvents({
    runs: [
      {
        id: 6200,
        path: ".github/workflows/run-mutation-tests.yml",
        status: "completed",
        conclusion: "success",
        run_started_at: "2026-12-10T09:00:00Z",
        updated_at: "2026-12-10T09:01:00Z",
      },
    ],
    repoKey: "acme/plugins",
    artifactSpanRunIds: new Set(),
    artifactLaneOutcomeRunIds: new Set(),
    observedAt,
  });
  const events = [...savedRecords, ...pastRuns];

  const { recentRuns } = buildCycleReports({
    records: pastRuns,
    snapshots: [],
    observedAt,
    history: [],
  });
  assert.deepEqual(
    recentRuns.map(({ runId, stage, status, harness }) => ({ runId, stage, status, harness })),
    [{ runId: "6200", stage: "run-mutation-tests", status: "success", harness: undefined }],
  );

  const rollup = computeKpiRollup(events, { generatedAt: observedAt });
  assert.equal(rollup.spendByCategory.maintenance.runs, 3);
  assert.deepEqual(Object.fromEntries(rollup.spendByLane.map(({ lane, runs }) => [lane, runs])), {
    "run-mutation-tests": 2,
    "mutation-testing": 1,
  });

  const traces = queryTraces(events, { observedAt });
  assert.deepEqual(
    traces.traces.flatMap(({ spans }) => spans.map(({ lane, status }) => [lane, status])),
    [["run-mutation-tests", "success"]],
  );
  const html = renderAutomationDashboardHtml({
    status: computeFleetStatus([], { observedAt }),
    bottlenecks: analyzeBottlenecks({ events, repoSnapshots: [], observedAt }),
    traces,
  });
  assert.match(html, /run-mutation-tests/u);
  assert.match(html, /mutation-testing/u);
});

test("records of a retired lane or harness keep their labels", () => {
  const record = normalizeArtifactRecord({
    kind: "lane-outcome",
    repository: "acme/plugins",
    lane: "measure-skill-edit",
    stage: "maintenance",
    harness: "codex-cli",
    outcome: "success",
    recordedAt: "2026-12-10T09:00:00Z",
  });
  assert.equal(record.harness, "codex-cli");
  const rollup = computeKpiRollup([record], { generatedAt: "2026-12-10T10:00:00Z" });
  assert.equal(rollup.spendByLane[0]?.lane, "measure-skill-edit");
  assert.equal(rollup.spendByCategory.maintenance.runs, 1);

  const harnessOf = (defaultHarness: string) => {
    const events = mapWorkflowRunsToEvents({
      runs: [
        {
          id: 6100,
          path: ".github/workflows/on-work-implement.yml",
          status: "completed",
          conclusion: "success",
          run_started_at: "2026-12-10T09:00:00Z",
          updated_at: "2026-12-10T09:01:00Z",
        },
      ],
      repoKey: "acme/plugins",
      artifactSpanRunIds: new Set(),
      artifactLaneOutcomeRunIds: new Set(),
      observedAt: "2026-12-10T10:00:00Z",
      defaultHarness,
    });
    return /"automation\.harness","value":\{"stringValue":"([^"]+)"/u.exec(
      JSON.stringify(events),
    )?.[1];
  };
  const secretLike = ["gh", "p_", "a".repeat(36)].join("");
  const googleKey = ["AI", "zaSy", "A".repeat(33)].join("");
  const awsKey = ["AK", "IA", "A".repeat(16)].join("");
  const jwtLike = ["ey", "J", "hbGciOiJIUzI1NiJ9"].join("");
  assert.deepEqual(
    ["claude", "none", "codex-cli", "Gemini", secretLike, googleKey, awsKey, jwtLike].map(
      harnessOf,
    ),
    [
      "claude-code",
      "claude-code",
      "codex-cli",
      "gemini",
      "claude-code",
      "claude-code",
      "claude-code",
      "claude-code",
    ],
  );
});

type TraceContext = ReturnType<typeof deriveTraceContext>;

const RUN_RESULT_USAGE = {
  inputTokens: 500,
  outputTokens: 100,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  reasoningTokens: 0,
  contextWindowTokens: 200_000,
};

function runResult(ctx: TraceContext, overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    schemaVersion: 1,
    traceId: ctx.traceId,
    spanId: ctx.spanId,
    capability: "work-implementation",
    stage: "work",
    status: "pass",
    harness: "claude-code",
    provider: "anthropic",
    model: "claude-sonnet-4-6",
    routing: { workType: "coding", capabilityTier: "balanced", enforcement: "catalog-enforced" },
    stopReason: "completed",
    usage: RUN_RESULT_USAGE,
    cost: { amountUsd: 2, source: "api" },
    durationMs: 4000,
    turnsUsed: 2,
    ...overrides,
  };
}

function lifecycleEvent(
  ctx: TraceContext,
  runId: string,
  overrides: Record<string, unknown>,
): Record<string, unknown> {
  return {
    schemaVersion: 1,
    traceparent: ctx.traceparent,
    repository: "acme/service",
    stage: "work",
    runRef: {
      id: runId,
      url: `https://github.com/acme/service/actions/runs/${runId}`,
      runner: "ubuntu-24.04",
      attempt: 1,
    },
    dispatchMetadata: {},
    ...overrides,
  };
}

function collectSingleArtifact(
  artifact: { readonly id: number } & Record<string, unknown>,
  zip: Uint8Array,
  cycle: { readonly observedAt: string; readonly fileEvents?: readonly Record<string, unknown>[] },
) {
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
                expired: false,
                archive_download_url: `https://api.github.com/repos/acme/service/actions/artifacts/${artifact.id}/zip`,
                ...artifact,
              },
            ],
          });
        }
        if (u.endsWith(`/${artifact.id}/zip`)) {
          return new Response(Buffer.from(zip), { status: 200 });
        }
        return Response.json({ workflow_runs: [], pulls: [] });
      },
    }),
  });
  return collector.collectCycle({
    targets: [{ owner: "acme", repo: "service" }],
    snapshots: [],
    ...cycle,
  });
}

test("computeKpiRollup excludes nonterminal lifecycle events from run/repeat/failure totals, counts hyphenated max-turns, and strips secret-like credentials", async () => {
  const ctx = deriveTraceContext({ runId: "9501", runAttempt: 1, stage: "work" });
  const lifecycleEvents = [
    lifecycleEvent(ctx, "9501", {
      eventId: "lc-1",
      eventType: "stage.queued",
      timestamp: "2026-12-16T01:00:00Z",
      status: "queued",
    }),
    lifecycleEvent(ctx, "9501", {
      eventId: "lc-2",
      eventType: "stage.started",
      timestamp: "2026-12-16T01:00:05Z",
      status: "running",
    }),
    lifecycleEvent(ctx, "9501", {
      eventId: "lc-3",
      eventType: "stage.completed",
      timestamp: "2026-12-16T01:01:05Z",
      status: "completed",
    }),
  ];

  const lcRollup = computeKpiRollup(lifecycleEvents, { generatedAt: "2026-12-16T01:02:00Z" });
  assert.equal(lcRollup.workflowSkipRepeat.totalRuns, 1);
  assert.equal(lcRollup.workflowSkipRepeat.repeatRuns, 0);
  assert.equal(lcRollup.wasteSummary.failedRunCostUsd, 0);
  assert.equal(lcRollup.spendByLane[0]?.failedRuns, 0);

  const traces = queryTraces(lifecycleEvents, { observedAt: "2026-12-16T01:02:00Z" });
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

  const lifecycle = `${JSON.stringify(
    lifecycleEvent(ctx, "9501", {
      eventId: "lc-term",
      eventType: "stage.completed",
      timestamp: "2026-12-16T02:00:00Z",
      status: "completed",
      dispatchMetadata: { capability: "work-implementation" },
    }),
  )}\n`;
  const result = JSON.stringify(
    runResult(ctx, {
      runId: "9501",
      runAttempt: 1,
      usage: { ...RUN_RESULT_USAGE, inputTokens: 1200, outputTokens: 300, cacheReadTokens: 100 },
      cost: { amountUsd: 0.85, source: "api" },
      durationMs: 4200,
      turnsUsed: 3,
      recordedAt: "2026-12-16T02:00:00Z",
    }),
  );
  for (const [label, files] of [
    [
      "lifecycle before run-result",
      [
        { name: "a-lifecycle.jsonl", content: lifecycle },
        { name: "b-run-result.json", content: result },
      ],
    ],
    [
      "run-result before lifecycle",
      [
        { name: "a-run-result.json", content: result },
        { name: "b-lifecycle.jsonl", content: lifecycle },
      ],
    ],
  ] as const) {
    const out = await collectSingleArtifact(
      { id: 7771, name: "automation-telemetry-1", created_at: "2026-12-16T02:00:00Z" },
      buildTestZip(files),
      { observedAt: "2026-12-16T02:01:00Z" },
    );
    const outcomeRollup = computeKpiRollup(out, { generatedAt: "2026-12-16T02:01:00Z" });
    assert.equal(outcomeRollup.tokenUsage.totalInputTokens, 1200, label);
    assert.equal(outcomeRollup.tokenUsage.totalCostUsd, 0.85, label);
  }
});

test("dedupeAndMergeOutcomeRecords merges numeric and string runId representations across console outcomes and run-results", async () => {
  const ctx = deriveTraceContext({ stage: "work", runId: "123", runAttempt: 1 });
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

  const artZip = buildTestZip([
    { name: "a-console-outcome.jsonl", content: `${JSON.stringify(consoleOutcome)}\n` },
    {
      name: "b-run-result.json",
      content: JSON.stringify(
        runResult(ctx, { runId: "123", runAttempt: 1, recordedAt: "2026-12-16T03:00:00Z" }),
      ),
    },
  ]);

  const directMerged = dedupeAndMergeOutcomeRecords([
    { ...consoleOutcome, repository: "acme/service", runAttempt: 1 },
    runResultRecord,
  ]);
  assert.equal(directMerged.length, 1);

  const out = await collectSingleArtifact(
    {
      id: 7772,
      name: "automation-telemetry-123-1",
      created_at: "2026-12-16T03:00:00Z",
      workflow_run: { id: 123, run_attempt: 1 },
    },
    artZip,
    { observedAt: "2026-12-16T03:01:00Z" },
  );
  const rollup = computeKpiRollup(out, { generatedAt: "2026-12-16T03:01:00Z" });
  assert.equal(rollup.workflowSkipRepeat.totalRuns, 1);
  assert.equal(rollup.workflowSkipRepeat.repeatRuns, 0);
  assert.equal(rollup.tokenUsage.totalInputTokens, 500);
  assert.equal(rollup.tokenUsage.totalCostUsd, 2);
});

test("collectCycle normalizes canonical file telemetry before deduplicating with artifact outcomes", async () => {
  const ctx = deriveTraceContext({ stage: "work", runId: "456", runAttempt: 1 });
  const canonicalRunResult = runResult(ctx, {
    repository: "acme/service",
    runId: "456",
    recordedAt: "2026-12-16T04:00:00Z",
  });
  const canonicalLifecycle = lifecycleEvent(ctx, "456", {
    eventId: "lc-file-456",
    eventType: "stage.completed",
    timestamp: "2026-12-16T04:00:00Z",
    status: "completed",
    dispatchMetadata: { capability: "work-implementation" },
  });
  const artZip = buildTestZip([
    { name: "run-result.json", content: JSON.stringify(canonicalRunResult) },
  ]);

  const out = await collectSingleArtifact(
    {
      id: 7773,
      name: "automation-telemetry-456-1",
      created_at: "2026-12-16T04:00:00Z",
      workflow_run: { id: 456, run_attempt: 1 },
    },
    artZip,
    { fileEvents: [canonicalRunResult, canonicalLifecycle], observedAt: "2026-12-16T04:01:00Z" },
  );
  const rollup = computeKpiRollup(out, { generatedAt: "2026-12-16T04:01:00Z" });
  assert.equal(rollup.workflowSkipRepeat.totalRuns, 1);
  assert.equal(rollup.workflowSkipRepeat.repeatRuns, 0);
  assert.equal(rollup.tokenUsage.totalInputTokens, 500);
  assert.equal(rollup.tokenUsage.totalCostUsd, 2);
});

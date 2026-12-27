import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { analyzeBottlenecks } from "../bottlenecks/index.ts";
import {
  createDurableProblemLedger,
  createGitHubEtagClient,
  createTelemetryCollector,
  readLocalSidecarProblems,
  resolveDefaultLocalSidecarProblemsPath,
  resolveDefaultProblemLedgerPath,
} from "./index.ts";
import { etagJsonResponse } from "./test-etag-response.ts";
import { buildTestZip } from "./test-zip.ts";

test("durable problem ledger and local sidecar paths respect XDG_STATE_HOME and sibling layout", () => {
  assert.equal(resolveDefaultProblemLedgerPath(null), null);
  assert.equal(
    resolveDefaultProblemLedgerPath("/tmp/state/artifact-cache.jsonl"),
    "/tmp/state/harness-problems-ledger.jsonl",
  );
  assert.equal(
    resolveDefaultProblemLedgerPath(undefined, { XDG_STATE_HOME: "/tmp/xdg-state" }),
    "/tmp/xdg-state/automation-console/harness-problems-ledger.jsonl",
  );
  assert.equal(
    resolveDefaultLocalSidecarProblemsPath({ XDG_STATE_HOME: "/tmp/xdg-state" }),
    "/tmp/xdg-state/harness-problems/problems.jsonl",
  );
});

test("createDurableProblemLedger appends deduplicated, secret-scrubbed records and rehydrates across restarts", (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ac-problem-ledger-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const ledgerPath = path.join(dir, "harness-problems-ledger.jsonl");

  const ledger = createDurableProblemLedger({ ledgerPath });
  const records: Record<string, unknown>[] = [
    {
      kind: "lane-outcome",
      repository: "acme/alpha",
      stage: "work-implementation",
      runId: "501",
      recordedAt: "2026-12-27T10:00:00Z",
      harnessProblems: [
        {
          schemaVersion: 1,
          category: "network-sandbox",
          tool: "npm",
          silentFailure: false,
          summary: "registry blocked with ghp_secretToken1234567890",
        },
      ],
    },
    {
      kind: "lane-outcome",
      repository: "acme/alpha",
      stage: "work-triage",
      runId: "502",
      recordedAt: "2026-12-27T10:05:00Z",
      harnessProblemsCount: 2,
    },
  ];

  assert.equal(ledger.recordFromTelemetry(records), 2);
  assert.equal(
    ledger.recordFromTelemetry(records),
    0,
    "repeat cycle must not duplicate ledger rows",
  );

  const rawText = readFileSync(ledgerPath, "utf8");
  assert.doesNotMatch(rawText, /ghp_secretToken1234567890/u);
  assert.match(rawText, /\[REDACTED\]/u);
  assert.equal(rawText.trim().split("\n").length, 2);

  const longPrefix = "x".repeat(285);
  const longSecretCount = ledger.recordFromTelemetry(
    [
      {
        kind: "lane-outcome",
        repository: "acme/alpha",
        stage: "work-implementation",
        runId: "503",
        recordedAt: "2026-12-27T10:06:00Z",
        source: "local-sidecar",
        harnessProblems: [
          `${longPrefix} https://ciuser:superSecretPass99@git.example.test/repo.git`,
        ],
      },
    ],
    "cloud",
  );
  assert.equal(longSecretCount, 1);
  const updatedRaw = readFileSync(ledgerPath, "utf8");
  assert.doesNotMatch(updatedRaw, /superSecretPass99/u);
  assert.match(updatedRaw, /"source":"cloud"/u);
  assert.doesNotMatch(updatedRaw, /"source":"local-sidecar"/u);

  const reopened = createDurableProblemLedger({ ledgerPath });
  assert.equal(reopened.size(), 3);
  const events = reopened.toTelemetryEvents();
  assert.equal(events.length, 3);
  assert.equal(events[0]?.kind, "harness-problem");
  assert.equal(events[1]?.harnessProblemsCount, 2);
  assert.equal(events[2]?.source, "cloud");
});

test("createDurableProblemLedger retries pending disk appends after transient write failure and extracts OTLP resourceSpans", (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ac-problem-retry-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const blocker = path.join(dir, "blocker");
  writeFileSync(blocker, "not-a-directory", "utf8");
  const ledgerPath = path.join(blocker, "nested", "ledger.jsonl");
  const warnings: string[] = [];

  const ledger = createDurableProblemLedger({
    ledgerPath,
    onWarning: (_repo, msg) => warnings.push(msg),
  });
  const otlpEnvelope = {
    resourceSpans: [
      {
        resource: {
          attributes: [{ key: "vcs.repository.name", value: { stringValue: "acme/otel" } }],
        },
        scopeSpans: [
          {
            scope: { name: "test" },
            spans: [
              {
                traceId: "a".repeat(32),
                spanId: "b".repeat(16),
                name: "work",
                startTimeUnixNano: "1798365600000000000",
                endTimeUnixNano: "1798365660000000000",
                attributes: [
                  { key: "automation.stage", value: { stringValue: "work-implementation" } },
                  { key: "automation.run_id", value: { stringValue: "7101" } },
                  {
                    key: "automation.harness_problems",
                    value: { stringValue: '["otel sandbox blocked"]' },
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  };

  assert.equal(ledger.recordFromTelemetry([otlpEnvelope], "cloud"), 0);
  assert.equal(warnings.length, 1);
  assert.equal(ledger.size(), 1);

  rmSync(blocker, { force: true });
  assert.equal(ledger.recordFromTelemetry([], "cloud"), 1);
  const persisted = readFileSync(ledgerPath, "utf8");
  assert.match(persisted, /otel sandbox blocked/u);
});

test("collectDurableAndLocalProblemEvents does not double-count run-less cloud problems and preserves evicted attempt-1 problems alongside clean workflow runs", async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ac-runless-evict-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cacheFilePath = path.join(dir, "artifact-cache.jsonl");

  const client = createGitHubEtagClient({
    token: "ghs_test_token_runless",
    fetchImpl: async (url, init) => {
      const target = String(url);
      if (target.includes("/actions/runs")) {
        return etagJsonResponse(init, '"runs-1"', {
          workflow_runs: [
            {
              id: 8801,
              run_attempt: 2,
              name: "on-work-implementation",
              path: ".github/workflows/on-work-implementation.yml",
              status: "completed",
              conclusion: "success",
              created_at: "2026-12-27T10:05:00Z",
              run_started_at: "2026-12-27T10:05:05Z",
              updated_at: "2026-12-27T10:06:00Z",
            },
          ],
        });
      }
      if (target.includes("/actions/artifacts")) {
        return etagJsonResponse(init, '"art-empty"', { total_count: 0, artifacts: [] });
      }
      if (target.includes("/pulls")) return etagJsonResponse(init, '"prs-0"', []);
      return etagJsonResponse(init, '"other"', {});
    },
  });

  const collector = createTelemetryCollector({
    client,
    cacheFilePath: null,
    localProblemsPath: null,
  });
  const runlessEvents = await collector.collectCycle({
    targets: [],
    snapshots: [],
    observedAt: "2026-12-27T10:00:00Z",
    fileEvents: [
      {
        kind: "lane-outcome",
        repository: "acme/alpha",
        stage: "work-triage",
        lane: "work-triage",
        outcome: "success",
        recordedAt: "2026-12-27T10:00:00Z",
        harnessProblems: ["runless tool missing"],
      },
    ],
  });
  const runlessReport = analyzeBottlenecks({
    events: runlessEvents,
    observedAt: "2026-12-27T10:00:00Z",
  });
  assert.equal(runlessReport.harnessProblems?.totalProblems, 1);
  assert.equal(runlessReport.harnessProblems?.affectedRuns, 1);

  const ledgerPath = path.join(dir, "harness-problems-ledger.jsonl");
  const preseeded = createDurableProblemLedger({ ledgerPath });
  preseeded.recordFromTelemetry(
    [
      {
        kind: "lane-outcome",
        repository: "acme/alpha",
        stage: "work",
        lane: "work-implementation",
        runId: "8801",
        recordedAt: "2026-12-27T09:59:00Z",
        harnessProblems: ["attempt-1 evicted problem"],
      },
    ],
    "cloud",
  );

  const collectorAfterEvict = createTelemetryCollector({
    client,
    cacheFilePath,
    problemLedgerPath: ledgerPath,
    localProblemsPath: null,
  });
  const afterEvictEvents = await collectorAfterEvict.collectCycle({
    targets: [{ owner: "acme", repo: "alpha", defaultBranch: "main" }],
    snapshots: [],
    observedAt: "2026-12-27T10:06:00Z",
  });
  const afterEvictReport = analyzeBottlenecks({
    events: afterEvictEvents,
    observedAt: "2026-12-27T10:06:00Z",
  });
  assert.equal(
    afterEvictReport.harnessProblems?.entries.some((e) =>
      e.problems.includes("attempt-1 evicted problem"),
    ),
    true,
    "clean workflow-run / attempt-2 must not suppress evicted attempt-1 ledger problem",
  );
});

test("readLocalSidecarProblems ingests harness-problem.v1 JSONL sidecar entries with secret scrubbing", (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ac-sidecar-problems-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const problemsPath = path.join(dir, "harness-problems", "problems.jsonl");
  mkdirSync(path.dirname(problemsPath), { recursive: true });
  writeFileSync(
    problemsPath,
    [
      JSON.stringify({
        schemaVersion: 1,
        category: "tool-missing",
        tool: "host-inspect",
        silentFailure: true,
        summary: "SSH probe failed Bearer secretSidecarToken99",
        runId: "sidecar-run-1",
        stage: "daily-fleet-ops",
        recordedAt: "2026-12-27T09:00:00Z",
      }),
      "not-valid-json-line",
      "",
    ].join("\n"),
    "utf8",
  );

  const events = readLocalSidecarProblems({ filePath: problemsPath });
  assert.equal(events.length, 1);
  assert.equal(events[0]?.kind, "harness-problem");
  assert.equal(events[0]?.source, "local-sidecar");
  assert.equal(events[0]?.repository, "local-sidecar");
  assert.equal(events[0]?.stage, "daily-fleet-ops");
  const problems = events[0]?.harnessProblems as readonly string[];
  assert.equal(problems.length, 1);
  assert.match(problems[0] ?? "", /\[tool-missing\/host-inspect\]/u);
  assert.match(problems[0] ?? "", /\(silent failure\)/u);
  assert.doesNotMatch(problems[0] ?? "", /secretSidecarToken99/u);
});

test("createTelemetryCollector persists problems beyond artifact-cache TTL eviction and merges local sidecar JSONL without skewing KPI run totals", async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ac-collector-durable-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cacheFilePath = path.join(dir, "artifact-cache.jsonl");
  const localProblemsPath = path.join(dir, "problems.jsonl");
  let clockMs = Date.parse("2026-12-27T10:00:00Z");

  writeFileSync(
    localProblemsPath,
    `${JSON.stringify({
      schemaVersion: 1,
      category: "checkout-drift",
      tool: "git",
      silentFailure: false,
      summary: "stale worktree ref in weekly-adr-audit",
      stage: "weekly-adr-audit",
      recordedAt: "2026-12-27T09:30:00Z",
    })}\n`,
    "utf8",
  );

  const zipBytes = buildTestZip([
    {
      name: "run-result.v1.json",
      method: 8,
      content: JSON.stringify({
        schemaVersion: 1,
        runId: "8801",
        stage: "work-implementation",
        status: "pass",
        harness: "claude-code",
        provider: "anthropic",
        model: "claude-sonnet-4-6",
        routing: { workType: "coding", capabilityTier: "strong", enforcement: "catalog-enforced" },
        stopReason: "completed",
        usage: {
          inputTokens: 100,
          outputTokens: 50,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          reasoningTokens: 0,
          contextWindowTokens: 200_000,
        },
        cost: { amountUsd: 0.25, source: "cli-reported" },
        durationMs: 12_000,
        turnsUsed: 3,
        harnessProblems: [
          {
            schemaVersion: 1,
            category: "tool-missing",
            tool: "markdownlint-cli2",
            summary: "npx registry denied by sandbox",
          },
        ],
        discloseLimits: {
          maxTurns: true,
          timeoutMs: 600_000,
          startedAt: "2026-12-27T09:59:00Z",
          deadlineAt: "2026-12-27T10:09:00Z",
        },
        recordedAt: "2026-12-27T09:59:12Z",
      }),
    },
  ]);

  let artifactAvailable = true;
  const buildArtifactsPayload = () => ({
    total_count: artifactAvailable ? 1 : 0,
    artifacts: artifactAvailable
      ? [
          {
            id: 991,
            name: "automation-telemetry-8801-1",
            expired: false,
            created_at: "2026-12-27T09:59:12Z",
            workflow_run: { id: 8801, run_attempt: 1 },
          },
        ]
      : [],
  });
  const client = createGitHubEtagClient({
    token: "ghs_test_token_durable",
    fetchImpl: async (url, init) => {
      const target = String(url);
      if (target.includes("/actions/artifacts/991/zip")) {
        return new Response(Buffer.from(zipBytes), { status: 200 });
      }
      if (target.includes("/actions/artifacts")) {
        return etagJsonResponse(
          init,
          artifactAvailable ? '"art-1"' : '"art-0"',
          buildArtifactsPayload(),
        );
      }
      if (target.includes("/actions/runs")) {
        return etagJsonResponse(init, '"runs-0"', { workflow_runs: [] });
      }
      if (target.includes("/pulls")) return etagJsonResponse(init, '"prs-0"', []);
      return etagJsonResponse(init, '"other"', {});
    },
  });

  const collector1 = createTelemetryCollector({
    client,
    cacheFilePath,
    localProblemsPath,
    artifactCacheTtlMs: 1_000,
    nowMs: () => clockMs,
  });

  const firstCycle = await collector1.collectCycle({
    targets: [{ owner: "acme", repo: "alpha", defaultBranch: "main" }],
    snapshots: [],
    observedAt: "2026-12-27T10:00:00Z",
  });
  const firstReport = analyzeBottlenecks({
    events: firstCycle,
    observedAt: "2026-12-27T10:00:00Z",
  });
  assert.equal(firstReport.harnessProblems?.totalProblems, 2);
  assert.equal(firstReport.harnessProblems?.affectedRuns, 2);
  assert.equal(
    firstReport.kpiRollup.spendByModel?.["claude-sonnet-4-6"]?.runs,
    1,
    "sidecar problem must not skew KPI run total",
  );

  clockMs += 10_000;
  artifactAvailable = false;

  const collector2 = createTelemetryCollector({
    client,
    cacheFilePath,
    localProblemsPath,
    artifactCacheTtlMs: 1_000,
    nowMs: () => clockMs,
  });
  assert.equal(collector2.getArtifactCacheSize(), 0, "artifact cache entry should be TTL-evicted");

  const secondCycle = await collector2.collectCycle({
    targets: [{ owner: "acme", repo: "alpha", defaultBranch: "main" }],
    snapshots: [],
    observedAt: "2026-12-27T10:00:10Z",
  });
  const secondReport = analyzeBottlenecks({
    events: secondCycle,
    observedAt: "2026-12-27T10:00:10Z",
  });
  assert.equal(secondReport.harnessProblems?.totalProblems, 2);
  assert.equal(
    secondReport.harnessProblems?.entries.some(
      (e) => e.repository === "acme/alpha" && e.problems[0]?.includes("markdownlint-cli2"),
    ),
    true,
    "cloud harness problem must survive TTL eviction via durable append-only ledger",
  );
  assert.equal(
    secondReport.harnessProblems?.entries.some(
      (e) => e.source === "local-sidecar" && e.problems[0]?.includes("weekly-adr-audit"),
    ),
    true,
    "local sidecar problem must remain visible alongside durable cloud problems",
  );
});

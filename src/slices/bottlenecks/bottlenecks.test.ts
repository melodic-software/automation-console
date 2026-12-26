import assert from "node:assert/strict";
import { test } from "node:test";

import type { PrSnapshotIR } from "../../shared/contracts/index.ts";
import { analyzeBottlenecks, renderBottlenecksOutput } from "./index.ts";

const SHA = "b".repeat(40);

function openPr(number: number, overrides: Partial<PrSnapshotIR> = {}): PrSnapshotIR {
  return {
    number,
    headSha: SHA,
    baseRef: "main",
    state: "OPEN",
    isDraft: false,
    mergeable: "MERGEABLE",
    reviewDecision: "APPROVED",
    checks: [{ name: "CI Status", kind: "check", state: "SUCCESS" }],
    unresolvedThreads: [],
    hadPreviousPassingCi: false,
    ownerGatePending: false,
    ...overrides,
  };
}

function findingById(report: ReturnType<typeof analyzeBottlenecks>, id: string) {
  const finding = report.bottlenecks.find((b) => b.id === id);
  assert.ok(finding, `expected ${id} finding`);
  return finding;
}

test("bottlenecks slice ranks KPI anomalies and PR blockers and formats --json / --pretty", () => {
  const report = analyzeBottlenecks({
    observedAt: "2026-12-03T12:00:00Z",
    events: [
      { kind: "e2e-lead-time", leadTimeMs: 90_000_000 },
      { kind: "merge-queue", evicted: true, residencyMs: 500_000 },
      { kind: "concurrency-sample", activeSlots: 4, maxConcurrent: 4 },
      { kind: "pr-merge", autonomous: false, reverted: true },
    ],
    repoSnapshots: [
      {
        owner: "org",
        repo: "repo-a",
        observedAt: "2026-12-03T12:00:00Z",
        prs: [openPr(19, { mergeable: "CONFLICTING", hadPreviousPassingCi: true })],
      },
    ],
  });

  assert.equal(report.schemaVersion, 1);
  assert.ok(report.bottlenecks.length >= 4);
  assert.equal(report.bottlenecks[0]?.severity, "high");

  const json = JSON.parse(renderBottlenecksOutput(report, { ndjson: true })) as {
    readonly kind: string;
    readonly kpiRollup: {
      readonly mergeQueue: { readonly evictedCount: number };
    };
  };
  assert.equal(json.kind, "bottlenecks");
  assert.equal(json.kpiRollup.mergeQueue.evictedCount, 1);

  const pretty = renderBottlenecksOutput(report, { pretty: true });
  assert.match(pretty, /Automation KPI Scorecard/u);
  assert.match(pretty, /Active Bottlenecks/u);
  assert.match(pretty, /PR #19 blocked on conflicts/u);
});

test("bottlenecks slice emits low (>=4h), medium (>=24h), and high (>=72h) PR-age alerts and ignores <4h PRs", () => {
  const report = analyzeBottlenecks({
    observedAt: "2026-12-05T12:00:00Z",
    repoSnapshots: [
      {
        owner: "acme",
        repo: "svc",
        observedAt: "2026-12-05T12:00:00Z",
        prs: [],
        prTimestamps: [
          { number: 1, createdAt: "2026-12-05T10:00:00Z" },
          { number: 2, createdAt: "2026-12-05T07:00:00Z" },
          { number: 3, createdAt: "2026-12-04T06:00:00Z" },
          { number: 4, createdAt: "2026-12-01T12:00:00Z" },
        ],
      },
    ],
  });

  const prAges = report.bottlenecks.filter((b) => b.category === "pr-age");
  assert.equal(prAges.length, 3);
  const byId = new Map(prAges.map((b) => [b.id, b]));
  assert.equal(byId.has("pr-age-acme/svc-1"), false);
  assert.equal(byId.get("pr-age-acme/svc-2")?.severity, "low");
  assert.equal(byId.get("pr-age-acme/svc-3")?.severity, "medium");
  assert.equal(byId.get("pr-age-acme/svc-4")?.severity, "high");
});

test("bottlenecks collapses duplicate failing check names and downgrades draft PRs to low draft-pr", () => {
  const report = analyzeBottlenecks({
    observedAt: "2026-12-06T12:00:00Z",
    repoSnapshots: [
      {
        owner: "acme",
        repo: "api",
        observedAt: "2026-12-06T12:00:00Z",
        prs: [
          openPr(21, {
            checks: [
              { name: "CI Status", kind: "check", state: "FAILURE" },
              { name: "CI Status", kind: "check", state: "FAILURE" },
              { name: "CI Status", kind: "check", state: "FAILURE" },
              { name: "CI Status", kind: "check", state: "FAILURE" },
              { name: "Lint", kind: "check", state: "FAILURE" },
            ],
          }),
          openPr(22, {
            isDraft: true,
            reviewDecision: null,
            checks: [
              { name: "CI Status", kind: "check", state: "FAILURE" },
              { name: "CI Status", kind: "check", state: "FAILURE" },
            ],
          }),
          openPr(23, { isDraft: true, reviewDecision: null }),
        ],
      },
    ],
  });

  const byId = new Map(report.bottlenecks.map((b) => [b.id, b]));
  const readyPr = byId.get("pr-blocked-acme/api-21");
  assert.equal(readyPr?.category, "pr-blocker");
  assert.equal(readyPr?.severity, "high");
  assert.equal(readyPr?.summary, "PR #21 blocked on ci: CI Status failed (x4); Lint failed");

  const draftCiPr = byId.get("pr-blocked-acme/api-22");
  assert.equal(draftCiPr?.category, "draft-pr");
  assert.equal(draftCiPr?.severity, "low");
  assert.match(draftCiPr?.summary ?? "", /CI Status failed \(x2\)/u);

  const draftCleanPr = byId.get("pr-blocked-acme/api-23");
  assert.equal(draftCleanPr?.category, "draft-pr");
  assert.equal(draftCleanPr?.severity, "low");

  const highBlockers = report.bottlenecks.filter((b) => b.severity === "high");
  assert.deepEqual(
    highBlockers.map((b) => b.id),
    ["pr-blocked-acme/api-21"],
  );
});

test("bottlenecks enriches kpi-perf-budget with repository, metric, threshold, and up to 100 slowest deterministic offenders", () => {
  const events = [
    {
      kind: "perf-check",
      repository: "acme/api",
      workflow: "fast-check",
      durationMs: 120_000,
    },
    {
      kind: "perf-check",
      repository: "acme/api",
      workflow: "at-budget",
      durationMs: 300_000,
    },
    ...Array.from({ length: 12 }, (_, idx) => ({
      kind: "perf-check",
      repository: idx % 3 === 0 ? "acme/api" : "acme/web",
      job: `job-slow-${String(idx + 1).padStart(2, "0")}`,
      durationMs: 310_000 + idx * 15_000,
      ...(idx === 11 ? { url: "https://github.com/acme/web/actions/runs/9012" } : {}),
    })),
  ];

  const report = analyzeBottlenecks({
    observedAt: "2026-12-06T12:00:00Z",
    events,
  });

  const perfFinding = findingById(report, "kpi-perf-budget");
  assert.equal(perfFinding.repository, "fleet");
  assert.equal(perfFinding.metric, "perfBudget.durationMs");
  assert.equal(perfFinding.threshold, 300_000);
  assert.equal(perfFinding.topOffenders?.length, 12);
  assert.equal(perfFinding.topOffenders?.[0]?.job, "job-slow-12");
  assert.equal(perfFinding.topOffenders?.[0]?.repository, "acme/web");
  assert.equal(perfFinding.topOffenders?.[0]?.durationMs, 475_000);
  assert.equal(perfFinding.topOffenders?.[0]?.url, "https://github.com/acme/web/actions/runs/9012");
  assert.equal(perfFinding.topOffenders?.[9]?.job, "job-slow-03");
  assert.equal(perfFinding.topOffenders?.[9]?.durationMs, 340_000);
  assert.equal("url" in (perfFinding.topOffenders?.[9] ?? {}), false);

  const singleRepoReport = analyzeBottlenecks({
    observedAt: "2026-12-06T12:00:00Z",
    events: [
      {
        kind: "perf-check",
        repository: "acme/solo",
        workflow: "pr-require-checks",
        durationMs: 420_000,
      },
    ],
  });
  const soloPerf = findingById(singleRepoReport, "kpi-perf-budget");
  assert.equal(soloPerf.repository, "acme/solo");
  assert.equal(soloPerf.topOffenders?.length, 1);

  const pretty = renderBottlenecksOutput(report, { pretty: true });
  assert.match(pretty, /Perf Budget Top Offenders/u);
  assert.match(pretty, /job-slow-12/u);
});

test("bottlenecks deduplicates OTel checks lane-outcomes missing repository against matching perf-check workflow runs", () => {
  const report = analyzeBottlenecks({
    observedAt: "2026-12-09T12:00:00Z",
    events: [
      {
        kind: "lane-outcome",
        lane: "checks",
        stage: "checks",
        outcome: "success",
        runId: 9001,
        durationMs: 450_000,
      },
      {
        kind: "perf-check",
        repository: "acme/api",
        workflow: "pr-require-checks",
        name: "PR Require Checks",
        url: "https://github.com/acme/api/actions/runs/9001",
        runId: 9001,
        durationMs: 450_000,
      },
    ],
  });

  assert.equal(report.kpiRollup.perfBudget.checksCount, 1);
  assert.equal(report.kpiRollup.perfBudget.budgetBreaches, 1);
  const perfFinding = findingById(report, "kpi-perf-budget");
  assert.equal(perfFinding.repository, "acme/api");
  assert.equal(perfFinding.topOffenders?.length, 1);
  assert.equal(perfFinding.topOffenders?.[0]?.job, "PR Require Checks");
  assert.equal(perfFinding.topOffenders?.[0]?.repository, "acme/api");
  assert.equal(perfFinding.topOffenders?.[0]?.url, "https://github.com/acme/api/actions/runs/9001");
});

test("bottlenecks preserves distinct multi-shard deterministic check spans while excluding AI agent lanes from 5m check budget", () => {
  const report = analyzeBottlenecks({
    observedAt: "2026-12-09T12:00:00Z",
    events: [
      {
        kind: "lane-outcome",
        lane: "checks-repo-code",
        stage: "checks",
        outcome: "success",
        repository: "acme/api",
        runId: 9100,
        shardId: "shard-1",
        spanId: "aaaa000000000001",
        durationMs: 1_000,
      },
      {
        kind: "lane-outcome",
        lane: "checks-repo-code",
        stage: "checks",
        outcome: "success",
        repository: "acme/api",
        runId: 9100,
        shardId: "shard-2",
        spanId: "aaaa000000000002",
        durationMs: 600_000,
      },
      {
        kind: "lane-outcome",
        lane: "code-review",
        stage: "agent-leg",
        outcome: "success",
        repository: "acme/api",
        runId: 9101,
        spanId: "bbbb000000000001",
        durationMs: 900_000,
      },
    ],
  });

  assert.equal(report.kpiRollup.perfBudget.checksCount, 2);
  assert.equal(report.kpiRollup.perfBudget.budgetBreaches, 1);
  assert.equal(report.kpiRollup.perfBudget.maxDurationMs, 600_000);
  const perfFinding = findingById(report, "kpi-perf-budget");
  assert.equal(perfFinding.repository, "acme/api");
  assert.equal(perfFinding.topOffenders?.length, 1);
  assert.equal(perfFinding.topOffenders?.[0]?.durationMs, 600_000);
});

test("bottlenecks distinguishes sustained (>5m) from transient runner queue wait and deduplicates per (repo, runId)", () => {
  const transientReport = analyzeBottlenecks({
    observedAt: "2026-12-09T12:00:00Z",
    events: [
      {
        kind: "runner-queue-wait",
        repository: "acme/api",
        runId: 1001,
        workflow: "pr-require-checks",
        queueWaitMs: 360_000,
      },
      {
        kind: "perf-check",
        repository: "acme/api",
        runId: 1001,
        workflow: "pr-require-checks",
        durationMs: 45_000,
        queueWaitMs: 360_000,
      },
      ...Array.from({ length: 5 }, (_, idx) => ({
        kind: "runner-queue-wait",
        repository: "acme/api",
        runId: 1002 + idx,
        workflow: "pr-require-checks",
        queueWaitMs: 15_000,
      })),
    ],
  });
  assert.equal(transientReport.runnerQueueWait?.sampleCount, 6);
  assert.equal(transientReport.runnerQueueWait?.breachCount, 1);
  assert.equal(transientReport.runnerQueueWait?.sustained, false);
  assert.equal(
    transientReport.bottlenecks.some((b) => b.id === "kpi-runner-queue-wait"),
    false,
  );
  assert.equal(transientReport.kpiRollup.perfBudget.budgetBreaches, 0);

  const sustainedReport = analyzeBottlenecks({
    observedAt: "2026-12-09T12:00:00Z",
    events: [
      {
        kind: "runner-queue-wait",
        repository: "acme/api",
        runId: 2001,
        name: "PR Require Checks",
        queueWaitMs: 420_000,
        url: "https://github.com/acme/api/actions/runs/2001",
      },
      {
        kind: "runner-queue-wait",
        repository: "acme/api",
        runId: 2002,
        name: "PR Require Checks",
        queueWaitMs: 600_000,
        url: "https://github.com/acme/api/actions/runs/2002",
      },
      {
        kind: "runner-queue-wait",
        repository: "acme/api",
        runId: 2003,
        name: "PR Require Checks",
        queueWaitMs: 20_000,
      },
    ],
    mainRedDurationMs: 1_500_000,
    mainRedByRepo: [
      {
        repository: "acme/web",
        durationMs: 300_000,
        intervals: [
          {
            startAt: "2026-12-08T10:00:00.000Z",
            endAt: "2026-12-08T10:05:00.000Z",
            durationMs: 300_000,
          },
        ],
      },
      {
        repository: "acme/api",
        durationMs: 1_200_000,
        intervals: [
          {
            startAt: "2026-12-08T08:00:00.000Z",
            endAt: "2026-12-08T08:20:00.000Z",
            durationMs: 1_200_000,
          },
        ],
      },
    ],
  });

  assert.equal(sustainedReport.runnerQueueWait?.sustained, true);
  assert.equal(sustainedReport.runnerQueueWait?.breachCount, 2);
  const queueFinding = findingById(sustainedReport, "kpi-runner-queue-wait");
  assert.equal(queueFinding.category, "runner-queue-wait");
  assert.equal(queueFinding.repository, "acme/api");
  assert.equal(queueFinding.topOffenders?.[0]?.durationMs, 600_000);

  assert.equal(sustainedReport.mainRedDurationMs, 1_500_000);
  assert.equal(sustainedReport.mainRedByRepo?.[0]?.repository, "acme/api");
  assert.equal(sustainedReport.mainRedByRepo?.[1]?.repository, "acme/web");
  const mainRedFinding = findingById(sustainedReport, "kpi-main-red");
  assert.match(mainRedFinding.summary, /acme\/api 20\.0m/u);
});

test("bottlenecks surfaces max-turns and fallback-handoff spikes and exposes spendBreakdown + wasteSummary", () => {
  const report = analyzeBottlenecks({
    observedAt: "2026-12-10T12:00:00Z",
    events: [
      {
        kind: "lane-outcome",
        lane: "work-implementation",
        stage: "work",
        outcome: "failure",
        failureClass: "max-turns",
        stopReason: "error_max_turns",
        handoff: true,
        handoffReason: "quota-exhausted",
        credential: "CLAUDE_PRIMARY_KEY",
        models: ["claude-opus-4-6"],
        runId: 1001,
        costUsd: 2.5,
        usage: {
          input: 10_000,
          output: 2_000,
          cacheRead: 5_000,
          cacheCreation: 1_500,
        },
      },
      {
        kind: "lane-outcome",
        lane: "pr-run-plugin-evals",
        stage: "evals",
        outcome: "failure",
        stopReason: "error_max_turns",
        handoff: true,
        handoffReason: "rate-limit",
        credential: "CLAUDE_EVAL_KEY",
        models: ["claude-sonnet-4-6"],
        runId: 1002,
        costUsd: 3.0,
        usage: {
          input: 12_000,
          output: 3_000,
          cacheRead: 6_000,
          cacheCreation: 2_000,
        },
      },
    ],
  });

  const maxTurnsFinding = findingById(report, "kpi-max-turns");
  assert.equal(maxTurnsFinding.category, "tokens");
  assert.equal(maxTurnsFinding.severity, "high");
  assert.equal(maxTurnsFinding.metricValue, 2);
  assert.match(maxTurnsFinding.summary, /2 run\(s\) hit max-turns/u);
  assert.match(maxTurnsFinding.summary, /\$5\.50 capped/u);

  const handoffFinding = findingById(report, "kpi-fallback-handoffs");
  assert.equal(handoffFinding.category, "tokens");
  assert.equal(handoffFinding.severity, "high");
  assert.equal(handoffFinding.metricValue, 2);
  assert.match(handoffFinding.summary, /quota-exhausted \(1\)/u);

  assert.equal(report.spendBreakdown?.totalCacheCreationTokens, 3_500);
  assert.equal(report.spendBreakdown?.spendByCategory.automation.costUsd, 2.5);
  assert.equal(report.spendBreakdown?.spendByCategory.evals.costUsd, 3);
  assert.equal(report.wasteSummary?.maxTurnsCount, 2);
  assert.equal(report.wasteSummary?.fallbackHandoffCount, 2);
});

test("bottlenecks formats 24h-48h main-red durations in hours matching DoD scorecard and >=48h in days", () => {
  const report = analyzeBottlenecks({
    observedAt: "2026-12-12T12:00:00Z",
    mainRedDurationMs: 50.4 * 3_600_000,
    mainRedByRepo: [
      {
        repository: "acme/long",
        durationMs: 35.2 * 3_600_000,
        currentlyRed: false,
        intervals: [
          {
            startAt: "2026-12-10T00:00:00.000Z",
            endAt: "2026-12-11T11:12:00.000Z",
            durationMs: 35.2 * 3_600_000,
          },
        ],
      },
    ],
  });
  const finding = findingById(report, "kpi-main-red");
  assert.match(finding.summary, /2\.1d\/7d/u);
  assert.match(finding.summary, /acme\/long 35\.2h/u);
});

test("bottlenecks scopes perf-event deduplication to (runId, runAttempt) so attempt-2 perf-check never drops attempt-1 breach", () => {
  const report = analyzeBottlenecks({
    observedAt: "2026-12-16T04:00:00Z",
    events: [
      {
        kind: "lane-outcome",
        repository: "acme/api",
        lane: "checks",
        stage: "checks",
        outcome: "success",
        runId: 9002,
        runAttempt: 1,
        durationMs: 600_000,
      },
      {
        kind: "lane-outcome",
        repository: "acme/api",
        lane: "checks",
        stage: "checks",
        outcome: "success",
        runId: 9002,
        runAttempt: 2,
        durationMs: 1_000,
      },
      {
        kind: "perf-check",
        repository: "acme/api",
        workflow: "pr-require-checks",
        name: "PR Require Checks",
        runId: 9002,
        runAttempt: 2,
        durationMs: 1_000,
      },
    ],
  });

  assert.equal(report.kpiRollup.perfBudget.checksCount, 2);
  assert.equal(report.kpiRollup.perfBudget.budgetBreaches, 1);
  assert.equal(report.kpiRollup.perfBudget.maxDurationMs, 600_000);
});

test("bottlenecks reconciles OTLP spans for max-turns/perf offenders, handles hyphenated max-turns, and detects single-repo saturation", () => {
  const report = analyzeBottlenecks({
    observedAt: "2026-12-16T05:00:00Z",
    mainRedIncompleteRepos: ["acme/truncated"],
    events: [
      {
        kind: "lane-outcome",
        repository: "acme/app",
        lane: "work-implementation",
        stage: "work",
        outcome: "failure",
        stopReason: "max-turns",
        runId: 5001,
        durationMs: 90_000,
        recordedAt: "2026-12-16T04:50:00Z",
      },
      {
        resourceSpans: [
          {
            resource: { attributes: [] },
            scopeSpans: [
              {
                spans: [
                  {
                    traceId: "a".repeat(32),
                    spanId: "b".repeat(16),
                    status: { code: 1 },
                    attributes: [
                      { key: "automation.repository", value: { stringValue: "acme/api" } },
                      { key: "automation.lane", value: { stringValue: "pr-require-checks" } },
                      { key: "automation.stage", value: { stringValue: "checks" } },
                      { key: "automation.run_id", value: { stringValue: "5002" } },
                      { key: "automation.duration_ms", value: { intValue: 420_000 } },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
      { kind: "concurrency-sample", repository: "acme/busy", activeSlots: 3, maxConcurrent: 3 },
      { kind: "concurrency-sample", repository: "acme/idle-1", activeSlots: 0, maxConcurrent: 3 },
      { kind: "concurrency-sample", repository: "acme/idle-2", activeSlots: 0, maxConcurrent: 3 },
      { kind: "concurrency-sample", repository: "acme/idle-3", activeSlots: 0, maxConcurrent: 3 },
    ],
  });

  const maxTurns = findingById(report, "kpi-max-turns");
  assert.equal(maxTurns.topOffenders?.length, 1);
  assert.equal(maxTurns.topOffenders?.[0]?.recordedAt, "2026-12-16T04:50:00Z");

  const perf = findingById(report, "kpi-perf-budget");
  assert.equal(perf.topOffenders?.length, 1);

  const conc = findingById(report, "kpi-concurrency-saturation");
  assert.equal(conc.repository, "acme/busy");
  assert.deepEqual(report.mainRedIncompleteRepos, ["acme/truncated"]);
});

test("repo-scoped concurrency samples detect per-repo saturation without distorting fleet utilization", () => {
  const report = analyzeBottlenecks({
    observedAt: "2026-12-20T12:00:00Z",
    events: [
      { kind: "concurrency-sample", activeSlots: 3, maxConcurrent: 12 },
      {
        kind: "concurrency-sample",
        scope: "repo",
        repository: "acme/busy",
        activeSlots: 3,
        maxConcurrent: 3,
      },
    ],
  });

  assert.equal(report.kpiRollup.concurrencySaturation.avgUtilization, 0.25);
  assert.equal(report.kpiRollup.concurrencySaturation.saturationRate, 0);
  const conc = findingById(report, "kpi-concurrency-saturation");
  assert.equal(conc.repository, "acme/busy");

  const partialRedReport = analyzeBottlenecks({
    observedAt: "2026-12-20T12:00:00Z",
    mainRedDurationMs: null,
    knownMainRedDurationMs: 25 * 60_000,
    mainRedIncompleteRepos: ["acme/truncated"],
    mainRedByRepo: [
      {
        repository: "acme/red-now",
        durationMs: 25 * 60_000,
        currentlyRed: true,
        intervals: [
          {
            startAt: "2026-12-20T11:35:00Z",
            endAt: "2026-12-20T12:00:00Z",
            durationMs: 25 * 60_000,
          },
        ],
      },
    ],
  });
  assert.equal(partialRedReport.mainRedDurationMs, null);
  const mainRedAlert = findingById(partialRedReport, "kpi-main-red");
  assert.equal(mainRedAlert.repository, "acme/red-now");
});

test("analyzeBottlenecks emits harness-problems finding and markdown table for unattended runs reporting harnessProblems", () => {
  const report = analyzeBottlenecks({
    observedAt: "2026-12-22T12:00:00Z",
    events: [
      {
        schemaVersion: 1,
        runId: "9001",
        repository: "acme/alpha",
        stage: "code-review",
        status: "pass",
        harness: "claude-code",
        provider: "anthropic",
        model: "claude-sonnet-4-6",
        routing: {
          workType: "review",
          capabilityTier: "balanced",
          enforcement: "catalog-enforced",
        },
        stopReason: "completed",
        usage: {
          inputTokens: 1000,
          outputTokens: 200,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          contextWindowTokens: 200_000,
        },
        cost: { amountUsd: 0.02, source: "cli-reported" },
        durationMs: 5000,
        turnsUsed: 4,
        harnessProblems: ["stale lockfile in container image", "npm registry timeout"],
        discloseLimits: { maxTurns: true, timeoutMs: 600_000 },
        recordedAt: "2026-12-22T11:30:00Z",
      },
      {
        eventType: "stage.completed",
        traceparent: "00-11111111111111111111111111111111-2222222222222222-01",
        repository: "acme/alpha",
        stage: "work-implementation",
        status: "failed",
        timestamp: "2026-12-22T11:45:00Z",
        runRef: { id: "9002" },
        dispatchMetadata: {
          harnessProblems: ["shell tool exited 127 for ripgrep"],
          harnessProblemsCount: 1,
        },
      },
    ],
  });

  const finding = findingById(report, "kpi-harness-problems");
  assert.equal(finding.category, "harness-problems");
  assert.equal(finding.severity, "medium");
  assert.equal(finding.repository, "acme/alpha");
  assert.equal(finding.metricValue, 3);
  assert.match(finding.summary, /3 harness problem\(s\) reported across 2 run\(s\)/u);
  assert.equal(report.harnessProblems?.totalProblems, 3);
  assert.equal(report.harnessProblems?.affectedRuns, 2);
  assert.deepEqual(report.harnessProblems?.affectedRepos, ["acme/alpha"]);

  const pretty = renderBottlenecksOutput(report, { pretty: true });
  assert.match(pretty, /#### Harness Problems/u);
  assert.match(pretty, /stale lockfile in container image/u);
  assert.match(pretty, /shell tool exited 127 for ripgrep/u);
});

test("summarizeHarnessProblems counts distinct runs across multi-lane workflow runs and dedupes paired run+lane records without shared spanId", () => {
  const report = analyzeBottlenecks({
    observedAt: "2026-12-22T12:00:00Z",
    events: [
      {
        kind: "lane-outcome",
        repository: "acme/alpha",
        runId: "8100",
        stage: "pr-pipeline",
        lane: "code-review",
        outcome: "success",
        recordedAt: "2026-12-22T11:00:00Z",
        harnessProblems: ["stale lockfile"],
      },
      {
        kind: "lane-outcome",
        repository: "acme/alpha",
        runId: "8100",
        stage: "pr-pipeline",
        lane: "code-review",
        outcome: "success",
        recordedAt: "2026-12-22T11:01:00Z",
        harnessProblems: ["stale lockfile"],
      },
      {
        kind: "lane-outcome",
        repository: "acme/alpha",
        runId: "8100",
        stage: "pr-pipeline",
        lane: "security-review",
        outcome: "success",
        recordedAt: "2026-12-22T11:02:00Z",
        harnessProblems: ["missing gh cli"],
      },
      {
        kind: "lane-outcome",
        repository: "acme/alpha",
        runId: "8100",
        stage: "pr-pipeline",
        lane: "checks",
        outcome: "success",
        recordedAt: "2026-12-22T11:03:00Z",
        harnessProblems: ["timeout waiting for runner"],
      },
      {
        kind: "lane-outcome",
        repository: "acme/alpha",
        stage: "triage",
        lane: "triage",
        outcome: "success",
        recordedAt: "2026-12-22T11:04:00Z",
        harnessProblems: ["untracked run problem"],
      },
    ],
  });

  assert.equal(report.harnessProblems?.affectedRuns, 2);
  assert.equal(report.harnessProblems?.totalProblems, 4);
  assert.deepEqual(report.harnessProblems?.byRepository?.["acme/alpha"], {
    totalProblems: 4,
    affectedRuns: 2,
  });
});

test("analyzeBottlenecks preserves harnessProblems when duplicate lane-outcome records arrive in either order", () => {
  const plain = {
    kind: "lane-outcome",
    repository: "acme/alpha",
    runId: "8200",
    runAttempt: 1,
    lane: "code-review",
    stage: "code-review",
    spanId: "1122334455667788",
    outcome: "success",
    recordedAt: "2026-12-22T11:00:00Z",
  };
  const withHarness = {
    ...plain,
    harnessProblems: ["container cache permission denied"],
    discloseLimits: { maxTurns: true },
  };

  for (const events of [
    [plain, withHarness],
    [withHarness, plain],
  ]) {
    const report = analyzeBottlenecks({ observedAt: "2026-12-22T12:00:00Z", events });
    assert.equal(report.harnessProblems?.totalProblems, 1);
    assert.equal(report.harnessProblems?.affectedRuns, 1);
    const finding = report.bottlenecks.find((b) => b.id === "kpi-harness-problems");
    assert.ok(finding, "expected kpi-harness-problems finding regardless of arrival order");
  }
});

test("analyzeBottlenecks ranks live currentlyRed main outages above minor cancelled-run waste by normalized impact score", () => {
  const cancelledRuns = Array.from({ length: 5 }, (_, idx) => ({
    kind: "workflow-run",
    repository: "acme/noisy",
    runId: 9900 + idx,
    runAttempt: 1,
    workflow: "pr-require-checks",
    outcome: "cancellation",
    durationMs: 180_000,
    recordedAt: `2026-12-22T11:0${idx}:00Z`,
  }));

  const report = analyzeBottlenecks({
    observedAt: "2026-12-22T12:00:00Z",
    events: cancelledRuns,
    mainRedDurationMs: 600_000,
    mainRedByRepo: [
      {
        repository: "acme/core",
        durationMs: 600_000,
        currentlyRed: true,
        intervals: [
          {
            startAt: "2026-12-22T11:50:00Z",
            endAt: "2026-12-22T12:00:00Z",
            durationMs: 600_000,
          },
        ],
      },
    ],
  });

  const mainRedIdx = report.bottlenecks.findIndex((b) => b.id === "kpi-main-red");
  const cancelledIdx = report.bottlenecks.findIndex((b) => b.id === "kpi-cancelled-run-waste");
  assert.ok(mainRedIdx >= 0, "expected live kpi-main-red finding");
  assert.ok(cancelledIdx >= 0, "expected kpi-cancelled-run-waste finding");
  assert.equal(report.bottlenecks[mainRedIdx]?.severity, "high");
  assert.ok(
    mainRedIdx < cancelledIdx,
    "live currentlyRed main outage must rank strictly above cancelled-run waste",
  );
});

test("analyzeBottlenecks scores count-based findings monotonically so 5 demotions outrank 1 demotion", () => {
  const makeDemotions = (n: number) =>
    Array.from({ length: n }, (_, idx) => ({
      number: idx + 1,
      signal: "ci-red",
      sha: SHA,
      title: `Demotion ${idx + 1}`,
    }));
  const report = analyzeBottlenecks({
    observedAt: "2026-12-22T12:00:00Z",
    repoSnapshots: [
      {
        owner: "acme",
        repo: "one-demotion",
        observedAt: "2026-12-22T12:00:00Z",
        prs: [],
        unattendedMergeDemotions: makeDemotions(1),
      },
      {
        owner: "acme",
        repo: "five-demotions",
        observedAt: "2026-12-22T12:00:00Z",
        prs: [],
        unattendedMergeDemotions: makeDemotions(5),
      },
    ],
  });
  const fiveIdx = report.bottlenecks.findIndex(
    (b) => b.id === "unattended-merge-demoted-acme/five-demotions",
  );
  const oneIdx = report.bottlenecks.findIndex(
    (b) => b.id === "unattended-merge-demoted-acme/one-demotion",
  );
  assert.ok(fiveIdx >= 0 && oneIdx >= 0);
  assert.ok(fiveIdx < oneIdx, "5 demotions must rank strictly above 1 demotion");
});

test("analyzeBottlenecks surfaces harnessProblems from OTel spans (JSON array and arrayValue), lane-outcomes, and count-only records", () => {
  const startNs = String(BigInt(Date.parse("2026-12-26T10:00:00Z")) * 1_000_000n);
  const endNs = String(BigInt(Date.parse("2026-12-26T10:00:30Z")) * 1_000_000n);
  const report = analyzeBottlenecks({
    observedAt: "2026-12-26T12:00:00Z",
    events: [
      {
        resourceSpans: [
          {
            resource: {
              attributes: [{ key: "vcs.repository.name", value: { stringValue: "acme/alpha" } }],
            },
            scopeSpans: [
              {
                spans: [
                  {
                    traceId: "10000000000000000000000000000001",
                    spanId: "1000000000000001",
                    startTimeUnixNano: startNs,
                    endTimeUnixNano: endNs,
                    status: { code: 1 },
                    attributes: [
                      { key: "automation.run_id", value: { stringValue: "9301" } },
                      { key: "automation.lane", value: { stringValue: "code-review" } },
                      { key: "automation.stage", value: { stringValue: "code-review" } },
                      { key: "automation.status", value: { stringValue: "pass" } },
                      { key: "gen_ai.request.model", value: { stringValue: "none" } },
                      {
                        key: "automation.harness_problems",
                        value: { stringValue: '["missing jq in PATH","stale lockfile"]' },
                      },
                    ],
                  },
                  {
                    traceId: "10000000000000000000000000000002",
                    spanId: "1000000000000002",
                    startTimeUnixNano: startNs,
                    endTimeUnixNano: endNs,
                    status: { code: 1 },
                    attributes: [
                      { key: "automation.run_id", value: { stringValue: "9302" } },
                      { key: "automation.lane", value: { stringValue: "work-implementation" } },
                      { key: "automation.stage", value: { stringValue: "work" } },
                      { key: "automation.status", value: { stringValue: "pass" } },
                      {
                        key: "automation.harness_problems",
                        value: {
                          arrayValue: {
                            values: [{ stringValue: "gh auth expired mid-run" }],
                          },
                        },
                      },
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
        repository: "acme/beta",
        runId: "9303",
        lane: "pull-request-review",
        stage: "pr-pipeline",
        outcome: "success",
        harnessProblemsCount: 2,
        recordedAt: "2026-12-26T10:05:00Z",
      },
    ],
  });

  assert.equal(report.harnessProblems?.totalProblems, 5);
  assert.equal(report.harnessProblems?.affectedRuns, 3);
  assert.deepEqual(report.harnessProblems?.affectedRepos, ["acme/alpha", "acme/beta"]);
  const finding = findingById(report, "kpi-harness-problems");
  assert.equal(finding.severity, "high");
  assert.match(finding.summary, /5 harness problem\(s\) reported across 3 run\(s\)/u);

  const pretty = renderBottlenecksOutput(report, { pretty: true });
  assert.match(pretty, /missing jq in PATH; stale lockfile/u);
  assert.match(pretty, /gh auth expired mid-run/u);
  assert.match(pretty, /2 reported/u);
});

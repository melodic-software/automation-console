import assert from "node:assert/strict";
import { test } from "node:test";

import { analyzeBottlenecks } from "../bottlenecks/index.ts";
import { buildDashboardViewModel, renderMonitor } from "../dashboard/index.ts";
import { computeJobLevelRunTiming, extractQueueWaitMs } from "./artifact-timing.ts";
import { createGitHubEtagClient, mapWorkflowRunsToEvents } from "./index.ts";
import { createJobTimingFetcher } from "./job-timing-fetcher.ts";

test("extractQueueWaitMs returns null for run_attempt >= 2 and computeJobLevelRunTiming computes initial queue, inter-job hop wait, and true job exec", () => {
  assert.equal(
    extractQueueWaitMs({
      run_attempt: 2,
      created_at: "2026-12-20T00:00:00Z",
      run_started_at: "2026-12-20T06:00:00Z",
    }),
    null,
  );

  const jobTiming = computeJobLevelRunTiming([
    {
      id: 1,
      name: "resolve-context",
      status: "completed",
      conclusion: "success",
      created_at: "2026-12-20T02:26:46Z",
      started_at: "2026-12-20T02:27:06Z",
      completed_at: "2026-12-20T02:27:46Z",
    },
    {
      id: 2,
      name: "unit-tests",
      status: "completed",
      conclusion: "success",
      created_at: "2026-12-20T02:27:46Z",
      started_at: "2026-12-20T02:50:46Z",
      completed_at: "2026-12-20T02:52:46Z",
    },
  ]);
  assert.ok(jobTiming);
  assert.equal(jobTiming.initialQueueWaitMs, 20_000);
  assert.equal(jobTiming.interJobHopWaitMs, 1_380_000);
  assert.equal(jobTiming.totalQueueWaitMs, 1_400_000);
  assert.equal(jobTiming.trueJobExecMs, 160_000);
  assert.equal(jobTiming.jobs.length, 2);
});

test("createJobTimingFetcher selectively fetches and permanently caches /jobs for completed slow runs and surfaces hop waits in UI", async () => {
  let jobApiCalls = 0;
  const client = createGitHubEtagClient({
    token: "ghs_job_timing_test",
    fetchImpl: async (url) => {
      const target = String(url);
      if (target.includes("/actions/runs/5001/jobs")) {
        jobApiCalls += 1;
        return new Response(
          JSON.stringify({
            jobs: [
              {
                id: 10,
                name: "detect-changes",
                status: "completed",
                conclusion: "success",
                created_at: "2026-12-20T02:00:00Z",
                started_at: "2026-12-20T02:00:10Z",
                completed_at: "2026-12-20T02:00:40Z",
              },
              {
                id: 11,
                name: "unit-tests",
                status: "completed",
                conclusion: "success",
                created_at: "2026-12-20T02:00:40Z",
                started_at: "2026-12-20T02:10:40Z",
                completed_at: "2026-12-20T02:12:40Z",
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ jobs: [] }), { status: 200 });
    },
  });

  const fetcher = createJobTimingFetcher(client);
  const runs = [
    {
      id: 5001,
      run_attempt: 1,
      status: "completed",
      conclusion: "success",
      created_at: "2026-12-20T02:00:00Z",
      run_started_at: "2026-12-20T02:00:10Z",
      updated_at: "2026-12-20T02:12:40Z",
    },
    {
      id: 5002,
      run_attempt: 1,
      status: "completed",
      conclusion: "success",
      created_at: "2026-12-20T02:00:00Z",
      run_started_at: "2026-12-20T02:00:02Z",
      updated_at: "2026-12-20T02:00:32Z",
    },
  ];
  const observedAtMs = Date.parse("2026-12-20T02:15:00Z");
  const m1 = await fetcher.collectForRuns({
    owner: "acme",
    repo: "repo",
    repoKey: "acme/repo",
    runs,
    observedAtMs,
  });
  assert.equal(jobApiCalls, 1, "only slow completed run 5001 should fetch /jobs");
  const timing = m1.get("5001:1");
  assert.ok(timing);
  assert.equal(timing.initialQueueWaitMs, 10_000);
  assert.equal(timing.interJobHopWaitMs, 600_000);
  assert.equal(timing.trueJobExecMs, 150_000);

  const m2 = await fetcher.collectForRuns({
    owner: "acme",
    repo: "repo",
    repoKey: "acme/repo",
    runs,
    observedAtMs: observedAtMs + 60_000,
  });
  assert.equal(jobApiCalls, 1, "completed run job timing must be permanently cached");
  assert.equal(m2.get("5001:1")?.interJobHopWaitMs, 600_000);

  const bottlenecks = analyzeBottlenecks({
    observedAt: "2026-12-20T02:15:00Z",
    events: [
      {
        kind: "runner-queue-wait",
        repository: "acme/repo",
        runId: 5001,
        runAttempt: 1,
        workflow: "pr-require-checks",
        queueWaitMs: 610_000,
        initialQueueWaitMs: 10_000,
        interJobHopWaitMs: 600_000,
      },
    ],
  });
  const vm = buildDashboardViewModel({ bottlenecks }, { generatedAt: "2026-12-20T02:15:00Z" });
  const queueCard = vm.kpiCards.find((c) => c.id === "runner-queue-wait");
  assert.ok(queueCard, "expected Runner Queue & Hop Wait KPI card");
  assert.match(queueCard.detail, /hop p50 10\.0m/u);
});

test("createJobTimingFetcher paginates multi-page /jobs before caching and skips caching truncated runs", async () => {
  const page1Jobs = Array.from({ length: 100 }, (_, i) => ({
    id: i + 1,
    name: `matrix-${i + 1}`,
    status: "completed",
    conclusion: "success",
    created_at: "2026-12-20T02:00:00Z",
    started_at: "2026-12-20T02:01:00Z",
    completed_at: "2026-12-20T02:02:00Z",
  }));
  const page2Jobs = [
    {
      id: 101,
      name: "summary",
      status: "completed",
      conclusion: "success",
      created_at: "2026-12-20T02:02:00Z",
      started_at: "2026-12-20T02:07:00Z",
      completed_at: "2026-12-20T02:08:00Z",
    },
  ];

  let multiPageCalls = 0;
  const client = createGitHubEtagClient({
    token: "ghs_jobs_pages",
    fetchImpl: async (url) => {
      const target = String(url);
      if (target.includes("/runs/7001/jobs")) {
        multiPageCalls += 1;
        if (target.includes("&page=2")) {
          return new Response(JSON.stringify({ total_count: 101, jobs: page2Jobs }), {
            status: 200,
          });
        }
        return new Response(JSON.stringify({ total_count: 101, jobs: page1Jobs }), {
          status: 200,
          headers: {
            link: '<https://api.github.com/repos/acme/repo/actions/runs/7001/jobs?per_page=100&page=2>; rel="next"',
          },
        });
      }
      if (target.includes("/runs/7002/jobs")) {
        return new Response(JSON.stringify({ total_count: 350, jobs: page1Jobs }), {
          status: 200,
          headers: {
            link: '<https://api.github.com/repos/acme/repo/actions/runs/7002/jobs?per_page=100&page=2>; rel="next"',
          },
        });
      }
      return new Response(JSON.stringify({ jobs: [] }), { status: 200 });
    },
  });

  const limits: string[] = [];
  const fetcher = createJobTimingFetcher(client, {
    maxJobPages: 2,
    onLimit: (_repo, msg) => limits.push(msg),
  });
  const slowRuns = [
    {
      id: 7001,
      run_attempt: 1,
      status: "completed",
      conclusion: "success",
      created_at: "2026-12-20T02:00:00Z",
      run_started_at: "2026-12-20T02:01:00Z",
      updated_at: "2026-12-20T02:08:00Z",
    },
    {
      id: 7002,
      run_attempt: 1,
      status: "completed",
      conclusion: "success",
      created_at: "2026-12-20T02:00:00Z",
      run_started_at: "2026-12-20T02:01:00Z",
      updated_at: "2026-12-20T02:15:00Z",
    },
  ];
  const res1 = await fetcher.collectForRuns({
    owner: "acme",
    repo: "repo",
    repoKey: "acme/repo",
    runs: slowRuns,
    observedAtMs: Date.parse("2026-12-20T02:20:00Z"),
  });

  const timing7001 = res1.get("7001:1");
  assert.ok(timing7001);
  assert.equal(timing7001.jobs.length, 101);
  assert.equal(timing7001.initialQueueWaitMs, 60_000);
  assert.equal(timing7001.interJobHopWaitMs, 300_000);
  assert.equal(timing7001.trueJobExecMs, 120_000);
  assert.equal(multiPageCalls, 2);

  assert.equal(
    res1.get("7002:1"),
    undefined,
    "truncated run must fall back instead of returning partial totals",
  );
  assert.equal(fetcher.size(), 1, "only complete run 7001 may be permanently cached");
  assert.equal(limits.length, 1);
  assert.match(limits[0] ?? "", /7002/u);
});

test("computeJobLevelRunTiming computes zero inter-job hop wait and union wall-clock exec for parallel fan-out jobs", () => {
  const parallelJobs = Array.from({ length: 20 }, (_, i) => ({
    id: i + 1,
    name: `shard-${i + 1}`,
    status: "completed",
    conclusion: "success",
    created_at: "2026-12-20T02:00:00Z",
    started_at: "2026-12-20T02:01:00Z",
    completed_at: "2026-12-20T02:02:00Z",
  }));

  const summary = computeJobLevelRunTiming(parallelJobs);
  assert.ok(summary);
  assert.equal(summary.initialQueueWaitMs, 60_000);
  assert.equal(summary.interJobHopWaitMs, 0);
  assert.equal(summary.totalQueueWaitMs, 60_000);
  assert.equal(summary.trueJobExecMs, 60_000);

  const twoStageFanOut = [
    {
      id: 1,
      name: "detect",
      status: "completed",
      conclusion: "success",
      created_at: "2026-12-20T02:00:00Z",
      started_at: "2026-12-20T02:00:10Z",
      completed_at: "2026-12-20T02:00:40Z",
    },
    ...Array.from({ length: 10 }, (_, i) => ({
      id: i + 2,
      name: `check-${i + 1}`,
      status: "completed",
      conclusion: "success",
      created_at: "2026-12-20T02:00:40Z",
      started_at: "2026-12-20T02:01:40Z",
      completed_at: "2026-12-20T02:02:40Z",
    })),
  ];
  const staged = computeJobLevelRunTiming(twoStageFanOut);
  assert.ok(staged);
  assert.equal(staged.initialQueueWaitMs, 10_000);
  assert.equal(staged.interJobHopWaitMs, 60_000);
  assert.equal(staged.trueJobExecMs, 90_000);
});

test("mapWorkflowRunsToEvents falls back to run htmlUrl when job.url is empty and overview empty-state matches broadened filter", () => {
  const events = mapWorkflowRunsToEvents({
    runs: [
      {
        id: 6001,
        run_attempt: 1,
        path: ".github/workflows/pr-require-checks.yml",
        html_url: "https://github.com/acme/repo/actions/runs/6001",
        status: "completed",
        conclusion: "success",
        created_at: "2026-12-20T02:00:00Z",
        run_started_at: "2026-12-20T02:00:10Z",
        updated_at: "2026-12-20T02:01:10Z",
      },
    ],
    repoKey: "acme/repo",
    artifactSpanRunIds: new Set(),
    artifactLaneOutcomeRunIds: new Set(),
    observedAt: "2026-12-20T02:05:00Z",
    jobTimingsByRunKey: new Map([
      [
        "6001:1",
        {
          initialQueueWaitMs: 10_000,
          interJobHopWaitMs: 0,
          totalQueueWaitMs: 10_000,
          trueJobExecMs: 60_000,
          jobs: [{ id: 1, name: "check", queueWaitMs: 10_000, execDurationMs: 60_000, url: "" }],
        },
      ],
    ]),
  });
  const perfCheck = events.find((e) => e.kind === "perf-check");
  assert.equal(perfCheck?.url, "https://github.com/acme/repo/actions/runs/6001");

  const observedAt = "2026-12-20T05:00:00Z";
  const vm = buildDashboardViewModel(
    {
      status: {
        schemaVersion: 1,
        observedAt,
        summary: {
          repoCount: 1,
          totalPrs: 0,
          readyPrs: 0,
          waitingPrs: 0,
          blockedPrs: 0,
          ciRegressions: 0,
          ownerGatePendingPrs: 0,
        },
        repositories: [
          {
            repository: "acme/idle",
            observedAt,
            prCount: 0,
            readyCount: 0,
            waitingCount: 0,
            blockedCount: 0,
            frontierPr: null,
            ciRegressions: [],
            ownerGatePendingPrs: [],
            openReadyIssues: 0,
            activeWipSlots: 0,
            maxConcurrent: 4,
            verdicts: [],
          },
        ],
      },
    },
    { generatedAt: observedAt },
  );
  const fleetHtml = renderMonitor(vm, new URLSearchParams("view=overview"));
  assert.match(fleetHtml, /No open pull requests, ready issues, or blocked items\./u);
  const repoHtml = renderMonitor(vm, new URLSearchParams("view=overview&repo=acme/idle"));
  assert.match(repoHtml, /No open pull requests\./u);
});

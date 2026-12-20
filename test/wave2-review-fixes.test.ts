import assert from "node:assert/strict";
import { test } from "node:test";

import type { CoverageGap } from "../src/shared/types.ts";
import { analyzeBottlenecks } from "../src/slices/bottlenecks/index.ts";
import type { CachedArtifactEntry } from "../src/slices/daemon/artifact-disk-cache.ts";
import { collectRepoArtifactsBatch } from "../src/slices/daemon/artifact-pagination.ts";
import { buildCycleReports } from "../src/slices/daemon/cycle-reports.ts";
import type { GitHubEtagClient } from "../src/slices/daemon/github-etag-client.ts";
import { createGitHubEtagClient } from "../src/slices/daemon/index.ts";
import {
  computeJobLevelRunTiming,
  createJobTimingFetcher,
} from "../src/slices/daemon/job-timing-fetcher.ts";
import {
  fetchGatedOpenPrsGraphql,
  fetchPaginatedCheckRuns,
  fetchPaginatedOpenPulls,
} from "../src/slices/daemon/pr-fetch-helpers.ts";
import { mapWorkflowRunsToEvents } from "../src/slices/daemon/telemetry-mappers.ts";
import { buildTestZip } from "../src/slices/daemon/test-zip.ts";
import { buildDashboardViewModel, renderMonitor } from "../src/slices/dashboard/index.ts";
import { filterRows } from "../src/slices/dashboard/records.ts";
import { collectRunsFromSnapshot } from "../src/slices/web-ui/snapshot-runs.ts";

function makeBaseQuery(q: string) {
  return {
    hub: "pulls" as const,
    tab: "slow",
    view: "slow",
    repo: "",
    q,
    filter: "",
    group: "",
    open: "",
    page: "1",
    size: "24",
    theme: "auto" as const,
    accent: "emerald" as const,
    signals: "semantic" as const,
    density: "comfortable" as const,
    flash: "",
  };
}

test("artifact pagination drains all pages across multiple cold-limited cycles instead of stopping on an all-cached page 1", async () => {
  const now = Date.parse("2026-12-20T05:00:00Z");
  const allArtifacts = Array.from({ length: 150 }, (_, idx) => ({
    id: 2000 - idx,
    name: `automation-otel-${2000 - idx}`,
    expired: false,
    created_at: "2026-12-20T04:00:00Z",
  }));
  const zipBytes = buildTestZip([
    {
      name: "telemetry.jsonl",
      content: `${JSON.stringify({ kind: "lane-outcome", repository: "acme/backlog", runId: "1", lane: "checks", outcome: "success", recordedAt: "2026-12-20T04:00:00Z" })}\n`,
      method: 8,
    },
  ]);

  let pagesFetched = 0;
  const client = createGitHubEtagClient({
    token: "ghs_backlog_test",
    fetchImpl: async (url) => {
      const target = String(url);
      if (target.includes("/actions/artifacts?")) {
        pagesFetched += 1;
        const page = Number(new URL(target).searchParams.get("page") ?? "1");
        const slice = allArtifacts.slice((page - 1) * 100, page * 100);
        return new Response(
          JSON.stringify({ total_count: allArtifacts.length, artifacts: slice }),
          { status: 200 },
        );
      }
      if (target.endsWith("/zip")) {
        return new Response(Buffer.from(zipBytes), { status: 200 });
      }
      return new Response("{}", { status: 404 });
    },
  });

  const cachedMap = new Map<number, CachedArtifactEntry>();
  const runCycle = () =>
    collectRepoArtifactsBatch({
      client,
      owner: "acme",
      repo: "backlog",
      repoKey: "acme/backlog",
      cutoffMs: Date.parse("2026-12-19T00:00:00Z"),
      maxColdArtifactsPerRepo: 20,
      maxArtifactPages: 10,
      artifactConcurrency: 4,
      getCachedArtifact: (id) => cachedMap.get(id),
      setCachedArtifact: (id, entry) => {
        cachedMap.set(id, entry);
      },
      allCachedEntries: () => cachedMap.values(),
      diskCacheEnabled: true,
      cacheTtlMs: 86_400_000,
      nowMs: () => now,
    });

  for (let cycle = 1; cycle <= 8; cycle += 1) {
    await runCycle();
  }
  assert.equal(cachedMap.size, 150, "all 150 artifacts across pages 1 and 2 must be cached");

  pagesFetched = 0;
  await runCycle();
  assert.equal(pagesFetched, 1, "once backlog is drained, all-cached page 1 stops pagination");
});

test("extractRecentRuns selects status and recordedAt by latest attempt and timestamp regardless of replay order", () => {
  const reports = buildCycleReports({
    snapshots: [],
    observedAt: "2026-12-20T05:00:00Z",
    history: [],
    records: [
      {
        kind: "lane-outcome",
        repository: "acme/repo",
        runId: "88001",
        runAttempt: 2,
        lane: "work",
        stage: "work",
        outcome: "success",
        recordedAt: "2026-12-20T04:10:00Z",
        durationMs: 45_000,
        costUsd: 0.4,
      },
      {
        kind: "lane-outcome",
        repository: "acme/repo",
        runId: "88001",
        runAttempt: 1,
        lane: "work",
        stage: "work",
        outcome: "failure",
        recordedAt: "2026-12-20T04:05:00Z",
        durationMs: 60_000,
        costUsd: 0.2,
      },
      {
        kind: "lane-outcome",
        repository: "acme/repo",
        runId: "88002",
        runAttempt: 1,
        lane: "code-review",
        stage: "pr-pipeline",
        outcome: "success",
        recordedAt: "2026-12-20T04:20:00Z",
      },
      {
        kind: "lane-outcome",
        repository: "acme/repo",
        runId: "88002",
        runAttempt: 1,
        lane: "code-review",
        stage: "pr-pipeline",
        outcome: "failure",
        recordedAt: "2026-12-20T04:15:00Z",
      },
    ],
  });

  const run1 = reports.recentRuns.find((r) => r.runId === "88001");
  assert.ok(run1);
  assert.equal(run1.status, "success");
  assert.equal(run1.recordedAt, "2026-12-20T04:10:00Z");
  assert.equal(run1.durationMs, 60_000);
  assert.equal(run1.costUsd, 0.6);

  const run2 = reports.recentRuns.find((r) => r.runId === "88002");
  assert.ok(run2);
  assert.equal(run2.status, "success");
  assert.equal(run2.recordedAt, "2026-12-20T04:20:00Z");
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

test("extractPerfBudgetOffenders guarantees fair round-robin representation across >10 repositories", () => {
  const events: Record<string, unknown>[] = [];
  for (let repoIdx = 1; repoIdx <= 15; repoIdx += 1) {
    for (let j = 1; j <= 12; j += 1) {
      events.push({
        kind: "perf-check",
        repository: `acme/repo-${String(repoIdx).padStart(2, "0")}`,
        runId: repoIdx * 1000 + j,
        jobId: repoIdx * 1000 + j,
        jobName: `job-${j}`,
        durationMs: (20 - repoIdx) * 60_000 + j * 1_000,
        recordKind: "job",
      });
    }
  }
  const report = analyzeBottlenecks({ events, observedAt: "2026-12-20T05:00:00Z" });
  const finding = report.bottlenecks.find((b) => b.id === "kpi-perf-budget");
  assert.ok(finding?.topOffenders);
  assert.equal(finding.topOffenders.length, 100);

  const countsByRepo = new Map<string, number>();
  for (const offender of finding.topOffenders) {
    countsByRepo.set(offender.repository, (countsByRepo.get(offender.repository) ?? 0) + 1);
  }
  assert.equal(countsByRepo.size, 15, "all 15 repos must be represented in the 100-entry cap");
  for (const count of countsByRepo.values()) {
    assert.ok(count >= 6 && count <= 7, `expected balanced round-robin count (6..7), saw ${count}`);
  }
});

function createFakePrHelperClient(handlers: {
  getJson: GitHubEtagClient["getJson"];
  postGraphql: GitHubEtagClient["postGraphql"];
}): GitHubEtagClient {
  return {
    hasToken: true,
    getJson: handlers.getJson,
    postGraphql: handlers.postGraphql,
    getBudgetState: () => ({
      requestsSent: 0,
      notModifiedHits: 0,
      remaining: 5000,
      limit: 5000,
      resetAtIso: null,
      peakUtilizationRatio: 0,
    }),
  };
}

test("pr-fetch-helpers covers multi-page REST/GraphQL, 304 cache hits, 6-cycle refresh, mismatch and error cache invalidation, and check-run page caps", async () => {
  let gqlCalls = 0;
  let gqlMode: "normal" | "mismatch" | "error" = "normal";
  const client = createFakePrHelperClient({
    getJson: async <T>(routePath: string) => {
      if (routePath.includes("/pulls?")) {
        const isP2 = routePath.includes("&page=2");
        const list = isP2
          ? [{ number: 51, head: { sha: "sha-51" } }]
          : Array.from({ length: 50 }, (_, i) => ({
              number: i + 1,
              head: { sha: `sha-${i + 1}` },
            }));
        return { data: list as T, hasNextPage: !isP2, fromCache: false, status: 200 };
      }
      if (routePath.includes("/check-runs?")) {
        const page = Number(
          new URL(`https://api.github.com${routePath}`).searchParams.get("page") ?? "1",
        );
        return {
          data: {
            total_count: 350,
            check_runs: Array.from({ length: 100 }, (_, i) => ({
              id: page * 1000 + i,
              name: `chk-${page}-${i}`,
            })),
          } as T,
          hasNextPage: true,
          fromCache: false,
          status: 200,
        };
      }
      return { data: [] as T, hasNextPage: false, fromCache: false, status: 200 };
    },
    postGraphql: async <T>(_query: string, vars: Record<string, unknown>) => {
      gqlCalls += 1;
      if (gqlMode === "error") throw new Error("transient graphql failure");
      if (gqlMode === "mismatch") {
        return {
          repository: {
            pullRequests: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [{ number: 999, headRefOid: "sha-999" }],
            },
          },
        } as T;
      }
      const isP2 = vars.endCursor === "cursor-p2";
      const nums = isP2 ? [51] : Array.from({ length: 50 }, (_, i) => i + 1);
      return {
        repository: {
          pullRequests: {
            pageInfo: isP2
              ? { hasNextPage: false, endCursor: null }
              : { hasNextPage: true, endCursor: "cursor-p2" },
            nodes: nums.map((n) => ({ number: n, headRefOid: `sha-${n}` })),
          },
        },
      } as T;
    },
  });

  const restGaps: CoverageGap[] = [];
  const rest = await fetchPaginatedOpenPulls(client, "acme", "repo", restGaps);
  assert.equal(rest.pulls.length, 51);
  assert.equal(restGaps.length, 0);

  const initial = await fetchGatedOpenPrsGraphql({
    client,
    owner: "acme",
    repo: "repo",
    rawPulls: rest.pulls,
    allPullsFromCache: false,
    gaps: [],
  });
  assert.equal(initial.size, 51);
  assert.equal(gqlCalls, 2);

  for (let i = 0; i < 6; i += 1) {
    const cached = await fetchGatedOpenPrsGraphql({
      client,
      owner: "acme",
      repo: "repo",
      rawPulls: rest.pulls,
      allPullsFromCache: true,
      gaps: [],
    });
    assert.equal(cached.size, 51);
  }
  assert.equal(gqlCalls, 2, "6 cached 304 cycles must skip GraphQL");

  await fetchGatedOpenPrsGraphql({
    client,
    owner: "acme",
    repo: "repo",
    rawPulls: rest.pulls,
    allPullsFromCache: true,
    gaps: [],
  });
  assert.equal(gqlCalls, 4, "7th cycle must force a GraphQL refresh");

  gqlMode = "mismatch";
  const mismatchGaps: CoverageGap[] = [];
  await fetchGatedOpenPrsGraphql({
    client,
    owner: "acme",
    repo: "repo",
    rawPulls: rest.pulls,
    allPullsFromCache: false,
    gaps: mismatchGaps,
  });
  assert.ok(mismatchGaps.some((g) => g.reason.includes("PR lists changed")));

  gqlMode = "normal";
  await fetchGatedOpenPrsGraphql({
    client,
    owner: "acme",
    repo: "repo",
    rawPulls: rest.pulls,
    allPullsFromCache: true,
    gaps: [],
  });
  assert.equal(gqlCalls, 7, "mismatch must invalidate cache so next 304 refreshes GraphQL");

  gqlMode = "error";
  await fetchGatedOpenPrsGraphql({
    client,
    owner: "acme",
    repo: "repo",
    rawPulls: rest.pulls,
    allPullsFromCache: false,
    gaps: [],
  });

  gqlMode = "normal";
  await fetchGatedOpenPrsGraphql({
    client,
    owner: "acme",
    repo: "repo",
    rawPulls: rest.pulls,
    allPullsFromCache: true,
    gaps: [],
  });
  assert.equal(gqlCalls, 10, "GraphQL error must invalidate cache so next 304 refreshes GraphQL");

  const incompleteReasons: string[] = [];
  const checkRuns = await fetchPaginatedCheckRuns(client, "acme", "repo", "sha-1", (r) =>
    incompleteReasons.push(r),
  );
  assert.equal(checkRuns.length, 300);
  assert.equal(incompleteReasons.length, 1);
  assert.match(incompleteReasons[0] ?? "", /300 check runs/u);
});

test("filterRows strips HTML tags and attributes from row.links while preserving href target search", () => {
  const rows = [
    {
      id: "org/b:check:1",
      cells: ["unit-tests", "6.0m", "org/b", "1.0m"],
      fields: { Job: "unit-tests" },
      links: '<a href="https://example.org/items/50570376267" rel="noreferrer">View run</a>',
    },
  ];
  assert.equal(filterRows(rows, makeBaseQuery("50570376267")).length, 1);
  for (const noise of ["href", "rel", "noreferrer", "<a", "run"]) {
    assert.equal(
      filterRows(rows, makeBaseQuery(noise)).length,
      0,
      `searching "${noise}" must not match HTML markup or boilerplate link text`,
    );
  }
});

test("collectRunsFromSnapshot merges recentRuns, trace spans, and offenders while preserving real stage/status", () => {
  const runs = collectRunsFromSnapshot({
    status: {
      schemaVersion: 1,
      observedAt: "2026-12-20T05:00:00Z",
      summary: {
        repoCount: 1,
        totalPrs: 0,
        readyPrs: 0,
        waitingPrs: 0,
        blockedPrs: 0,
        ciRegressions: 0,
        ownerGatePendingPrs: 0,
      },
      repositories: [],
    },
    recentRuns: [
      {
        runId: "90010",
        repository: "acme/repo",
        stage: "security-review",
        status: "failure",
        model: "claude-sonnet-4-6",
        recordedAt: "2026-12-20T04:50:00Z",
        durationMs: 120_000,
        costUsd: 0.35,
        entityKind: "pr",
        entityId: "42",
      },
      {
        runId: "90011",
        repository: "acme/repo",
        stage: "work",
        status: "success",
        recordedAt: "2026-12-20T04:51:00Z",
        durationMs: 90_000,
        entityKind: "issue",
        entityId: "77",
      },
    ],
    traces: {
      schemaVersion: 1,
      observedAt: "2026-12-20T05:00:00Z",
      traces: [
        {
          traceId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          entityKind: "pr",
          entityId: "42",
          spanCount: 1,
          spans: [
            {
              spanId: "1111111111111111",
              parentSpanId: null,
              name: "automation.security-review",
              stage: "pr-pipeline",
              lane: "security-review",
              status: "fail",
              durationMs: 150_000,
              recordedAt: "2026-12-20T04:52:00Z",
              repository: "acme/repo",
              runId: "90010",
            },
          ],
        },
      ],
    },
    bottlenecks: {
      schemaVersion: 1,
      observedAt: "2026-12-20T05:00:00Z",
      kpiRollup: analyzeBottlenecks({ observedAt: "2026-12-20T05:00:00Z" }).kpiRollup,
      bottlenecks: [
        {
          id: "kpi-perf-budget",
          category: "perf-budget",
          severity: "high",
          summary: "Slow",
          metricValue: 420_000,
          repository: "acme/repo",
          topOffenders: [
            {
              job: "unit-tests-matrix",
              repository: "acme/repo",
              durationMs: 420_000,
              url: "https://github.com/acme/repo/actions/runs/90010",
            },
            {
              job: "lint-only-offender",
              repository: "acme/repo",
              durationMs: 360_000,
              url: "https://github.com/acme/repo/actions/runs/90099",
            },
          ],
        },
      ],
    },
  });

  const merged = runs.get("90010");
  assert.ok(merged);
  assert.equal(merged.stage, "security-review");
  assert.equal(merged.status, "failure");
  assert.equal(merged.durationMs, 420_000);
  assert.equal(merged.costUsd, 0.35);
  assert.equal(merged.runUrl, "https://github.com/acme/repo/actions/runs/90010");
  assert.equal(merged.deepLinks?.length, 1);
  assert.equal(merged.changeRef?.id, "42");
  assert.equal(merged.workItemRef, null);

  const issueRun = runs.get("90011");
  assert.ok(issueRun);
  assert.equal(issueRun.workItemRef?.id, "77");
  assert.equal(issueRun.costUsd, null);

  const offenderOnly = runs.get("90099");
  assert.ok(offenderOnly);
  assert.equal(offenderOnly.stage, null);
  assert.equal(offenderOnly.status, null);
  assert.equal(offenderOnly.durationMs, 360_000);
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

test("collection view summarizes repeated coverage gaps in table cells while keeping full details in the drawer", () => {
  const observedAt = "2026-12-20T11:14:04Z";
  const gaps = Array.from({ length: 51 }, (_, index) => ({
    source: "Threads",
    pr: 22600 + index,
    reason: "Review threads unavailable (REST fallback)",
  }));
  const vm = buildDashboardViewModel(
    {
      status: {
        schemaVersion: 1,
        observedAt,
        summary: {
          repoCount: 1,
          totalPrs: 51,
          readyPrs: 0,
          waitingPrs: 30,
          blockedPrs: 21,
          ciRegressions: 0,
          ownerGatePendingPrs: 0,
        },
        repositories: [
          {
            repository: "melodic-software/claude-code-plugins",
            observedAt,
            prCount: 51,
            readyCount: 0,
            waitingCount: 30,
            blockedCount: 21,
            frontierPr: null,
            ciRegressions: [],
            ownerGatePendingPrs: [],
            openReadyIssues: 12,
            activeWipSlots: 0,
            maxConcurrent: 25,
            verdicts: [],
            gaps,
          },
        ],
      },
    },
    { generatedAt: observedAt },
  );
  const html = renderMonitor(vm, new URLSearchParams("view=collection"));
  assert.match(html, /Threads \(51 PRs\) · Review threads unavailable \(REST fallback\)/u);
  assert.ok(
    !html.includes(
      "Threads #22600 · Review threads unavailable (REST fallback) · Threads #22601 · Review threads unavailable (REST fallback) · Threads #22602",
    ),
  );
});

import assert from "node:assert/strict";
import { test } from "node:test";

import { analyzeBottlenecks } from "../src/slices/bottlenecks/index.ts";
import { MAX_PERF_BUDGET_OFFENDERS } from "../src/slices/bottlenecks/perf-offenders.ts";
import { collectRepoArtifactsBatch } from "../src/slices/daemon/artifact-pagination.ts";
import {
  computeJobLevelRunTiming,
  extractQueueWaitMs,
} from "../src/slices/daemon/artifact-timing.ts";
import { createGitHubEtagClient, fetchRepoSnapshot } from "../src/slices/daemon/index.ts";
import { AUTOMATION_WORKFLOW_MAP } from "../src/slices/daemon/workflow-taxonomy.ts";
import { buildDashboardViewModel, renderMonitor } from "../src/slices/dashboard/index.ts";
import { filterRows } from "../src/slices/dashboard/records.ts";
import { CONSOLE_CLIENT_SCRIPT } from "../src/slices/web-ui/console-client.ts";
import { startDashboardServer } from "../src/slices/web-ui/dashboard-server.ts";
import { createSnapshotRenderCache } from "../src/slices/web-ui/render-cache.ts";

test("D6: extractQueueWaitMs returns null for run_attempt >= 2 and computeJobLevelRunTiming computes initial queue, inter-job hop wait, and true job exec", () => {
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
      started_at: "2026-12-20T02:27:06Z", // 20s initial queue wait
      completed_at: "2026-12-20T02:27:46Z", // 40s exec
    },
    {
      id: 2,
      name: "unit-tests",
      status: "completed",
      conclusion: "success",
      created_at: "2026-12-20T02:27:46Z",
      started_at: "2026-12-20T02:50:46Z", // 23m (1380s) inter-job hop wait
      completed_at: "2026-12-20T02:52:46Z", // 120s exec
    },
  ]);
  assert.ok(jobTiming);
  assert.equal(jobTiming.initialQueueWaitMs, 20_000);
  assert.equal(jobTiming.interJobHopWaitMs, 1_380_000);
  assert.equal(jobTiming.totalQueueWaitMs, 1_400_000);
  assert.equal(jobTiming.trueJobExecMs, 160_000);
  assert.equal(jobTiming.jobs.length, 2);
});

test("D3: MAX_PERF_BUDGET_OFFENDERS is 100 with per-repo top-10 retention and records.filterRows searches row.links", () => {
  assert.equal(MAX_PERF_BUDGET_OFFENDERS, 100);

  const events = [
    // 105 slow checks in repo A
    ...Array.from({ length: 105 }, (_, i) => ({
      kind: "perf-check",
      repository: "acme/repo-a",
      runId: 10_000 + i,
      jobId: 20_000 + i,
      jobName: `job-a-${i}`,
      durationMs: 600_000 + i * 1_000,
      recordKind: "job",
    })),
    // 12 slower-than-budget (but faster than repo A) checks in repo B
    ...Array.from({ length: 12 }, (_, i) => ({
      kind: "perf-check",
      repository: "acme/repo-b",
      runId: 30_000 + i,
      jobId: 40_000 + i,
      jobName: `job-b-${i}`,
      durationMs: 310_000 + i * 1_000,
      recordKind: "job",
    })),
  ];
  const report = analyzeBottlenecks({ events, observedAt: "2026-12-20T04:00:00Z" });
  const finding = report.bottlenecks.find((b) => b.id === "kpi-perf-budget");
  assert.ok(finding?.topOffenders);
  assert.equal(finding.topOffenders.length, 100);
  const repoBOffenders = finding.topOffenders.filter((o) => o.repository === "acme/repo-b");
  assert.equal(repoBOffenders.length, 10, "expected per-repo top-10 guaranteed for acme/repo-b");

  const matched = filterRows(
    [
      {
        id: "acme/repo:check:1",
        cells: ["PR Require Checks", "6.0m", "repo", "1.0m"],
        fields: { Run: "PR Require Checks" },
        links: '<a href="https://github.com/acme/repo/actions/runs/50570376267">View run</a>',
      },
    ],
    {
      view: "slow",
      repo: "",
      q: "50570376267",
      filter: "",
      group: "",
      open: "",
      page: "1",
      size: "6",
      theme: "auto",
      type: "sans",
      accent: "green",
      spacing: "normal",
      signals: "semantic",
      pause: "",
    },
  );
  assert.equal(matched.length, 1);
});

test("D4 & D5: overview shows all 7 active repos (no slice(0,5)), taxonomy maps live workflows, Claimed/available & maxConcurrent are real, Inspect collection shows History", () => {
  assert.equal(AUTOMATION_WORKFLOW_MAP["on-work-implement"]?.stage, "work");
  assert.equal(AUTOMATION_WORKFLOW_MAP["on-pull-request-review"]?.stage, "pr-pipeline");
  assert.equal(AUTOMATION_WORKFLOW_MAP["pr-require-checks"]?.stage, "pr-pipeline");

  const observedAt = "2026-12-20T04:00:00Z";
  const repos = Array.from({ length: 7 }, (_, idx) => ({
    repository: `acme/repo-${idx + 1}`,
    observedAt,
    prCount: 1,
    readyCount: 1,
    waitingCount: 0,
    blockedCount: 0,
    frontierPr: idx + 1,
    ciRegressions: [],
    ownerGatePendingPrs: [],
    openReadyIssues: 1,
    activeWipSlots: 2,
    maxConcurrent: 8,
    verdicts: [],
    ...(idx === 0 ? { gaps: [{ source: "Pull requests", reason: "Partial" }] } : {}),
  }));
  const vm = buildDashboardViewModel(
    {
      status: {
        schemaVersion: 1,
        observedAt,
        summary: {
          repoCount: 7,
          totalPrs: 7,
          readyPrs: 7,
          waitingPrs: 0,
          blockedPrs: 0,
          ciRegressions: 0,
          ownerGatePendingPrs: 0,
        },
        repositories: repos,
      },
      collector: {
        discoveryMode: "org",
        completedAt: observedAt,
        errors: [],
        historyLimits: [{ repository: "acme/repo-1", message: "Closed PRs · 30 latest updates" }],
      },
    },
    { generatedAt: observedAt },
  );

  const overviewHtml = renderMonitor(vm, new URLSearchParams("view=overview"));
  for (let i = 1; i <= 7; i += 1) {
    assert.match(overviewHtml, new RegExp(`repo-${i}`, "u"), `expected repo-${i} in overview`);
  }
  assert.doesNotMatch(
    overviewHtml,
    /filter=Incomplete/u,
    "Inspect collection must not hide History rows",
  );

  const repoDetailHtml = renderMonitor(
    vm,
    new URLSearchParams("view=repositories&open=acme/repo-1"),
  );
  assert.doesNotMatch(repoDetailHtml, /Unknown · open PRs include drafts/u);
  assert.match(repoDetailHtml, /2 active \/ 6 available/u);

  const metricsHtml = renderMonitor(
    vm,
    new URLSearchParams("view=metrics&repo=acme/repo-1&size=24"),
  );
  assert.match(metricsHtml, /2 active \/ 6 available/u);
});

test("D5: render-cache invalidates getter-backed history, /api/runs serves real snapshot runs without synthetic cycle-* rows, and client debounces loadRuns", async () => {
  const cache = createSnapshotRenderCache();
  let hist: (typeof baseSnap.bottlenecks.kpiRollup)[] = [];
  const baseSnap = {
    status: {
      schemaVersion: 1 as const,
      observedAt: "2026-12-20T04:00:00Z",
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
    bottlenecks: analyzeBottlenecks({ observedAt: "2026-12-20T04:00:00Z" }),
    traces: {
      schemaVersion: 1 as const,
      observedAt: "2026-12-20T04:00:00Z",
      traces: [
        {
          traceId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          entityKind: "pr",
          entityId: "22639",
          spanCount: 1,
          spans: [
            {
              spanId: "1111111111111111",
              parentSpanId: null,
              name: "automation.security-review",
              stage: "pr-pipeline",
              lane: "security-review",
              status: "pass",
              durationMs: 16_000,
              recordedAt: "2026-12-20T03:50:00Z",
              repository: "acme/repo",
              runId: "50570376267",
            },
          ],
        },
      ],
    },
    get history() {
      return hist;
    },
  };
  const c1 = cache(baseSnap);
  c1.html = "cached-v1";
  hist = [
    {
      ...baseSnap.bottlenecks.kpiRollup,
      generatedAt: "2026-12-20T04:01:00Z",
    },
  ];
  const c2 = cache(baseSnap);
  assert.notEqual(
    c2.html,
    "cached-v1",
    "getter-backed history change must invalidate render cache",
  );

  const srv = await startDashboardServer({
    port: 0,
    getSnapshot: () => baseSnap,
  });
  try {
    srv.publishEvent({
      schemaVersion: 1,
      eventId: "synthetic-cycle-1",
      eventType: "human.action_required",
      timestamp: "2026-12-20T03:55:00Z",
      repository: "acme/repo",
      stage: "pr-pipeline",
      status: "waiting-human",
      runRef: { id: "cycle-90-acme-repo-pr-22639", runner: "github-actions", attempt: 1 },
    });
    const res = await fetch(`${srv.url}/api/runs`);
    const body = (await res.json()) as {
      readonly runs: readonly {
        readonly runId: string;
        readonly runUrl?: string | null;
        readonly durationMs?: number | null;
      }[];
    };
    assert.equal(
      body.runs.some((r) => r.runId.startsWith("cycle-")),
      false,
      "synthetic cycle-* PR verdict SSE events must not pollute /api/runs",
    );
    const realRun = body.runs.find((r) => r.runId === "50570376267");
    assert.ok(realRun, "expected real GitHub Actions run from DashboardSnapshot in /api/runs");
    assert.equal(realRun.runUrl, "https://github.com/acme/repo/actions/runs/50570376267");
    assert.equal(realRun.durationMs, 16_000);
  } finally {
    await srv.close();
  }

  assert.match(CONSOLE_CLIENT_SCRIPT, /scheduleLoadRuns|setTimeout/u);
});

test("D8: negative-caches workflow 404s for 1h, ETag LRU exceeds 512 entries, and artifact-pagination excludes cached items from cold cap and stops on all-cached page", async () => {
  let now = Date.parse("2026-12-20T00:00:00Z");
  let workflow404Fetches = 0;
  const client = createGitHubEtagClient({
    token: "ghs_d8_test",
    nowMs: () => now,
    fetchImpl: async (url) => {
      const target = String(url);
      if (target.includes("/actions/workflows/explore.yml/runs")) {
        workflow404Fetches += 1;
        return new Response("{}", { status: 404 });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { etag: `"etag-${target}"` },
      });
    },
  });

  await assert.rejects(
    client.getJson("/repos/acme/app/actions/workflows/explore.yml/runs?per_page=10"),
    /HTTP 404/u,
  );
  await assert.rejects(
    client.getJson("/repos/acme/app/actions/workflows/explore.yml/runs?per_page=10"),
    /HTTP 404/u,
  );
  assert.equal(workflow404Fetches, 1, "second 404 within 1h must be served from negative cache");

  now += 3_600_001;
  await assert.rejects(
    client.getJson("/repos/acme/app/actions/workflows/explore.yml/runs?per_page=10"),
    /HTTP 404/u,
  );
  assert.equal(workflow404Fetches, 2, "404 negative cache must expire after 1h");

  // Default ETag cache > 512 entries
  for (let i = 0; i < 600; i += 1) {
    await client.getJson(`/repos/acme/app/commits/sha-${i}/check-runs?per_page=100`);
  }
  assert.equal(client.getEtagCacheSize?.(), 600, "default ETag cache must hold >512 entries");

  // Artifact pagination: cached items do not count against cold cap, and stops on first all-cached page
  let pagesFetched = 0;
  const artClient = createGitHubEtagClient({
    token: "ghs_art_test",
    fetchImpl: async (url) => {
      const target = String(url);
      if (target.includes("&page=1")) {
        pagesFetched += 1;
        return new Response(
          JSON.stringify({
            total_count: 300,
            artifacts: [
              // 1 new uncached + 99 cached on page 1
              {
                id: 1001,
                name: "automation-otel-1001",
                expired: false,
                created_at: "2026-12-20T03:00:00Z",
              },
              ...Array.from({ length: 99 }, (_, i) => ({
                id: 900 - i,
                name: `automation-otel-${900 - i}`,
                expired: false,
                created_at: "2026-12-20T02:00:00Z",
              })),
            ],
          }),
          { status: 200 },
        );
      }
      if (target.includes("&page=2")) {
        pagesFetched += 1;
        return new Response(
          JSON.stringify({
            total_count: 300,
            artifacts: Array.from({ length: 100 }, (_, i) => ({
              id: 800 - i,
              name: `automation-otel-${800 - i}`,
              expired: false,
              created_at: "2026-12-20T01:00:00Z",
            })),
          }),
          { status: 200 },
        );
      }
      if (target.includes("&page=3")) {
        pagesFetched += 1;
        return new Response(JSON.stringify({ total_count: 300, artifacts: [] }), { status: 200 });
      }
      return new Response(new Uint8Array(), { status: 404 });
    },
  });

  const cachedMap = new Map<
    number,
    {
      readonly id: number;
      readonly repository: string;
      readonly cachedAtMs: number;
      readonly records: readonly Record<string, unknown>[];
      readonly spanRunIds: readonly string[];
      readonly laneOutcomeRunIds: readonly string[];
    }
  >();
  for (let id = 701; id <= 900; id += 1) {
    cachedMap.set(id, {
      id,
      repository: "acme/app",
      cachedAtMs: now,
      records: [],
      spanRunIds: [],
      laneOutcomeRunIds: [],
    });
  }
  const limits: string[] = [];
  await collectRepoArtifactsBatch({
    client: artClient,
    owner: "acme",
    repo: "app",
    repoKey: "acme/app",
    cutoffMs: null,
    maxColdArtifactsPerRepo: 5,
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
    onLimit: (_repo, msg) => limits.push(msg),
  });
  assert.equal(limits.length, 0, "cached artifacts must not trigger cold download limit");
  assert.equal(
    pagesFetched,
    2,
    "pagination must stop on page 2 once an entire page is already cached",
  );
});

test("D8 & D4: fetchRepoSnapshot gates GraphQL on 304, uses conwipHighWater, paginates >50 PRs, and parallelizes per-PR check fetches", async () => {
  let graphqlPrCalls = 0;
  let graphqlIssueCalls = 0;
  let activeChecks = 0;
  let peakActiveChecks = 0;
  let cycle = 1;

  const makePr = (n: number) => ({
    number: n,
    draft: false,
    head: { sha: `sha-${n}`.padEnd(40, "0") },
    base: { ref: "main" },
    created_at: "2026-12-20T01:00:00Z",
    updated_at: "2026-12-20T02:00:00Z",
  });

  const client = createGitHubEtagClient({
    token: "ghs_d8_snapshot",
    fetchImpl: async (url, init) => {
      const target = String(url);
      const headers = new Headers(init?.headers);
      if (target.includes("/pulls?state=open")) {
        if (cycle === 2 && headers.get("if-none-match")) {
          return new Response(null, {
            status: 304,
            headers: { etag: headers.get("if-none-match") ?? "" },
          });
        }
        if (target.includes("&page=2")) {
          return new Response(JSON.stringify([makePr(51), makePr(52)]), {
            status: 200,
            headers: { etag: '"pulls-p2"' },
          });
        }
        return new Response(JSON.stringify(Array.from({ length: 50 }, (_, i) => makePr(i + 1))), {
          status: 200,
          headers: {
            etag: '"pulls-p1"',
            link: '<https://api.github.com/repos/acme/big/pulls?state=open&page=2>; rel="next"',
          },
        });
      }
      if (target.includes("/issues?state=open") && target.includes("per_page=1")) {
        if (cycle === 2 && headers.get("if-none-match") === '"issues-p1"') {
          return new Response(null, { status: 304, headers: { etag: '"issues-p1"' } });
        }
        return new Response(JSON.stringify([{ number: 1 }]), {
          status: 200,
          headers: { etag: '"issues-p1"' },
        });
      }
      if (target.includes("/check-runs?")) {
        activeChecks += 1;
        if (activeChecks > peakActiveChecks) peakActiveChecks = activeChecks;
        await new Promise((r) => setTimeout(r, 5));
        activeChecks -= 1;
        return new Response(
          JSON.stringify({
            total_count: 1,
            check_runs: [{ name: "CI", status: "completed", conclusion: "success" }],
          }),
          {
            status: 200,
            headers: { etag: `"cr-${target}"` },
          },
        );
      }
      if (target.endsWith("/graphql")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          query?: string;
          variables?: { endCursor?: string | null };
        };
        if (body.query?.includes("MonitorOpenPrs")) {
          graphqlPrCalls += 1;
          const isP2 = body.variables?.endCursor === "pr-cursor-2";
          const list = isP2 ? [51, 52] : Array.from({ length: 50 }, (_, i) => i + 1);
          return new Response(
            JSON.stringify({
              data: {
                repository: {
                  pullRequests: {
                    pageInfo: isP2
                      ? { hasNextPage: false, endCursor: null }
                      : { hasNextPage: true, endCursor: "pr-cursor-2" },
                    nodes: list.map((n) => ({
                      number: n,
                      headRefOid: `sha-${n}`.padEnd(40, "0"),
                      mergeable: "MERGEABLE",
                      reviewDecision: "APPROVED",
                      commits: {
                        nodes: [
                          {
                            commit: {
                              oid: `sha-${n}`.padEnd(40, "0"),
                              statusCheckRollup: {
                                state: "SUCCESS",
                                contexts: { pageInfo: { hasNextPage: false }, nodes: [] },
                              },
                            },
                          },
                        ],
                      },
                      reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [] },
                    })),
                  },
                },
              },
            }),
            { status: 200 },
          );
        }
        graphqlIssueCalls += 1;
        return new Response(
          JSON.stringify({
            data: {
              repository: {
                issues: {
                  pageInfo: { hasNextPage: false, endCursor: null },
                  nodes: [],
                },
              },
            },
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify([]), { status: 200 });
    },
  });

  const convention = {
    repository: "acme/big",
    hasAutomationConfig: true,
    configValid: true,
    configError: null,
    enabledStages: ["work"],
    disabledStages: [],
    conwipEnabled: true,
    conwipLowWater: 2,
    conwipHighWater: 12,
    defaultAdapter: "claude-code",
    configuredReviewers: [],
    executionMode: "live",
    runnerDefault: "ubuntu-24.04",
  };

  const snap1 = await fetchRepoSnapshot(
    client,
    { owner: "acme", repo: "big" },
    "2026-12-20T04:00:00Z",
    convention,
  );
  assert.equal(snap1.prs.length, 52, "must paginate open PRs past 50");
  assert.equal(snap1.maxConcurrent, 12, "must read maxConcurrent from convention.conwipHighWater");
  assert.equal(snap1.defaultLimit, undefined);
  assert.ok(
    peakActiveChecks > 1,
    `expected parallel check-runs fetches, saw peak=${peakActiveChecks}`,
  );
  const prGqlAfterC1 = graphqlPrCalls;
  const issueGqlAfterC1 = graphqlIssueCalls;

  cycle = 2;
  const snap2 = await fetchRepoSnapshot(
    client,
    { owner: "acme", repo: "big" },
    "2026-12-20T04:05:00Z",
    convention,
  );
  assert.equal(snap2.prs.length, 52);
  assert.equal(graphqlPrCalls, prGqlAfterC1, "MonitorOpenPrs GraphQL must be skipped on REST 304");
  assert.equal(
    graphqlIssueCalls,
    issueGqlAfterC1,
    "MonitorOpenReadyIssues GraphQL must be skipped on REST 304",
  );
});

test("D6: createJobTimingFetcher selectively fetches and permanently caches /jobs for completed slow runs and surfaces hop waits in UI", async () => {
  const { createJobTimingFetcher } = await import("../src/slices/daemon/job-timing-fetcher.ts");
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
    // Slow completed run (>5m wall clock) -> fetched & permanently cached
    {
      id: 5001,
      run_attempt: 1,
      status: "completed",
      conclusion: "success",
      created_at: "2026-12-20T02:00:00Z",
      run_started_at: "2026-12-20T02:00:10Z",
      updated_at: "2026-12-20T02:12:40Z",
    },
    // Fast completed run (30s) -> skipped (0 /jobs calls)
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

  // Cycle 2: permanently cached -> 0 additional /jobs calls
  const m2 = await fetcher.collectForRuns({
    owner: "acme",
    repo: "repo",
    repoKey: "acme/repo",
    runs,
    observedAtMs: observedAtMs + 60_000,
  });
  assert.equal(jobApiCalls, 1, "completed run job timing must be permanently cached");
  assert.equal(m2.get("5001:1")?.interJobHopWaitMs, 600_000);

  // Surface runnerQueueWait & hop waits in dashboard KPI cards and Slow Checks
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

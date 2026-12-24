import assert from "node:assert/strict";
import { test } from "node:test";

import type { CachedArtifactEntry } from "./artifact-disk-cache.ts";
import { collectRepoArtifactsBatch } from "./artifact-pagination.ts";
import { buildCycleReports } from "./cycle-reports.ts";
import {
  computeMainRedBreakdown,
  createGitHubEtagClient,
  mapWorkflowRunsToEvents,
} from "./index.ts";
import { buildTestZip } from "./test-zip.ts";

test("negative-caches workflow 404s for 1h, ETag LRU exceeds 512 entries, and artifact-pagination excludes cached items from cold cap and stops on all-cached page", async () => {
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

  for (let i = 0; i < 600; i += 1) {
    await client.getJson(`/repos/acme/app/commits/sha-${i}/check-runs?per_page=100`);
  }
  assert.equal(client.getEtagCacheSize?.(), 600, "default ETag cache must hold >512 entries");

  let pagesFetched = 0;
  let newestArtifactId = 1001;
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
              {
                id: newestArtifactId,
                name: `automation-otel-${newestArtifactId}`,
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

  const cachedMap = new Map<number, CachedArtifactEntry>();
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
  const runBatch = () =>
    collectRepoArtifactsBatch({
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
  await runBatch();
  assert.equal(limits.length, 0, "cached artifacts must not trigger cold download limit");
  assert.equal(pagesFetched, 3, "initial scan must drain through end before enabling early stop");

  pagesFetched = 0;
  newestArtifactId = 1002;
  await runBatch();
  assert.equal(
    pagesFetched,
    2,
    "after draining backlog, pagination must stop on page 2 once an entire page is already cached",
  );
});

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

test("main-branch-red isolates incomplete coverage per repo so 1 truncated repo never wipes healthy repos", () => {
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
  assert.equal(breakdown.mainRedDurationMs, null);
  assert.equal(breakdown.knownRedDurationMs, 1_800_000);
  assert.deepEqual(breakdown.incompleteRepos, ["acme/truncated"]);
  assert.equal(breakdown.mainRedByRepo.length, 1);
  assert.equal(breakdown.mainRedByRepo[0]?.repository, "acme/healthy-red");
});

test("failed workflow run still emits synthetic CI failure span even when an earlier job uploaded a passing span", () => {
  const events = mapWorkflowRunsToEvents({
    runs: [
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
    repoKey: "acme/repo",
    artifactSpanRunIds: new Set(["90077:1"]),
    artifactLaneOutcomeRunIds: new Set(["90077:1"]),
    observedAt: "2026-12-20T03:05:00Z",
  });
  const otlpSpans = events.filter((e) => Array.isArray(e.resourceSpans));
  assert.equal(otlpSpans.length, 1, "expected synthetic failure span for failed workflow run");
});

test("artifact pagination breaks immediately without 10-page thrash when coldBudget is exhausted and remaining items are uncached", async () => {
  const now = Date.parse("2026-12-20T05:00:00Z");
  let pagesFetched = 0;
  const client = createGitHubEtagClient({
    token: "ghs_cold_budget_break",
    fetchImpl: async (url) => {
      const target = String(url);
      if (target.includes("/actions/artifacts?")) {
        pagesFetched += 1;
        const page = Number(new URL(target).searchParams.get("page") ?? "1");
        const artifacts = Array.from({ length: 100 }, (_, idx) => ({
          id: 5000 - (page - 1) * 100 - idx,
          name: `automation-otel-${5000 - (page - 1) * 100 - idx}`,
          expired: false,
          created_at: "2026-12-20T04:00:00Z",
        }));
        return Response.json({ total_count: 1000, artifacts });
      }
      return new Response("{}", { status: 404 });
    },
  });

  const limits: string[] = [];
  await collectRepoArtifactsBatch({
    client,
    owner: "acme",
    repo: "thrash",
    repoKey: "acme/thrash",
    cutoffMs: null,
    maxColdArtifactsPerRepo: 200,
    maxArtifactPages: 10,
    coldBudget: { remaining: 0 },
    artifactConcurrency: 4,
    getCachedArtifact: () => undefined,
    setCachedArtifact: () => {},
    allCachedEntries: () => [],
    diskCacheEnabled: false,
    cacheTtlMs: 86_400_000,
    nowMs: () => now,
    onLimit: (_repo, msg) => limits.push(msg),
  });

  assert.equal(pagesFetched, 1, "must stop after page 1 instead of thrashing all 10 pages");
  assert.ok(limits.some((m) => m.includes("per-cycle cold download budget reached")));
});

test("artifact pagination still emits page 2+ in-memory cached entries when hitCycleBudget stops early with diskCacheEnabled false", async () => {
  const now = Date.parse("2026-12-20T05:00:00Z");
  let pagesFetched = 0;
  const client = createGitHubEtagClient({
    token: "ghs_in_memory_page2",
    fetchImpl: async (url) => {
      const target = String(url);
      if (target.includes("/actions/artifacts?")) {
        pagesFetched += 1;
        return Response.json({
          total_count: 200,
          artifacts: Array.from({ length: 100 }, (_, idx) => ({
            id: 6000 - idx,
            name: `automation-otel-${6000 - idx}`,
            expired: false,
            created_at: "2026-12-20T04:00:00Z",
          })),
        });
      }
      return new Response("{}", { status: 404 });
    },
  });

  const page2Cached: CachedArtifactEntry = {
    id: 5850,
    repository: "acme/memonly",
    cachedAtMs: now,
    records: [
      {
        kind: "lane-outcome",
        repository: "acme/memonly",
        runId: "5850",
        lane: "code-review",
        outcome: "success",
        recordedAt: "2026-12-20T03:00:00Z",
      },
    ],
    spanRunIds: ["5850:1"],
    laneOutcomeRunIds: ["5850:1"],
  };

  const batch = await collectRepoArtifactsBatch({
    client,
    owner: "acme",
    repo: "memonly",
    repoKey: "acme/memonly",
    cutoffMs: null,
    maxColdArtifactsPerRepo: 200,
    maxArtifactPages: 10,
    coldBudget: { remaining: 0 },
    artifactConcurrency: 4,
    getCachedArtifact: (id) => (id === 5850 ? page2Cached : undefined),
    setCachedArtifact: () => {},
    allCachedEntries: () => [page2Cached],
    diskCacheEnabled: false,
    cacheTtlMs: 86_400_000,
    nowMs: () => now,
  });

  assert.equal(pagesFetched, 1);
  assert.equal(batch.records.length, 1);
  assert.equal(batch.records[0]?.runId, "5850");
  assert.ok(batch.spanRunIds.has("5850:1"));
});

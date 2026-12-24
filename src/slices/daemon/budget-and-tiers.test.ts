import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { deflateRawSync } from "node:zlib";

import { DEFAULT_MAX_COLD_ARTIFACTS_PER_CYCLE } from "./artifact-pagination.ts";
import { createGitHubEtagClient } from "./github-etag-client.ts";
import { normalizeEtagClientConfig } from "./github-etag-helpers.ts";
import { createMonitorDaemon } from "./monitor-daemon.ts";
import { fetchRepoSnapshot } from "./repo-snapshot-fetcher.ts";
import { createTelemetryCollector } from "./telemetry-collector.ts";

function buildSingleFileZip(filename: string, content: string): Uint8Array<ArrayBuffer> {
  const nameBuf = Buffer.from(filename, "utf8");
  const rawBuf = Buffer.from(content, "utf8");
  const compressed = deflateRawSync(rawBuf);
  const localHeader = Buffer.alloc(30);
  localHeader.writeUInt32LE(0x04034b50, 0);
  localHeader.writeUInt16LE(20, 4);
  localHeader.writeUInt16LE(8, 8);
  localHeader.writeUInt32LE(compressed.length, 18);
  localHeader.writeUInt32LE(rawBuf.length, 22);
  localHeader.writeUInt16LE(nameBuf.length, 26);

  const centralHeader = Buffer.alloc(46);
  centralHeader.writeUInt32LE(0x02014b50, 0);
  centralHeader.writeUInt16LE(20, 4);
  centralHeader.writeUInt16LE(20, 6);
  centralHeader.writeUInt16LE(8, 10);
  centralHeader.writeUInt32LE(compressed.length, 20);
  centralHeader.writeUInt32LE(rawBuf.length, 24);
  centralHeader.writeUInt16LE(nameBuf.length, 28);

  const cdOffset = localHeader.length + nameBuf.length + compressed.length;
  const cdSize = centralHeader.length + nameBuf.length;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(cdOffset, 16);

  return Uint8Array.from(
    Buffer.concat([localHeader, nameBuf, compressed, centralHeader, nameBuf, eocd]),
  );
}

function makeTelemetryZip(id: number, padBytes = 0): Uint8Array<ArrayBuffer> {
  const payload = JSON.stringify({
    kind: "lane-outcome",
    schemaVersion: 1,
    runId: String(id),
    lane: "implement",
    status: "success",
    timestamp: "2026-12-08T10:00:00Z",
    note: "x".repeat(padBytes),
  });
  return buildSingleFileZip("telemetry.jsonl", `${payload}\n`);
}

function createArtifactMockFetch(params: {
  readonly artifacts: () => readonly { id: number; name: string; created_at: string }[];
  readonly zipPadBytes?: number;
  readonly downloadedIds: number[];
  readonly requestedPaths: string[];
}): typeof fetch {
  return (async (input: string | URL) => {
    const url = new URL(typeof input === "string" ? input : input.toString());
    const route = `${url.pathname}${url.search}`;
    params.requestedPaths.push(route);
    if (url.pathname.endsWith("/actions/artifacts")) {
      return Response.json({
        total_count: params.artifacts().length,
        artifacts: params.artifacts(),
      });
    }
    const zipMatch = /\/actions\/artifacts\/(\d+)\/zip$/u.exec(url.pathname);
    if (zipMatch?.[1]) {
      const id = Number(zipMatch[1]);
      params.downloadedIds.push(id);
      return new Response(makeTelemetryZip(id, params.zipPadBytes ?? 0), {
        status: 200,
        headers: { "content-type": "application/zip" },
      });
    }
    if (url.pathname.endsWith("/actions/runs")) return Response.json({ workflow_runs: [] });
    if (url.pathname.endsWith("/pulls")) return Response.json([]);
    return Response.json({});
  }) as typeof fetch;
}

test("eviction floor prevents re-downloading evicted artifacts within a session and across restarts", async () => {
  const tmpDir = mkdtempSync(path.join(tmpdir(), "ac-evict-floor-"));
  const cacheFilePath = path.join(tmpDir, "artifact-cache.jsonl");
  const highwaterPath = path.join(tmpDir, "artifact-highwater.json");
  try {
    let artifactList = [106, 105, 104, 103, 102, 101].map((id) => ({
      id,
      name: `automation-telemetry-${id}`,
      created_at: "2026-12-08T10:00:00Z",
    }));
    const downloadedIds: number[] = [];
    const requestedPaths: string[] = [];
    const fetchImpl = createArtifactMockFetch({
      artifacts: () => artifactList,
      zipPadBytes: 600,
      downloadedIds,
      requestedPaths,
    });
    const now = Date.parse("2026-12-08T12:00:00Z");
    const client = createGitHubEtagClient({ token: "ghs_evict_test", fetchImpl, nowMs: () => now });
    const collector = createTelemetryCollector({
      client,
      cacheFilePath,
      maxArtifactCacheBytes: 2400,
      maxArtifactCacheEntriesPerRepo: 2,
      artifactConcurrency: 1,
      nowMs: () => now,
    });
    const target = { owner: "acme", repo: "app" } as const;

    await collector.collectCycle({
      targets: [target],
      snapshots: [],
      observedAt: "2026-12-08T12:00:00Z",
    });
    assert.equal(existsSync(highwaterPath), true, "artifact-highwater.json should be persisted");
    const savedHighwater = JSON.parse(readFileSync(highwaterPath, "utf8")) as {
      floors: Record<string, number>;
    };
    assert.ok((savedHighwater.floors["acme/app"] ?? 0) >= 101);

    const countAfterCycle1 = downloadedIds.length;
    await collector.collectCycle({
      targets: [target],
      snapshots: [],
      observedAt: "2026-12-08T12:01:00Z",
    });
    assert.equal(
      downloadedIds.length,
      countAfterCycle1,
      "evicted artifacts must not thrash into cold re-downloads",
    );

    artifactList = [
      { id: 107, name: "automation-telemetry-107", created_at: "2026-12-08T12:02:00Z" },
      ...artifactList,
    ];
    const restartedClient = createGitHubEtagClient({
      token: "ghs_evict_restart",
      fetchImpl,
      nowMs: () => now,
    });
    const restartedCollector = createTelemetryCollector({
      client: restartedClient,
      cacheFilePath,
      maxArtifactCacheBytes: 2400,
      maxArtifactCacheEntriesPerRepo: 2,
      artifactConcurrency: 1,
      nowMs: () => now,
    });
    const beforeRestartCount = downloadedIds.length;
    await restartedCollector.collectCycle({
      targets: [target],
      snapshots: [],
      observedAt: "2026-12-08T12:02:00Z",
    });
    assert.deepEqual(downloadedIds.slice(beforeRestartCount), [107]);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("default per-cycle cold artifact budget is 25, archived targets are skipped, and pruneRepos evicts cache entries", async () => {
  assert.equal(DEFAULT_MAX_COLD_ARTIFACTS_PER_CYCLE, 25);
  const artifacts = Array.from({ length: 40 }, (_, i) => ({
    id: 500 - i,
    name: `automation-telemetry-${500 - i}`,
    created_at: "2026-12-08T10:00:00Z",
  }));
  const downloadedIds: number[] = [];
  const requestedPaths: string[] = [];
  const client = createGitHubEtagClient({
    token: "ghs_budget_test",
    fetchImpl: createArtifactMockFetch({
      artifacts: () => artifacts,
      downloadedIds,
      requestedPaths,
    }),
  });
  const collector = createTelemetryCollector({ client });

  await collector.collectCycle({
    targets: [
      { owner: "acme", repo: "active" },
      { owner: "acme", repo: "legacy", archived: true },
    ],
    snapshots: [],
    observedAt: "2026-12-08T12:00:00Z",
  });

  assert.equal(downloadedIds.length, 25);
  assert.equal(
    requestedPaths.some((p) => p.includes("/acme/legacy/")),
    false,
    "archived target must not be queried",
  );
  assert.equal(collector.getArtifactCacheSize(), 25);
  const removed = collector.pruneRepos(new Set(["acme/other"]));
  assert.equal(removed, 25);
  assert.equal(collector.getArtifactCacheSize(), 0);
  assert.equal(collector.getArtifactCacheBytes(), 0);
});

function buildCheckRunGraphqlBody(sha: string, truncated: boolean) {
  return {
    data: {
      repository: {
        pullRequests: {
          pageInfo: { hasNextPage: false, endCursor: null },
          nodes: [
            {
              number: 42,
              headRefOid: sha,
              mergeable: "MERGEABLE",
              reviewDecision: "APPROVED",
              reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [] },
              commits: {
                nodes: [
                  {
                    commit: {
                      oid: sha,
                      statusCheckRollup: {
                        state: "SUCCESS",
                        contexts: {
                          pageInfo: { hasNextPage: truncated },
                          nodes: [
                            {
                              __typename: "CheckRun",
                              name: "ci / test",
                              status: "COMPLETED",
                              conclusion: "FAILURE",
                              startedAt: "2026-12-08T09:10:00Z",
                              completedAt: "2026-12-08T09:12:00Z",
                              checkSuite: { app: { databaseId: 101, slug: "actions" } },
                            },
                            {
                              __typename: "CheckRun",
                              name: "ci / test",
                              status: "COMPLETED",
                              conclusion: "SUCCESS",
                              detailsUrl: "https://github.com/acme/app/actions/runs/1",
                              startedAt: "2026-12-08T09:20:00Z",
                              completedAt: "2026-12-08T09:22:00Z",
                              checkSuite: { app: { databaseId: 101, slug: "actions" } },
                            },
                            {
                              __typename: "CheckRun",
                              name: "ci / test",
                              status: "COMPLETED",
                              conclusion: "FAILURE",
                              detailsUrl: "https://external.example.test/check/2",
                              startedAt: "2026-12-08T09:15:00Z",
                              completedAt: "2026-12-08T09:16:00Z",
                              checkSuite: { app: { databaseId: 202, slug: "other-ci" } },
                            },
                            {
                              __typename: "StatusContext",
                              context: "deploy/preview",
                              state: "SUCCESS",
                              targetUrl: "https://preview.example.test",
                            },
                          ],
                        },
                      },
                    },
                  },
                ],
              },
            },
          ],
        },
      },
    },
  };
}

function createCheckRunMockFetch(sha: string, truncated: boolean, requestedPaths: string[]) {
  return (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input.toString());
    requestedPaths.push(url.pathname);
    if (url.pathname.endsWith("/pulls")) {
      return Response.json([
        {
          number: 42,
          draft: false,
          created_at: "2026-12-08T09:00:00Z",
          updated_at: "2026-12-08T10:00:00Z",
          head: { sha },
          base: { ref: "main" },
        },
      ]);
    }
    if (url.pathname.endsWith("/graphql")) {
      const body = JSON.parse(String(init?.body ?? "{}")) as { query?: string };
      return Response.json(
        body.query?.includes("MonitorOpenPrs")
          ? buildCheckRunGraphqlBody(sha, truncated)
          : { data: { repository: { issues: { nodes: [] } } } },
      );
    }
    if (url.pathname.endsWith(`/commits/${sha}/check-runs`)) {
      return Response.json({
        total_count: 1,
        check_runs: [{ id: 1, name: "rest-check", status: "completed", conclusion: "success" }],
      });
    }
    if (url.pathname.endsWith(`/commits/${sha}/status`)) {
      return Response.json({ state: "success", statuses: [] });
    }
    return Response.json([]);
  }) as typeof fetch;
}

test("fetchRepoSnapshot uses GraphQL CheckRun contexts to skip REST check-runs and falls back when truncated", async () => {
  const sha = "a".repeat(40);
  const runCase = async (truncated: boolean) => {
    const requestedPaths: string[] = [];
    const fetchImpl = createCheckRunMockFetch(sha, truncated, requestedPaths);
    const client = createGitHubEtagClient({ token: "ghs_gql_checkrun", fetchImpl });
    const snapshot = await fetchRepoSnapshot(
      client,
      { owner: "acme", repo: "app", defaultBranch: "main" },
      "2026-12-08T12:00:00Z",
    );
    return { snapshot, requestedPaths };
  };

  const full = await runCase(false);
  assert.equal(
    full.requestedPaths.some((p) => p.endsWith("/check-runs") || p.endsWith("/status")),
    false,
    "non-truncated GraphQL CheckRun + StatusContext must skip REST check-runs and commit status",
  );
  const prChecks = full.snapshot.prs[0]?.checks ?? [];
  const ciTestStates = prChecks
    .filter((c) => c.name === "ci / test")
    .map((c) => c.state)
    .sort((a, b) => a.localeCompare(b));
  assert.deepEqual(ciTestStates, ["FAILURE", "SUCCESS"]);
  assert.equal(prChecks.find((c) => c.name === "deploy/preview")?.state, "SUCCESS");

  const truncated = await runCase(true);
  assert.equal(
    truncated.requestedPaths.some((p) => p.endsWith("/check-runs")),
    true,
    "truncated GraphQL contexts must fall back to REST /check-runs",
  );
});

test("monitor daemon gates slow analytics by interval and refreshes only targeted repo on triggerRepoRefresh", async () => {
  let now = Date.parse("2026-12-08T12:00:00Z");
  const calls: string[] = [];
  const fetchImpl = (async (input: string | URL) => {
    const url = new URL(typeof input === "string" ? input : input.toString());
    calls.push(`${url.pathname}${url.search}`);
    if (url.pathname.endsWith("/actions/artifacts")) {
      return Response.json({ total_count: 0, artifacts: [] });
    }
    if (url.pathname.endsWith("/actions/runs")) {
      return Response.json({ workflow_runs: [] });
    }
    if (url.pathname.includes("/actions/variables")) {
      return Response.json({ total_count: 0, variables: [] });
    }
    if (url.pathname.endsWith("/graphql")) {
      return Response.json({ data: { repository: { issues: { nodes: [] } } } });
    }
    return Response.json([]);
  }) as typeof fetch;

  const daemon = createMonitorDaemon({
    repos: [
      { owner: "acme", repo: "alpha", defaultBranch: "main" },
      { owner: "acme", repo: "beta", defaultBranch: "main" },
      { owner: "acme", repo: "archived-repo", defaultBranch: "main", archived: true },
    ],
    token: "ghs_tier_test",
    nowMs: () => now,
    slowAnalyticsIntervalMs: 30 * 60 * 1000,
    enableWorktreeAudit: false,
    enableHostProbes: false,
    enableHostSystemd: false,
    fetchImpl,
  });

  try {
    const s1 = await daemon.runCycle();
    assert.deepEqual(
      s1.snapshots.map((s) => `${s.owner}/${s.repo}`),
      ["acme/alpha", "acme/beta"],
    );
    assert.equal(
      calls.some((p) => p.includes("/actions/artifacts")),
      true,
    );
    assert.equal(
      calls.some((p) => p.includes("archived-repo")),
      false,
    );

    calls.length = 0;
    now += 60_000;
    await daemon.runCycle();
    assert.equal(
      calls.some((p) => p.includes("/actions/artifacts") || p.includes("/actions/runs")),
      false,
      "fast tick within slowAnalyticsIntervalMs must skip heavy analytics endpoints",
    );
    assert.equal(
      calls.some((p) => p.includes("/repos/acme/alpha/pulls?state=open")),
      true,
    );
    assert.equal(
      calls.some((p) => p.includes("/repos/acme/beta/pulls?state=open")),
      true,
    );

    calls.length = 0;
    now += 60_000;
    daemon.triggerRepoRefresh("acme/alpha");
    const s3 = await daemon.runCycle();
    assert.equal(
      calls.some((p) => p.includes("/repos/acme/alpha/pulls?state=open")),
      true,
    );
    assert.equal(
      calls.some((p) => p.includes("/repos/acme/beta/")),
      false,
      "targeted refresh must not query unrelated repos",
    );
    assert.equal(
      calls.some((p) => p.includes("/actions/artifacts") || p.includes("/actions/runs")),
      false,
    );
    assert.deepEqual(
      s3.snapshots.map((s) => `${s.owner}/${s.repo}`),
      ["acme/alpha", "acme/beta"],
    );

    calls.length = 0;
    now += 31 * 60 * 1000;
    await daemon.runCycle();
    assert.equal(
      calls.some((p) => p.includes("/actions/artifacts")),
      true,
      "slow analytics must run again after slowAnalyticsIntervalMs elapses",
    );
  } finally {
    daemon.stop();
  }
});

test("etag disk cache defers non-forced writes within cadence, prunes stale entries, and flushes on force", async () => {
  const tmpDir = mkdtempSync(path.join(tmpdir(), "ac-etag-cadence-"));
  const etagCacheFilePath = path.join(tmpDir, "etag-cache.json");
  try {
    let now = Date.parse("2026-12-08T12:00:00Z");
    const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input.toString());
      const headers = new Headers(init?.headers);
      if (url.pathname.endsWith("/b") && headers.get("if-none-match") === '"etag-b"') {
        return new Response(null, { status: 304 });
      }
      const slug = url.pathname.slice(1);
      return Response.json({ slug }, { status: 200, headers: { etag: `"etag-${slug}"` } });
    }) as typeof fetch;

    const client = createGitHubEtagClient({
      token: "ghs_etag_cadence",
      fetchImpl,
      nowMs: () => now,
      etagCacheFilePath,
      etagPersistIntervalMs: 30 * 60 * 1000,
      etagEntryTtlMs: 24 * 60 * 60 * 1000,
    });

    await client.getJson("/a");
    await client.getJson("/b");
    assert.equal(client.persistEtagCache?.({ force: false }), true, "first write persists");

    now += 5 * 60 * 1000;
    await client.getJson("/c");
    assert.equal(
      client.persistEtagCache?.({ force: false }),
      false,
      "write within persistIntervalMs must be deferred",
    );

    now += 25 * 60 * 60 * 1000;
    const bRes = await client.getJson("/b");
    assert.equal(bRes.status, 304);
    await client.getJson("/d");
    assert.equal(client.persistEtagCache?.({ force: false }), true);
    const saved = JSON.parse(readFileSync(etagCacheFilePath, "utf8")) as {
      entries: { url: string }[];
    };
    const savedUrls = saved.entries
      .map((e) => new URL(e.url).pathname)
      .sort((a, b) => a.localeCompare(b));
    assert.deepEqual(savedUrls, ["/b", "/d"]);

    now += 60 * 1000;
    const bRefreshOnly = await client.getJson("/b");
    assert.equal(bRefreshOnly.status, 304);
    assert.equal(client.persistEtagCache?.({ force: true }), true);
    const flushedAfter304 = JSON.parse(readFileSync(etagCacheFilePath, "utf8")) as {
      entries: { url: string; savedAtMs?: number }[];
    };
    const bEntry = flushedAfter304.entries.find((e) => new URL(e.url).pathname === "/b");
    assert.equal(bEntry?.savedAtMs, now);

    now += 60 * 1000;
    await client.getJson("/e");
    assert.equal(client.persistEtagCache?.({ force: true }), true);
    const flushed = JSON.parse(readFileSync(etagCacheFilePath, "utf8")) as {
      entries: { url: string }[];
    };
    assert.equal(
      flushed.entries.some((e) => new URL(e.url).pathname === "/e"),
      true,
    );
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("in-memory cached artifacts survive when scan stops at eviction floor without disk cache", async () => {
  const artifacts = [206, 205, 204].map((id) => ({
    id,
    name: `automation-telemetry-${id}`,
    created_at: "2026-12-08T10:00:00Z",
  }));
  const downloadedIds: number[] = [];
  const requestedPaths: string[] = [];
  const client = createGitHubEtagClient({
    token: "ghs_inmem_floor",
    fetchImpl: createArtifactMockFetch({
      artifacts: () => artifacts,
      zipPadBytes: 600,
      downloadedIds,
      requestedPaths,
    }),
  });
  const collector = createTelemetryCollector({
    client,
    cacheFilePath: null,
    maxArtifactCacheBytes: 2400,
    maxArtifactCacheEntriesPerRepo: 2,
    artifactConcurrency: 1,
  });
  const target = { owner: "acme", repo: "app" } as const;
  await collector.collectCycle({
    targets: [target],
    snapshots: [],
    observedAt: "2026-12-08T12:00:00Z",
  });
  const beforeSecondCycle = downloadedIds.length;
  const cycle2Records = await collector.collectCycle({
    targets: [target],
    snapshots: [],
    observedAt: "2026-12-08T12:01:00Z",
  });
  assert.equal(downloadedIds.length, beforeSecondCycle);
  assert.ok(cycle2Records.length > 0);
});

test("legacy etag cache entries without savedAtMs are stamped on hydrate, flushed, and pruned after 24h TTL under 16 MiB default cap", () => {
  assert.equal(normalizeEtagClientConfig({}).maxEtagCacheBytes, 16 * 1024 * 1024);
  const tmpDir = mkdtempSync(path.join(tmpdir(), "ac-etag-legacy-"));
  const etagCacheFilePath = path.join(tmpDir, "etag-cache.json");
  try {
    let now = Date.parse("2026-12-08T12:00:00Z");
    writeFileSync(
      etagCacheFilePath,
      JSON.stringify({
        schemaVersion: 1,
        entries: [
          {
            url: "https://api.github.com/legacy-entry",
            etag: '"legacy-1"',
            hasNextPage: false,
            body: { ok: true },
          },
        ],
      }),
      "utf8",
    );
    const client1 = createGitHubEtagClient({
      token: "ghs_legacy_etag",
      nowMs: () => now,
      etagCacheFilePath,
      etagEntryTtlMs: 24 * 60 * 60 * 1000,
    });
    assert.equal(client1.getEtagCacheSize?.(), 1);
    assert.equal(client1.persistEtagCache?.({ force: true }), true);
    const stamped = JSON.parse(readFileSync(etagCacheFilePath, "utf8")) as {
      entries: { url: string; savedAtMs?: number }[];
    };
    assert.equal(stamped.entries[0]?.savedAtMs, now);

    now += 25 * 60 * 60 * 1000;
    const client2 = createGitHubEtagClient({
      token: "ghs_legacy_etag_expired",
      nowMs: () => now,
      etagCacheFilePath,
      etagEntryTtlMs: 24 * 60 * 60 * 1000,
    });
    assert.equal(client2.getEtagCacheSize?.(), 0);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

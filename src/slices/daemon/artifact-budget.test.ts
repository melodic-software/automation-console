import assert from "node:assert/strict";
import { test } from "node:test";

import { createGitHubEtagClient, createTelemetryCollector } from "./index.ts";
import { buildTestZip } from "./test-zip.ts";

function makeLaneZip(lane: string, stage: string, recordedAt: string): Uint8Array {
  return buildTestZip([
    {
      name: "lane-outcome.json",
      content: JSON.stringify({
        kind: "lane-outcome",
        lane,
        stage,
        outcome: "success",
        recordedAt,
      }),
    },
  ]);
}

function makeArtifactEntry(repo: string, id: number, createdAt: string) {
  return {
    id,
    name: `automation-telemetry-${id}-1`,
    expired: false,
    created_at: createdAt,
    workflow_run: { id, run_attempt: 1 },
    archive_download_url: `https://api.github.com/repos/acme/${repo}/actions/artifacts/${id}/zip`,
  };
}

test("artifact collector stops at per-repo cache capacity instead of thrashing the LRU across cycles", async () => {
  const zip = makeLaneZip("pr-review", "review", "2026-12-16T04:00:00Z");
  const downloadedIds: number[] = [];
  const artifacts = [9001, 9002, 9003, 9004, 9005, 9006].map((id, idx) =>
    makeArtifactEntry("busy", id, `2026-12-16T04:0${6 - idx}:00Z`),
  );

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
  const zip = makeLaneZip("pr-review", "review", "2026-12-16T04:00:00Z");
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
          const repoName = listMatch[1] ?? "r1";
          const base = repoName === "r1" ? 1000 : 2000;
          return Response.json({
            total_count: 3,
            artifacts: [1, 2, 3].map((n) =>
              makeArtifactEntry(repoName, base + n, `2026-12-16T04:0${4 - n}:00Z`),
            ),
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
  const zip = makeLaneZip("pr-review", "review", "2026-12-16T04:00:00Z");
  const zip2 = makeLaneZip("pr-security", "security", "2026-12-16T04:01:00Z");
  const downloadedByRepo = { bad: 0, good: 0 };
  let goodHasNewArtifact = false;

  const badArtifacts = [
    makeArtifactEntry("bad", 3001, "2026-12-16T04:05:00Z"),
    makeArtifactEntry("bad", 3002, "2026-12-16T04:04:00Z"),
  ];

  const handleFetch = async (url: string | URL | Request): Promise<Response> => {
    const u = String(url);
    if (u.includes("/repos/acme/bad/actions/artifacts?")) {
      return Response.json({ total_count: badArtifacts.length, artifacts: badArtifacts });
    }
    if (u.includes("/repos/acme/good/actions/artifacts?")) {
      const list = [
        ...(goodHasNewArtifact ? [makeArtifactEntry("good", 4003, "2026-12-16T04:07:00Z")] : []),
        makeArtifactEntry("good", 4001, "2026-12-16T04:05:00Z"),
        makeArtifactEntry("good", 4002, "2026-12-16T04:04:00Z"),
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
  };

  const collector = createTelemetryCollector({
    cacheFilePath: null,
    repoConcurrency: 1,
    maxColdArtifactsPerRepo: 5,
    maxColdArtifactsPerCycle: 2,
    client: createGitHubEtagClient({ token: "ghs_test_token", fetchImpl: handleFetch }),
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

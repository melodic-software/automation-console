import assert from "node:assert/strict";
import { test } from "node:test";

import { computeKpiRollup } from "../../shared/kpi-rollup.ts";
import { createGitHubEtagClient, createTelemetryCollector, parseSinceCutoff } from "./index.ts";
import { buildTestZip } from "./test-zip.ts";

function buildZip(name: string, content: string): Uint8Array {
  return buildTestZip([{ name, content }]);
}

test("parseSinceCutoff normalizes valid ISO timestamps and rejects invalid input", () => {
  assert.equal(parseSinceCutoff(undefined), null);
  assert.equal(parseSinceCutoff("   "), null);
  const parsed = parseSinceCutoff("2026-12-05T10:00:00Z");
  assert.equal(parsed?.iso, "2026-12-05T10:00:00.000Z");
  assert.equal(parsed?.ms, Date.parse("2026-12-05T10:00:00Z"));
  assert.throws(() => parseSinceCutoff("not-a-timestamp"), RangeError);
});

test("createTelemetryCollector applies since cutover filter to workflow runs, artifacts, merged PRs, and file events", async () => {
  const cutover = "2026-12-05T10:00:00Z";
  const requestedUrls: string[] = [];
  const downloadedArtifactIds: number[] = [];

  const postCutoverZip = buildZip(
    "telemetry.jsonl",
    `${JSON.stringify({
      kind: "lane-outcome",
      lane: "work-implementation",
      stage: "work",
      outcome: "success",
      runId: 2002,
      durationMs: 45_000,
      usage: { input: 5000, output: 1000, cacheRead: 2000 },
      costUsd: 0.04,
      recordedAt: "2026-12-05T11:01:00Z",
    })}\n`,
  );

  const client = createGitHubEtagClient({
    token: "ghs_since_filter_test",
    fetchImpl: async (url) => {
      const target = String(url);
      requestedUrls.push(target);
      if (target.includes("/actions/runs?") || target.includes("/runs?")) {
        return new Response(
          JSON.stringify({
            workflow_runs: [
              {
                id: 1001,
                path: ".github/workflows/triage-work-item.yml",
                status: "completed",
                conclusion: "failure",
                run_started_at: "2026-12-04T09:00:00Z",
                updated_at: "2026-12-04T09:05:00Z",
              },
              {
                id: 2002,
                path: ".github/workflows/implement-work-item.yml",
                status: "completed",
                conclusion: "success",
                run_started_at: "2026-12-05T11:00:00Z",
                updated_at: "2026-12-05T11:01:00Z",
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (target.includes("/actions/artifacts?")) {
        return new Response(
          JSON.stringify({
            artifacts: [
              {
                id: 801,
                name: "automation-telemetry-legacy-1001-1",
                expired: false,
                created_at: "2026-12-04T09:05:00Z",
              },
              {
                id: 802,
                name: "automation-telemetry-work-2002-1",
                expired: false,
                created_at: "2026-12-05T11:01:00Z",
                workflow_run: { id: 2002 },
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (target.endsWith("/actions/artifacts/802/zip")) {
        downloadedArtifactIds.push(802);
        return new Response(Buffer.from(postCutoverZip), { status: 200 });
      }
      if (target.endsWith("/actions/artifacts/801/zip")) {
        downloadedArtifactIds.push(801);
        return new Response(Buffer.from(postCutoverZip), { status: 200 });
      }
      if (target.includes("/pulls?state=closed")) {
        return new Response(
          JSON.stringify([
            {
              number: 10,
              title: "Revert: legacy PR",
              created_at: "2026-12-04T08:00:00Z",
              merged_at: "2026-12-04T08:30:00Z",
              head: { ref: "fix/old" },
              user: { type: "User" },
            },
            {
              number: 20,
              title: "feat: post-cutover PR",
              created_at: "2026-12-05T10:30:00Z",
              merged_at: "2026-12-05T11:00:00Z",
              head: { ref: "automation/issue-20" },
              user: { type: "Bot" },
            },
          ]),
          { status: 200 },
        );
      }
      return new Response("{}", { status: 404 });
    },
  });

  const collector = createTelemetryCollector({ client, since: cutover });
  const events = await collector.collectCycle({
    targets: [{ owner: "acme", repo: "app" }],
    snapshots: [],
    fileEvents: [
      {
        kind: "perf-check",
        durationMs: 999_999,
        recordedAt: "2026-12-04T01:00:00Z",
      },
      {
        kind: "perf-check",
        durationMs: 12_000,
        recordedAt: "2026-12-05T10:15:00Z",
      },
    ],
    observedAt: "2026-12-05T12:00:00Z",
  });

  const runsUrls = requestedUrls.filter((u) => u.includes("/actions/runs?per_page="));
  assert.equal(runsUrls.length, 1);
  assert.equal(
    (runsUrls[0] ?? "").includes("created="),
    false,
    "workflow runs query must not exclude pre-cutover created runs that finish after cutover",
  );
  const mainRunsUrls = requestedUrls.filter((u) =>
    u.includes("/actions/workflows/pr-require-checks.yml/runs?branch="),
  );
  assert.equal(mainRunsUrls.length, 1);
  assert.match(
    mainRunsUrls[0] ?? "",
    /branch=main&status=completed&per_page=100/u,
    "main-branch 7d coverage query must target completed runs on default branch",
  );
  assert.deepEqual(
    downloadedArtifactIds,
    [802],
    "pre-cutover artifact 801 must be skipped before ZIP download",
  );

  const rollup = computeKpiRollup(events, {
    generatedAt: "2026-12-05T12:00:00Z",
  });
  assert.equal(rollup.workflowSkipRepeat.totalRuns, 1);
  assert.equal(rollup.autonomousMerge.totalMerges, 1);
  assert.equal(rollup.autonomousMerge.autonomousMerges, 1);
  assert.equal(rollup.postMergeRevert.revertedMerges, 0);
  assert.equal(rollup.tokenUsage.totalInputTokens, 5000);
  assert.equal(rollup.perfBudget.maxDurationMs, 12_000);
});

test("filterRecordsSince filters OTLP resourceSpans per individual span regardless of span ordering and drops empty containers", async () => {
  const { filterRecordsSince } = await import("./index.ts");
  const cutoffMs = Date.parse("2026-12-05T10:00:00Z");
  const oldNano = String(BigInt(Date.parse("2026-12-04T09:00:00Z")) * 1_000_000n);
  const newNano = String(BigInt(Date.parse("2026-12-05T11:00:00Z")) * 1_000_000n);

  const makeOtlp = (spans: readonly Record<string, unknown>[]) => ({
    resourceSpans: [
      {
        resource: { attributes: [] },
        scopeSpans: [{ scope: { name: "runner" }, spans }],
      },
    ],
  });

  const oldSpan = {
    traceId: "a".repeat(32),
    spanId: "1".repeat(16),
    endTimeUnixNano: oldNano,
  };
  const newSpan = {
    traceId: "b".repeat(32),
    spanId: "2".repeat(16),
    endTimeUnixNano: newNano,
  };

  for (const order of [
    [oldSpan, newSpan],
    [newSpan, oldSpan],
  ]) {
    const filtered = filterRecordsSince([makeOtlp(order)], cutoffMs);
    assert.equal(filtered.length, 1);
    const rs = filtered[0]?.resourceSpans as Array<{
      readonly scopeSpans: Array<{
        readonly spans: Array<{ readonly spanId: string }>;
      }>;
    }>;
    assert.equal(rs.length, 1);
    assert.equal(rs[0]?.scopeSpans.length, 1);
    assert.deepEqual(
      rs[0]?.scopeSpans[0]?.spans.map((s) => s.spanId),
      ["2".repeat(16)],
    );
  }

  const dropped = filterRecordsSince([makeOtlp([oldSpan])], cutoffMs);
  assert.deepEqual(dropped, []);
});

test("collectCycle retains workflows created before --since when updated_at completes at or after cutover", async () => {
  const { createGitHubEtagClient, createTelemetryCollector } = await import("./index.ts");
  const { queryTraces } = await import("../trace/index.ts");
  const requested: string[] = [];

  const client = createGitHubEtagClient({
    token: "ghs_since_boundary_crossing",
    fetchImpl: async (url) => {
      const target = String(url);
      requested.push(target);
      if (target.includes("/actions/runs?per_page=50")) {
        return Response.json({
          workflow_runs: [
            {
              id: 3001,
              path: ".github/workflows/implement-work-item.yml",
              status: "completed",
              conclusion: "failure",
              created_at: "2026-12-05T09:00:00Z",
              updated_at: "2026-12-05T09:05:00Z",
            },
            {
              id: 3002,
              path: ".github/workflows/implement-work-item.yml",
              status: "completed",
              conclusion: "success",
              created_at: "2026-12-05T09:50:00Z",
              updated_at: "2026-12-05T10:15:00Z",
              pull_requests: [{ number: 55 }],
            },
          ],
        });
      }
      if (target.includes("/actions/workflows/")) {
        return Response.json({ workflow_runs: [] });
      }
      if (target.includes("/actions/artifacts?")) {
        return Response.json({ artifacts: [] });
      }
      if (target.includes("/pulls?state=closed")) {
        return Response.json([]);
      }
      return Response.json({});
    },
  });

  const collector = createTelemetryCollector({
    client,
    since: "2026-12-05T10:00:00Z",
  });
  const records = await collector.collectCycle({
    targets: [{ owner: "acme", repo: "app", defaultBranch: "main" }],
    snapshots: [],
    observedAt: "2026-12-05T12:00:00Z",
  });

  assert.equal(
    requested.some((u) => u.includes("created=")),
    false,
    "neither general nor dedicated stage queries should pass created= filter",
  );
  const outcomes = records.filter((r) => r.kind === "workflow-run");
  assert.deepEqual(
    outcomes.map((r) => r.runId),
    [3002],
  );
  const spans = queryTraces(records, {
    observedAt: "2026-12-05T12:00:00Z",
  }).traces.flatMap((t) => t.spans);
  assert.ok(spans.some((s) => s.status === "pass" && s.entityId === "55"));
});

test("filterRecordsSince keeps records that carry no usable timestamp", async () => {
  const { filterRecordsSince } = await import("./index.ts");
  const undated = [{ kind: "a" }, { recordedAt: "not a date" }, { resourceSpans: "invalid" }];
  const old = { recordedAt: "2020-01-01T00:00:00Z" };
  assert.deepEqual(
    filterRecordsSince([...undated, old], Date.parse("2026-01-01T00:00:00Z")),
    undated,
  );
});

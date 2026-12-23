import assert from "node:assert/strict";
import { test } from "node:test";

import { analyzeBottlenecks } from "../bottlenecks/index.ts";
import { computeFleetStatus } from "../status/index.ts";
import { queryTraces } from "../trace/index.ts";
import { startDashboardServer } from "./dashboard-server.ts";
import { createSnapshotRenderCache, type DashboardSnapshot } from "./render-cache.ts";
import { resolveRunRepository } from "./snapshot-run-inspector.ts";
import { collectRunsFromSnapshot } from "./snapshot-runs.ts";

test("render-cache invalidates getter-backed history, /api/runs serves real snapshot runs without synthetic cycle-* rows, and client debounces loadRuns", async () => {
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
    const liveSseRes = await fetch(`${srv.url}/app/live-sse.js`);
    assert.equal(liveSseRes.status, 200);
    assert.match(await liveSseRes.text(), /scheduleLoadRuns|setTimeout/u);
  } finally {
    await srv.close();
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

test("resolveRunRepository matches offender URLs on the whole run id", () => {
  const observedAt = "2026-12-20T05:00:00Z";
  const offender = { job: "e2e", stage: "ci", durationMs: 1, budgetMs: 1 };
  const snapshot = {
    status: computeFleetStatus([], { observedAt }),
    traces: queryTraces([], { observedAt }),
    bottlenecks: {
      ...analyzeBottlenecks({ observedAt }),
      bottlenecks: [
        {
          topOffenders: [
            {
              ...offender,
              repository: "acme/other",
              url: "https://github.com/acme/other/actions/runs/1234",
            },
            {
              ...offender,
              repository: "acme/app",
              url: "https://github.com/acme/app/actions/runs/123/job/9",
            },
          ],
        },
      ],
    },
  } as unknown as DashboardSnapshot;
  const resolve = (runId: string) =>
    resolveRunRepository({ runId, summary: null, lifecycleEvents: [], snapshot });
  assert.equal(resolve("123"), "acme/app");
  assert.equal(resolve("1234"), "acme/other");
  assert.equal(resolve("12"), null);
});

test("render-cache invalidates / HTML and /api/state when collector.collection flips without a revision bump", async () => {
  const status = computeFleetStatus([], { observedAt: "2026-12-20T05:00:00Z" });
  const bottlenecks = analyzeBottlenecks({ observedAt: "2026-12-20T05:00:00Z" });
  const traces = queryTraces([], { observedAt: "2026-12-20T05:00:00Z" });
  let inReserve = true;

  const srv = await startDashboardServer({
    host: "127.0.0.1",
    port: 0,
    getSnapshot: () => ({
      revision: 7,
      status,
      bottlenecks,
      traces,
      collector: {
        cycleCount: 7,
        discoveryMode: "org",
        errors: [],
        collection: inReserve
          ? {
              state: "budget-reserve",
              enabled: true,
              pollIntervalMs: 60_000,
              budgetReserve: 2000,
              source: "config",
              message: "Waiting for GitHub rate-limit reserve reset.",
              resumeAt: "2026-12-20T06:00:00Z",
            }
          : {
              state: "active",
              enabled: true,
              pollIntervalMs: 60_000,
              budgetReserve: 2000,
              source: "config",
              message: "Collecting every 60s.",
            },
      },
    }),
  });

  try {
    const htmlBefore = await (await fetch(`${srv.url}/`)).text();
    const stateBefore = (await (await fetch(`${srv.url}/api/state`)).json()) as {
      readonly collection?: { readonly state?: string; readonly message?: string };
    };
    assert.match(htmlBefore, /Waiting for GitHub rate-limit reserve reset/u);
    assert.equal(stateBefore.collection?.state, "budget-reserve");

    inReserve = false;

    const htmlAfter = await (await fetch(`${srv.url}/`)).text();
    const stateAfter = (await (await fetch(`${srv.url}/api/state`)).json()) as {
      readonly collection?: { readonly state?: string; readonly message?: string };
    };
    assert.doesNotMatch(htmlAfter, /Waiting for GitHub rate-limit reserve reset/u);
    assert.equal(stateAfter.collection?.state, "active");
  } finally {
    await srv.close();
  }
});

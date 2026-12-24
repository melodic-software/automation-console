import assert from "node:assert/strict";
import { test } from "node:test";

import { computeMainRedDurationMs, extractMainBranchCiEvents } from "./index.ts";
import {
  buildRunPage,
  mainRun,
  mergeQueueStatus,
  pageNumbers,
  runMainFetchCycle,
  runsResponse,
  servePages,
} from "./test-main-runs.ts";

test("fetchMainBranchRuns queries pr-require-checks.yml first, paginates 1-2 pages, stops early at 7d boundary, and skips repo-wide fallback", async () => {
  const observedAt = "2026-12-07T12:00:00Z";
  const observedMs = Date.parse(observedAt);
  const hourMs = 3_600_000;

  const page1 = buildRunPage({
    startId: 6200,
    count: 100,
    startMs: observedMs,
    stepMs: hourMs,
  });
  const page2 = buildRunPage({
    startId: 6101,
    count: 100,
    startMs: observedMs - 99 * hourMs,
    stepMs: hourMs,
    conclusions: new Map([[6100, "failure"]]),
  });

  const result = await runMainFetchCycle({
    observedAt,
    repo: "busy-workflows",
    onPrimaryPage: servePages(page1, page2),
  });

  assert.equal(result.primaryUrls.length, 2);
  assert.equal(result.fallbackUrls.length, 0);
  assert.equal(result.state.errors.length, 0);
  assert.match(
    result.primaryUrls[0] ?? "",
    /\/actions\/workflows\/pr-require-checks\.yml\/runs\?branch=main&status=completed&per_page=100&page=1$/u,
  );
  assert.match(
    result.primaryUrls[1] ?? "",
    /\/actions\/workflows\/pr-require-checks\.yml\/runs\?branch=main&status=completed&per_page=100&page=2$/u,
  );
  assert.equal(result.state.mainRedDurationMs, hourMs);
});

test("fetchMainBranchRuns falls back to branch=main&event=push on HTTP 404 for pr-require-checks.yml and preserves pagination and fail-closed semantics", async () => {
  const observedAt = "2026-12-07T12:00:00Z";
  const observedMs = Date.parse(observedAt);
  const hourMs = 3_600_000;

  const fallbackPage1 = buildRunPage({
    startId: 7200,
    count: 100,
    startMs: observedMs,
    stepMs: hourMs,
    overrides: { path: ".github/workflows/ci.yml" },
  });
  const fallbackPage2 = buildRunPage({
    startId: 7101,
    count: 75,
    startMs: observedMs - 99 * hourMs,
    stepMs: hourMs,
    overrides: { path: ".github/workflows/ci.yml" },
    conclusions: new Map([[7100, "failure"]]),
  });

  const coveredFallback = await runMainFetchCycle({
    observedAt,
    repo: "legacy-ci",
    onPrimaryPage: (page) => {
      assert.equal(page, 1);
      return new Response("Not Found", { status: 404 });
    },
    onFallbackPage: servePages(fallbackPage1, fallbackPage2),
  });

  assert.equal(coveredFallback.primaryUrls.length, 1);
  assert.equal(coveredFallback.fallbackUrls.length, 2);
  assert.equal(coveredFallback.state.errors.length, 0);
  assert.match(
    coveredFallback.fallbackUrls[0] ?? "",
    /\/actions\/runs\?branch=main&event=push&status=completed&per_page=100&page=1$/u,
  );
  assert.match(
    coveredFallback.fallbackUrls[1] ?? "",
    /\/actions\/runs\?branch=main&event=push&status=completed&per_page=100&page=2$/u,
  );
  assert.equal(coveredFallback.state.mainRedDurationMs, hourMs);

  const fifteenMinMs = 15 * 60_000;
  const cappedFallback = await runMainFetchCycle({
    observedAt,
    repo: "very-busy-legacy",
    onPrimaryPage: () => new Response("Not Found", { status: 404 }),
    onFallbackPage: (page) => {
      const pageRuns = buildRunPage({
        startId: 8900 - (page - 1) * 100,
        count: 100,
        startMs: observedMs - (page - 1) * 100 * fifteenMinMs,
        stepMs: fifteenMinMs,
        overrides: { path: ".github/workflows/ci.yml" },
      });
      return runsResponse(pageRuns);
    },
  });

  assert.equal(cappedFallback.primaryUrls.length, 1);
  assert.equal(cappedFallback.fallbackUrls.length, 5);
  assert.equal(cappedFallback.state.mainRedDurationMs, null);

  const primaryErrorNoFallback = await runMainFetchCycle({
    observedAt,
    repo: "broken-primary",
    onPrimaryPage: () => new Response("unprocessable", { status: 422 }),
  });

  assert.equal(primaryErrorNoFallback.primaryUrls.length, 1);
  assert.equal(primaryErrorNoFallback.fallbackUrls.length, 0);
  assert.equal(primaryErrorNoFallback.state.errors.length, 1);
  assert.equal(primaryErrorNoFallback.state.mainRedDurationMs, null);
});

test("extractMainBranchCiEvents counts scheduled main runs for MAIN_CI_WORKFLOW_STEMS while excluding non-CI scheduled workflows and non-main events", () => {
  const observedAt = "2026-12-07T12:00:00Z";
  const events = extractMainBranchCiEvents(
    [
      {
        id: 101,
        path: ".github/workflows/pr-require-checks.yml",
        head_branch: "main",
        event: "schedule",
        status: "completed",
        conclusion: "failure",
        updated_at: "2026-12-06T00:00:00Z",
      },
      {
        id: 102,
        path: ".github/workflows/pr-require-checks.yml",
        head_branch: "main",
        event: "schedule",
        status: "completed",
        conclusion: "success",
        updated_at: "2026-12-06T12:00:00Z",
      },
      {
        id: 103,
        path: ".github/workflows/maintenance-cleanup.yml",
        head_branch: "main",
        event: "schedule",
        status: "completed",
        conclusion: "failure",
        updated_at: "2026-12-06T06:00:00Z",
      },
      {
        id: 104,
        path: ".github/workflows/automation-loop.yml",
        head_branch: "main",
        event: "schedule",
        status: "completed",
        conclusion: "failure",
        updated_at: "2026-12-06T06:30:00Z",
      },
      {
        id: 105,
        path: ".github/workflows/admit-work-items.yml",
        head_branch: "main",
        event: "schedule",
        status: "completed",
        conclusion: "failure",
        updated_at: "2026-12-06T07:00:00Z",
      },
      {
        id: 106,
        path: ".github/workflows/pr-require-checks.yml",
        head_branch: "main",
        event: "pull_request",
        status: "completed",
        conclusion: "failure",
        updated_at: "2026-12-07T01:00:00Z",
      },
      {
        id: 107,
        path: ".github/workflows/pr-require-checks.yml",
        head_branch: "main",
        event: "merge_group",
        status: "completed",
        conclusion: "failure",
        updated_at: "2026-12-07T02:00:00Z",
      },
      {
        id: 108,
        path: ".github/workflows/pr-require-checks.yml",
        head_branch: "main",
        event: "workflow_dispatch",
        status: "completed",
        conclusion: "failure",
        updated_at: "2026-12-07T03:00:00Z",
      },
      {
        id: 109,
        path: ".github/workflows/pr-require-checks.yml",
        head_branch: "main",
        event: "release",
        status: "completed",
        conclusion: "failure",
        updated_at: "2026-12-07T04:00:00Z",
      },
      {
        id: 110,
        path: ".github/workflows/pr-require-checks.yml",
        head_branch: "feat/non-default",
        event: "schedule",
        status: "completed",
        conclusion: "failure",
        updated_at: "2026-12-07T05:00:00Z",
      },
    ],
    "acme/scheduled-repo",
    "main",
    observedAt,
  );

  assert.deepEqual(
    events.map((e) => e.runId),
    [101, 102],
  );
  assert.equal(computeMainRedDurationMs(events, observedAt), 12 * 3_600_000);
});

test("createMonitorDaemon produces live pass/fail mainRedDurationMs for a repo running pr-require-checks.yml on schedule", async () => {
  const observedAt = "2026-12-07T12:00:00Z";
  const observedMs = Date.parse(observedAt);
  const twelveHoursMs = 12 * 3_600_000;

  const greenScheduledRuns = buildRunPage({
    startId: 4014,
    count: 14,
    startMs: observedMs,
    stepMs: twelveHoursMs,
    overrides: { event: "schedule" },
  });
  const greenResult = await runMainFetchCycle({
    observedAt,
    repo: "scheduled-only",
    onPrimaryPage: () => runsResponse(greenScheduledRuns),
  });

  assert.equal(greenResult.primaryUrls.length, 1);
  assert.equal(greenResult.fallbackUrls.length, 0);
  assert.equal(greenResult.state.mainRedDurationMs, 0);
  assert.equal(mergeQueueStatus(greenResult.state.mainRedDurationMs, observedAt), "pass");

  const redScheduledRuns = buildRunPage({
    startId: 4014,
    count: 14,
    startMs: observedMs,
    stepMs: twelveHoursMs,
    overrides: { event: "schedule" },
    conclusions: new Map([[4012, "failure"]]),
  });
  const redResult = await runMainFetchCycle({
    observedAt,
    repo: "scheduled-only",
    onPrimaryPage: () => runsResponse(redScheduledRuns),
  });

  assert.equal(redResult.state.mainRedDurationMs, twelveHoursMs);
  assert.equal(mergeQueueStatus(redResult.state.mainRedDurationMs, observedAt), "fail");
});

test("fetchMainBranchRuns fallback continues paging past a full mixed-workflow boundary page to surface older workflow failures and fails closed when capped", async () => {
  const observedAt = "2026-12-07T12:00:00Z";
  const observedMs = Date.parse(observedAt);
  const hourMs = 3_600_000;
  const sevenDaysMs = 7 * 86_400_000;

  const buildPage1 = buildRunPage({
    startId: 9200,
    count: 100,
    startMs: observedMs,
    stepMs: 2 * hourMs,
    overrides: { path: ".github/workflows/build.yml" },
  });
  const testFailurePage2 = [
    mainRun(9001, "failure", new Date(observedMs - 8 * 86_400_000).toISOString(), {
      path: ".github/workflows/test.yml",
    }),
  ];

  const mixedResult = await runMainFetchCycle({
    observedAt,
    repo: "mixed-legacy-ci",
    onPrimaryPage: () => new Response("Not Found", { status: 404 }),
    onFallbackPage: servePages(buildPage1, testFailurePage2),
  });

  assert.deepEqual(
    pageNumbers(mixedResult.fallbackUrls),
    [1, 2],
    "paging continues past the 7d boundary to the older failure on page 2",
  );
  assert.equal(mixedResult.state.mainRedDurationMs, sevenDaysMs);

  const cappedCrossingResult = await runMainFetchCycle({
    observedAt,
    repo: "deep-legacy-ci",
    onPrimaryPage: () => new Response("Not Found", { status: 404 }),
    onFallbackPage: (page) => {
      const pageRuns = buildRunPage({
        startId: 9900 - (page - 1) * 100,
        count: 100,
        startMs: observedMs - (page - 1) * 200 * hourMs,
        stepMs: 2 * hourMs,
        overrides: { path: ".github/workflows/build.yml" },
      });
      return runsResponse(pageRuns);
    },
  });

  assert.equal(cappedCrossingResult.fallbackUrls.length, 5);
  assert.equal(
    cappedCrossingResult.state.mainRedDurationMs,
    null,
    "a workflow on the unread page 6 could still be red",
  );
});

test("fetchMainBranchRuns fails closed when page > 1 returns HTTP 404 after full earlier pages", async () => {
  const observedAt = "2026-12-07T12:00:00Z";
  const observedMs = Date.parse(observedAt);
  const hourMs = 3_600_000;
  const page1 = buildRunPage({
    startId: 9400,
    count: 100,
    startMs: observedMs,
    stepMs: hourMs,
  });

  const midStream404 = await runMainFetchCycle({
    observedAt,
    repo: "deleted-mid-pagination",
    onPrimaryPage: (page) => {
      if (page === 1) {
        return runsResponse(page1);
      }
      return new Response("Not Found", { status: 404 });
    },
  });

  assert.equal(midStream404.primaryUrls.length, 2);
  assert.equal(midStream404.state.mainRedDurationMs, null);
});

test("fetchMainBranchRuns keeps paging past cancelled boundary runs until a qualifying pre-window conclusion is found", async () => {
  const observedAt = "2026-12-07T12:00:00Z";
  const observedMs = Date.parse(observedAt);
  const hourMs = 3_600_000;
  const sixDaysMs = 6 * 86_400_000;

  const recentSuccess = mainRun(9600, "success", new Date(observedMs - 24 * hourMs).toISOString());
  const cancelledCrossing = Array.from({ length: 99 }, (_, idx) =>
    mainRun(9599 - idx, "cancelled", new Date(observedMs - (25 + idx * 2) * hourMs).toISOString()),
  );
  const olderFailurePage2 = [
    mainRun(9400, "failure", new Date(observedMs - 8 * 86_400_000).toISOString()),
  ];

  const cancelledBoundary = await runMainFetchCycle({
    observedAt,
    repo: "cancelled-boundary",
    onPrimaryPage: servePages([recentSuccess, ...cancelledCrossing], olderFailurePage2),
  });

  assert.equal(
    cancelledBoundary.primaryUrls.length,
    2,
    "cancelled runs that cross the boundary do not end paging",
  );
  assert.equal(cancelledBoundary.state.mainRedDurationMs, sixDaysMs);
});

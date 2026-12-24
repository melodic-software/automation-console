import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { computeKpiRollup } from "../../shared/kpi-rollup.ts";
import { analyzeBottlenecks } from "../bottlenecks/index.ts";
import { buildDashboardViewModel, renderAutomationDashboardHtml } from "../dashboard/index.ts";
import { createConcurrencyWindowTracker } from "./concurrency-window.ts";
import { createGitHubEtagClient, createTelemetryCollector } from "./index.ts";
import { createRunBillingFetcher, parseRunTimingBilling } from "./run-billing-fetcher.ts";
import { buildTestZip } from "./test-zip.ts";

test("concurrency window tracks rolling multi-cycle per-repo samples so one busy cycle does not alert 100%", () => {
  const tracker = createConcurrencyWindowTracker(4);
  const busySnap = [
    {
      owner: "acme",
      repo: "api",
      observedAt: "2026-12-21T10:00:00Z",
      prs: [],
      activeWipSlots: 3,
      maxConcurrent: 3,
    },
  ];
  const idleSnap = [
    {
      owner: "acme",
      repo: "api",
      observedAt: "2026-12-21T10:05:00Z",
      prs: [],
      activeWipSlots: 0,
      maxConcurrent: 3,
    },
  ];

  const cycle1 = tracker.record(busySnap, "2026-12-21T10:00:00Z");
  const bn1 = analyzeBottlenecks({ events: cycle1, observedAt: "2026-12-21T10:00:00Z" });
  assert.ok(bn1.bottlenecks.some((b) => b.id === "kpi-concurrency-saturation"));

  const cycle2 = tracker.record(idleSnap, "2026-12-21T10:05:00Z");
  const bn2 = analyzeBottlenecks({ events: cycle2, observedAt: "2026-12-21T10:05:00Z" });
  assert.equal(
    bn2.bottlenecks.some((b) => b.id === "kpi-concurrency-saturation"),
    false,
    "1 busy cycle followed by 1 idle cycle is 50%, must not alert sustained saturation",
  );

  const cycle3 = tracker.record(idleSnap, "2026-12-21T10:10:00Z");
  const repoSamples = cycle3.filter(
    (e) => e.kind === "concurrency-sample" && e.scope === "repo" && e.repository === "acme/api",
  );
  assert.equal(repoSamples.length, 3);
});

test("parseRunTimingBilling and createRunBillingFetcher cache completed run timings and roll up into KPI spend", async () => {
  assert.equal(parseRunTimingBilling(null), null);
  assert.equal(parseRunTimingBilling({ billable: {} }), null);
  const parsed = parseRunTimingBilling({
    billable: {
      UBUNTU: { total_ms: 180_000, jobs: 2 },
      MACOS: { total_ms: 60_000, jobs: 1 },
    },
    run_duration_ms: 210_000,
  });
  assert.equal(parsed?.totalBillableMs, 240_000);
  assert.deepEqual(parsed?.byOs, { UBUNTU: 180_000, MACOS: 60_000 });

  let timingFetches = 0;
  const client = createGitHubEtagClient({
    token: "ghs_test_billing",
    fetchImpl: async (url) => {
      const target = String(url);
      if (target.endsWith("/actions/runs/701/timing")) {
        timingFetches += 1;
        return Response.json({
          billable: { UBUNTU: { total_ms: 120_000, jobs: 1 } },
          run_duration_ms: 125_000,
        });
      }
      if (target.endsWith("/actions/runs/702/timing")) {
        timingFetches += 1;
        return new Response("Not Found", { status: 404 });
      }
      if (target.includes("/actions/runs?per_page=")) {
        return Response.json({
          workflow_runs: [
            {
              id: 701,
              name: "Checks",
              path: ".github/workflows/pr-require-checks.yml",
              status: "completed",
              conclusion: "success",
              created_at: "2026-12-21T10:00:00Z",
              run_started_at: "2026-12-21T10:00:05Z",
              updated_at: "2026-12-21T10:02:05Z",
            },
            {
              id: 702,
              name: "Other",
              path: ".github/workflows/pr-require-checks.yml",
              status: "completed",
              conclusion: "success",
              created_at: "2026-12-21T10:00:00Z",
              run_started_at: "2026-12-21T10:00:05Z",
              updated_at: "2026-12-21T10:01:05Z",
            },
          ],
        });
      }
      if (target.includes("/actions/artifacts")) return Response.json({ artifacts: [] });
      if (target.includes("/pulls?state=closed")) return Response.json([]);
      return new Response("Not Found", { status: 404 });
    },
  });

  const fetcher = createRunBillingFetcher(client);
  const runs = [
    { id: 701, status: "completed", conclusion: "success" },
    { id: 702, status: "completed", conclusion: "success" },
    { id: 703, status: "completed", conclusion: "skipped" },
  ];
  const first = await fetcher.collectForRuns({
    owner: "acme",
    repo: "api",
    repoKey: "acme/api",
    runs,
  });
  assert.equal(first.get(701)?.totalBillableMs, 120_000);
  assert.equal(first.has(702), false);
  assert.equal(timingFetches, 2);

  const second = await fetcher.collectForRuns({
    owner: "acme",
    repo: "api",
    repoKey: "acme/api",
    runs,
  });
  assert.equal(second.get(701)?.totalBillableMs, 120_000);
  assert.equal(timingFetches, 2, "completed run timings must stay permanently cached");

  const collector = createTelemetryCollector({ client, collectRunnerBilling: true });
  const events = await collector.collectCycle({
    targets: [{ owner: "acme", repo: "api" }],
    snapshots: [],
    observedAt: "2026-12-21T10:05:00Z",
  });
  const rollup = computeKpiRollup([...events, ...events], {
    generatedAt: "2026-12-21T10:05:00Z",
  });
  assert.equal(rollup.runnerBilling?.runCount, 1);
  assert.equal(rollup.runnerBilling?.totalBillableMs, 120_000);
  assert.deepEqual(rollup.runnerBilling?.byOs, { UBUNTU: { totalMs: 120_000, runs: 1 } });

  const vm = buildDashboardViewModel(rollup, { generatedAt: "2026-12-21T10:05:00Z" });
  assert.equal(vm.spendBreakdown.runnerBilling?.totalBillableMs, 120_000);
  const html = renderAutomationDashboardHtml(rollup, { generatedAt: "2026-12-21T10:05:00Z" });
  assert.match(html, /GitHub Actions Runner Minutes/u);
  assert.match(html, /2\.0 min/u);
});

function buildRepoRunsFixture(repoName: string): { readonly workflow_runs: readonly unknown[] } {
  const base = repoName === "r1" ? 910 : repoName === "r2" ? 920 : 930;
  return {
    workflow_runs: [
      {
        id: base + 1,
        run_attempt: 1,
        name: "Checks",
        path: ".github/workflows/pr-require-checks.yml",
        status: "completed",
        conclusion: "success",
        created_at: "2026-12-21T10:00:00Z",
        run_started_at: "2026-12-21T10:00:05Z",
        updated_at: "2026-12-21T10:01:05Z",
      },
      {
        id: base + 2,
        run_attempt: 1,
        name: "Checks",
        path: ".github/workflows/pr-require-checks.yml",
        status: "completed",
        conclusion: "cancelled",
        created_at: "2026-12-21T10:00:00Z",
        run_started_at: "2026-12-21T10:00:05Z",
        updated_at: "2026-12-21T10:01:05Z",
      },
    ],
  };
}

function resolveTimingMs(target: string, billingMs: number): number {
  if (target.endsWith("/801/timing")) return billingMs;
  if (target.endsWith("/802/timing")) return 45_000;
  return 30_000;
}

test("runBillingFetcher refreshes on rerun attempts, includes cancelled runs, and shares cycle budget across repos", async () => {
  let attemptFetches = 0;
  let billingMs = 60_000;
  const client = createGitHubEtagClient({
    token: "ghs_test_rerun",
    fetchImpl: async (url) => {
      const target = String(url);
      if (target.includes("/actions/runs/") && target.endsWith("/timing")) {
        attemptFetches += 1;
        return Response.json({
          billable: { UBUNTU: { total_ms: resolveTimingMs(target, billingMs), jobs: 1 } },
        });
      }
      if (target.includes("/actions/runs?per_page=")) {
        const repoMatch = /\/repos\/acme\/([^/]+)\//u.exec(target);
        return Response.json(buildRepoRunsFixture(repoMatch?.[1] ?? "r3"));
      }
      if (target.includes("/actions/artifacts")) return Response.json({ artifacts: [] });
      if (target.includes("/pulls?state=closed")) return Response.json([]);
      return new Response("Not Found", { status: 404 });
    },
  });

  const fetcher = createRunBillingFetcher(client);
  const first = await fetcher.collectForRuns({
    owner: "acme",
    repo: "api",
    repoKey: "acme/api",
    runs: [
      { id: 801, run_attempt: 1, status: "completed", conclusion: "success" },
      { id: 802, run_attempt: 1, status: "completed", conclusion: "cancelled" },
    ],
  });
  assert.equal(first.get(801)?.totalBillableMs, 60_000);
  assert.equal(first.get(802)?.totalBillableMs, 45_000);
  assert.equal(attemptFetches, 2);

  billingMs = 150_000;
  const rerun = await fetcher.collectForRuns({
    owner: "acme",
    repo: "api",
    repoKey: "acme/api",
    runs: [{ id: 801, run_attempt: 2, status: "completed", conclusion: "success" }],
  });
  assert.equal(rerun.get(801)?.totalBillableMs, 150_000);
  assert.equal(attemptFetches, 3);

  attemptFetches = 0;
  const multiRepoCollector = createTelemetryCollector({
    client,
    collectRunnerBilling: true,
    maxColdBillingFetchesPerCycle: 2,
  });
  await multiRepoCollector.collectCycle({
    targets: [
      { owner: "acme", repo: "r1" },
      { owner: "acme", repo: "r2" },
      { owner: "acme", repo: "r3" },
    ],
    snapshots: [],
    observedAt: "2026-12-21T10:05:00Z",
  });
  assert.equal(
    attemptFetches,
    2,
    "cycle-level cold billing budget must cap fetches across all repos",
  );

  const rerunRollup = computeKpiRollup(
    [
      {
        kind: "runner-billing",
        repository: "acme/api",
        runId: 801,
        runAttempt: 1,
        totalBillableMs: 60_000,
        byOs: { UBUNTU: 60_000 },
      },
      {
        kind: "runner-billing",
        repository: "acme/api",
        runId: 801,
        runAttempt: 2,
        totalBillableMs: 150_000,
        byOs: { UBUNTU: 150_000 },
      },
      {
        kind: "runner-billing",
        repository: "acme/api",
        runId: 801,
        runAttempt: 1,
        totalBillableMs: 60_000,
        byOs: { UBUNTU: 60_000 },
      },
    ],
    { generatedAt: "2026-12-21T10:05:00Z" },
  );
  assert.equal(rerunRollup.runnerBilling?.runCount, 1);
  assert.equal(rerunRollup.runnerBilling?.totalBillableMs, 150_000);
});

test("runBillingFetcher surfaces non-404 errors via onWarning and caches permanent 410 misses", async () => {
  const warnings: string[] = [];
  let calls = 0;
  const errClient = createGitHubEtagClient({
    token: "ghs_test_warn",
    fetchImpl: async (url) => {
      calls += 1;
      if (String(url).endsWith("/901/timing")) return new Response("Gone", { status: 410 });
      return new Response("Forbidden", { status: 403 });
    },
  });
  const fetcher = createRunBillingFetcher(errClient, {
    onWarning: (repo, msg) => warnings.push(`${repo}: ${msg}`),
  });
  const runs = [
    { id: 901, status: "completed", conclusion: "success" },
    { id: 902, status: "completed", conclusion: "success" },
  ];
  await fetcher.collectForRuns({ owner: "acme", repo: "api", repoKey: "acme/api", runs });
  assert.equal(calls, 2);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0] ?? "", /acme\/api:.*902.*403/u);

  await fetcher.collectForRuns({ owner: "acme", repo: "api", repoKey: "acme/api", runs });
  assert.equal(calls, 3, "HTTP 410 must stay cached while transient/403 errors remain observable");
});

test("zero-billable self-hosted/unbilled runs with run_duration_ms roll up and render the Runner Minutes card", async () => {
  const client = createGitHubEtagClient({
    token: "ghs_test_zero_billable",
    fetchImpl: async (url) => {
      const target = String(url);
      if (target.endsWith("/actions/runs/951/timing")) {
        return Response.json({
          billable: { UBUNTU: { total_ms: 0, jobs: 6 } },
          run_duration_ms: 93_000,
        });
      }
      if (target.includes("/actions/runs?per_page=")) {
        return Response.json({
          workflow_runs: [
            {
              id: 951,
              run_attempt: 1,
              name: "Checks",
              path: ".github/workflows/pr-require-checks.yml",
              status: "completed",
              conclusion: "success",
              created_at: "2026-12-21T10:00:00Z",
              run_started_at: "2026-12-21T10:00:02Z",
              updated_at: "2026-12-21T10:01:35Z",
            },
          ],
        });
      }
      if (target.includes("/actions/artifacts")) return Response.json({ artifacts: [] });
      if (target.includes("/pulls?state=closed")) return Response.json([]);
      return new Response("Not Found", { status: 404 });
    },
  });

  const collector = createTelemetryCollector({ client, collectRunnerBilling: true });
  const events = await collector.collectCycle({
    targets: [{ owner: "acme", repo: "self-hosted-repo" }],
    snapshots: [],
    observedAt: "2026-12-21T10:05:00Z",
  });
  const rollup = computeKpiRollup(events, { generatedAt: "2026-12-21T10:05:00Z" });
  assert.equal(rollup.runnerBilling?.runCount, 1);
  assert.equal(rollup.runnerBilling?.totalBillableMs, 0);
  assert.deepEqual(rollup.runnerBilling?.byOs, {});

  const vm = buildDashboardViewModel(rollup, { generatedAt: "2026-12-21T10:05:00Z" });
  assert.equal(vm.spendBreakdown.runnerBilling?.runCount, 1);
  assert.equal(vm.spendBreakdown.runnerBilling?.totalBillableMs, 0);

  const html = renderAutomationDashboardHtml(rollup, { generatedAt: "2026-12-21T10:05:00Z" });
  assert.match(html, /data-spend-category="runner-minutes"/u);
  assert.match(html, /0\.0 min/u);
  assert.match(html, /Self-hosted or unbilled runners/u);
  assert.match(html, /0 billable min sampled/u);
});

test("runner-billing cache persists atomically beside artifact-cache.jsonl and hydrates across restarts", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "ac-runner-billing-cache-"));
  const artifactCachePath = path.join(dir, "artifact-cache.jsonl");
  const billingCachePath = path.join(dir, "runner-billing-cache.json");
  try {
    let timingCalls = 0;
    const makeClient = () =>
      createGitHubEtagClient({
        token: "ghs_test_persist_billing",
        fetchImpl: async (url) => {
          const target = String(url);
          if (target.endsWith("/actions/runs/961/timing")) {
            timingCalls += 1;
            return Response.json({
              billable: { UBUNTU: { total_ms: 0, jobs: 4 } },
              run_duration_ms: 52_000,
            });
          }
          if (target.endsWith("/actions/runs/962/timing")) {
            timingCalls += 1;
            return new Response("Gone", { status: 410 });
          }
          if (target.includes("/actions/runs?per_page=")) {
            return Response.json({
              workflow_runs: [
                {
                  id: 961,
                  run_attempt: 1,
                  name: "Checks",
                  path: ".github/workflows/pr-require-checks.yml",
                  status: "completed",
                  conclusion: "success",
                  created_at: "2026-12-21T10:00:00Z",
                  run_started_at: "2026-12-21T10:00:02Z",
                  updated_at: "2026-12-21T10:00:54Z",
                },
                {
                  id: 962,
                  run_attempt: 1,
                  name: "Checks",
                  path: ".github/workflows/pr-require-checks.yml",
                  status: "completed",
                  conclusion: "success",
                  created_at: "2026-12-21T10:00:00Z",
                  run_started_at: "2026-12-21T10:00:02Z",
                  updated_at: "2026-12-21T10:00:30Z",
                },
              ],
            });
          }
          if (target.includes("/actions/artifacts")) return Response.json({ artifacts: [] });
          if (target.includes("/pulls?state=closed")) return Response.json([]);
          return new Response("Not Found", { status: 404 });
        },
      });

    const firstCollector = createTelemetryCollector({
      client: makeClient(),
      collectRunnerBilling: true,
      cacheFilePath: artifactCachePath,
    });
    const firstEvents = await firstCollector.collectCycle({
      targets: [{ owner: "acme", repo: "api" }],
      snapshots: [],
      observedAt: "2026-12-21T10:05:00Z",
    });
    assert.equal(timingCalls, 2);
    assert.equal(existsSync(billingCachePath), true);
    assert.equal(computeKpiRollup(firstEvents).runnerBilling?.runCount, 1);

    const secondCollector = createTelemetryCollector({
      client: makeClient(),
      collectRunnerBilling: true,
      cacheFilePath: artifactCachePath,
    });
    const secondEvents = await secondCollector.collectCycle({
      targets: [{ owner: "acme", repo: "api" }],
      snapshots: [],
      observedAt: "2026-12-21T10:10:00Z",
    });
    assert.equal(
      timingCalls,
      2,
      "second collector instance must hydrate cached timings and 410 misses from disk without refetching",
    );
    assert.equal(computeKpiRollup(secondEvents).runnerBilling?.runCount, 1);

    writeFileSync(billingCachePath, "{corrupt json", "utf8");
    const warnings: string[] = [];
    const recoveredCollector = createTelemetryCollector({
      client: makeClient(),
      collectRunnerBilling: true,
      cacheFilePath: artifactCachePath,
      onWarning: (repo, msg) => warnings.push(`${repo}: ${msg}`),
    });
    await recoveredCollector.collectCycle({
      targets: [{ owner: "acme", repo: "api" }],
      snapshots: [],
      observedAt: "2026-12-21T10:15:00Z",
    });
    assert.equal(warnings.length, 1);
    assert.match(warnings[0] ?? "", /runner-billing disk cache read failed/u);
    assert.equal(timingCalls, 4);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a cache file that could not be written is written on the next cycle without new data", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "ac-cache-retry-"));
  const stateDir = path.join(dir, "state");
  const files = ["artifact-cache.jsonl", "runner-billing-cache.json", "etag-cache.json"];
  const paths = files.map((name) => path.join(stateDir, name));
  const archive = buildTestZip([
    {
      name: "outcome.jsonl",
      content: JSON.stringify({ kind: "e2e-lead-time", leadTimeMs: 1000 }),
    },
  ]);
  try {
    writeFileSync(stateDir, "");
    const client = createGitHubEtagClient({
      token: "ghs_test_cache_retry",
      etagCacheFilePath: paths[2] ?? null,
      fetchImpl: async (url) => {
        const target = String(url);
        const headers = { etag: `"${target}"` };
        if (target.endsWith("/timing")) return Response.json({ run_duration_ms: 5 }, { headers });
        if (target.endsWith("/zip")) return new Response(Buffer.from(archive));
        if (target.includes("/actions/artifacts?")) {
          return Response.json({
            artifacts: [
              {
                id: 71,
                name: "automation-telemetry-71",
                expired: false,
                size_in_bytes: archive.length,
                archive_download_url:
                  "https://api.github.com/repos/acme/api/actions/artifacts/71/zip",
                created_at: "2026-12-21T10:00:00Z",
                workflow_run: { id: 961 },
              },
            ],
          });
        }
        if (target.includes("/actions/runs?per_page=")) {
          return Response.json({
            workflow_runs: [
              {
                id: 961,
                run_attempt: 1,
                path: ".github/workflows/pr-require-checks.yml",
                status: "completed",
                conclusion: "success",
                created_at: "2026-12-21T10:00:00Z",
                updated_at: "2026-12-21T10:00:54Z",
              },
            ],
          });
        }
        return Response.json([]);
      },
    });
    const collector = createTelemetryCollector({
      client,
      collectRunnerBilling: true,
      cacheFilePath: paths[0] ?? null,
      nowMs: () => Date.parse("2026-12-21T10:05:00Z"),
    });
    const runCycle = async () => {
      await collector.collectCycle({
        targets: [{ owner: "acme", repo: "api" }],
        snapshots: [],
        observedAt: "2026-12-21T10:05:00Z",
      });
      client.persistEtagCache?.();
    };
    await runCycle();
    assert.equal(collector.getArtifactCacheSize(), 1);

    rmSync(stateDir);
    await runCycle();
    assert.deepEqual(
      paths.map((file) => existsSync(file)),
      [true, true, true],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

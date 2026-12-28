import assert from "node:assert/strict";
import { test } from "node:test";

import { buildCycleReports } from "./cycle-reports.ts";
import { createGitHubEtagClient, createTelemetryCollector } from "./index.ts";
import { mainRun, runsResponse } from "./test-main-runs.ts";
import { buildTestZip } from "./test-zip.ts";

const MERGED_AT = "2026-12-28T00:41:26Z";
const AS_OF = "2026-12-28T01:00:00Z";
const SHA = "a33cd5c5ffdd58de252a18766b1c64f0340a3a96";
const HEAD = "9b3b11689d48a9fe7ebf15a5b0bb5204c39eb751";
const BASE = "b2628cb58a13a720fec63ef30625a5678e241388";
const CHECKS = mainRun(52193842612, "success", "2026-12-28T00:25:19Z", {
  head_sha: HEAD,
  head_branch: "work/names-as-data",
  event: "pull_request",
  run_attempt: 1,
});
const REVIEW = mainRun(52194757910, "success", "2026-12-28T00:31:38Z", {
  path: ".github/workflows/on-pull-request-review.yml",
  head_sha: BASE,
  event: "workflow_run",
  run_attempt: 1,
});
const QUEUE = mainRun(52195700408, "success", "2026-12-28T00:41:03Z", {
  head_sha: SHA,
  head_branch: `gh-readonly-queue/main/pr-120-${BASE}`,
  event: "merge_group",
  run_attempt: 1,
});

async function collect(
  runs: readonly object[],
  main: readonly object[] = [],
  spans: readonly object[] = [],
  context = {},
) {
  const client = createGitHubEtagClient({
    token: "fixture",
    fetchImpl: async (url) => {
      const { pathname } = new URL(String(url));
      if (pathname.endsWith("/pulls"))
        return Response.json([
          {
            number: 120,
            base: { ref: "main" },
            head: { sha: HEAD },
            merged_at: MERGED_AT,
            merge_commit_sha: SHA,
          },
        ]);
      if (pathname.endsWith("/artifacts"))
        return Response.json({
          artifacts: spans.length
            ? [{ id: 701, name: "automation-telemetry-work-52194757910-1", expired: false }]
            : [],
        });
      if (pathname.endsWith("/artifacts/701/zip")) {
        const content = JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans }] }] });
        return new Response(Buffer.from(buildTestZip([{ name: "otel.jsonl", content }])));
      }
      if (pathname.endsWith("/actions/runs")) return runsResponse(runs);
      if (pathname.endsWith("/pr-require-checks.yml/runs")) return runsResponse(main);
      if (pathname.endsWith("/jobs")) return Response.json({ jobs: [] });
      throw new Error(`unexpected request ${pathname}`);
    },
  });
  const warnings: string[] = [];
  const records = await createTelemetryCollector({
    client,
    onWarning: (_, msg) => warnings.push(msg),
  }).collectCycle({
    targets: [{ owner: "melodic-software", repo: "game-studio", defaultBranch: "main" }],
    mainHealthByRepo: new Map([["melodic-software/game-studio", context]]),
    snapshots: [],
    observedAt: AS_OF,
  });
  assert.deepEqual(warnings, []);
  if (spans.length) assert.ok(records.some((row) => row.resourceSpans));
  const untrusted = { kind: "pr-merge", lifecycle: { repository: "invented" } };
  const report = buildCycleReports({
    records: [...records, untrusted],
    snapshots: [],
    observedAt: AS_OF,
    history: [],
  });
  assert.equal(report.traces.prLifecycles.length, 1);
  const [lifecycle] = report.traces.prLifecycles;
  assert.ok(lifecycle);
  return lifecycle;
}

test("the cached collection joins exact landing and PR head, never review's default-branch SHA", async () => {
  const runs = [QUEUE, REVIEW, CHECKS];
  const record = await collect(runs);
  assert.deepEqual(record, {
    schemaVersion: 1,
    repository: "melodic-software/game-studio",
    pr: 120,
    asOf: AS_OF,
    landedSha: SHA,
    landing: "queue_validated",
    health: "queue_validated",
    mainCheck: "unobserved",
    mainCheckRun: null,
    checks: { run: CHECKS.id, attempt: 1 },
    review: null,
    queue: { run: QUEUE.id, attempt: 1 },
    recovery: null,
    cacheRestoreOutcome: null,
    avoidableRunnerSeconds: null,
    gaps: ["review", "automatic_parent_edge", "recovery", "restore_outcome", "complete_job_cost"],
  });
  assert.deepEqual(await collect([CHECKS, REVIEW, QUEUE, QUEUE]), record);
});

test("a cached landing without gate evidence is explicitly unverified", async () => {
  const result = await collect([{ ...QUEUE, head_sha: BASE }]);
  assert.equal(result.landing, "unverified");
  assert.equal(result.health, "unverified");
  assert.equal(result.queue, null);
});

test("the newest same-SHA main result wins over a queue pass and late duplicate greens", async () => {
  const red = mainRun(63, "failure", "2026-12-28T00:55:00Z", { head_sha: SHA, run_attempt: 1 });
  const green = mainRun(62, "success", "2026-12-28T00:42:00Z", { head_sha: SHA, run_attempt: 1 });
  const result = await collect([QUEUE], [red, green, green]);
  assert.partialDeepStrictEqual(result, {
    landing: "queue_validated",
    health: "main_failed",
    mainCheck: "main_failed",
    mainCheckRun: { run: 63, attempt: 1 },
  });
});

function span(id: number, traceId: string, attributes: Record<string, string>) {
  return {
    traceId,
    attributes: Object.entries({
      "automation.run_id": String(id),
      "automation.run_attempt": "1",
      ...attributes,
    }).map(([key, stringValue]) => ({ key, value: { stringValue } })),
  };
}

test("collector reads parent attempts and restore evidence from correlated spans only", async () => {
  const traceId = "e41066931e85f0f5b09b3e379f12bda8";
  const review = span(REVIEW.id, traceId, {
    "automation.entity.kind": "pr",
    "automation.entity.id": "120",
    "automation.parent_run_id": String(CHECKS.id),
    "automation.parent_run_attempt": "1",
    "automation.origin_head_sha": HEAD,
  });
  const queue = span(QUEUE.id, "284c5cd161aa32de8aaca0f90597a079", {
    "automation.cache_restore_outcome": "miss",
  });
  const stale = span(QUEUE.id, "b".repeat(32), {
    "automation.run_attempt": "2",
    "automation.cache_restore_outcome": "exact",
  });
  const result = await collect([CHECKS, REVIEW, QUEUE], [], [queue, review, stale]);
  assert.partialDeepStrictEqual(result, {
    review: { run: REVIEW.id, attempt: 1, traceId, parentRun: { run: CHECKS.id, attempt: 1 } },
    cacheRestoreOutcome: "miss",
    gaps: ["recovery", "complete_job_cost"],
  });
});

test("an owner bypass and a missed schedule stay visible in the trace report", async () => {
  const bypass = await collect([QUEUE], [], [], { bypassedShas: new Set([SHA]) });
  assert.equal(bypass.health, "unverified");
  const missed = await collect([QUEUE], [], [], { cron: { expectedAt: "2026-12-28T00:48:00Z" } });
  assert.equal(missed.landing, "queue_validated");
  assert.equal(missed.health, "stale");
});

test("a different queue base or a later group cannot validate an older landing", async () => {
  for (const invalid of [
    { ...QUEUE, head_branch: "gh-readonly-queue/another/pr-120" },
    { ...QUEUE, updated_at: "2026-12-28T00:50:00Z" },
    { ...QUEUE, event: "workflow_dispatch" },
  ]) {
    assert.equal((await collect([invalid])).health, "unverified");
  }
});

import assert from "node:assert/strict";
import { test } from "node:test";

import { buildCycleReports } from "./cycle-reports.ts";
import { createGitHubEtagClient, createTelemetryCollector } from "./index.ts";
import { mainRun, runsResponse } from "./test-main-runs.ts";
import { buildTestZip } from "./test-zip.ts";

const MERGED_AT = "2026-12-28T00:41:26Z";
const AS_OF = "2026-12-28T01:00:00Z";
const SHA = "a".repeat(40);
const HEAD = "b".repeat(40);
const BASE = "c".repeat(40);
const CHECKS = mainRun(1001, "success", "2026-12-28T00:25:19Z", {
  head_sha: HEAD,
  head_branch: "work/feature-slice",
  event: "pull_request",
  run_attempt: 1,
});
const REVIEW = mainRun(1002, "success", "2026-12-28T00:31:38Z", {
  path: ".github/workflows/on-pull-request-review.yml",
  head_sha: BASE,
  event: "workflow_run",
  run_attempt: 1,
});
const QUEUE = mainRun(1003, "success", "2026-12-28T00:41:03Z", {
  head_sha: SHA,
  head_branch: `gh-readonly-queue/main/pr-120-${BASE}`,
  event: "merge_group",
  run_attempt: 1,
});

interface ArtifactFixture {
  readonly id: number;
  readonly workflowRunId?: number;
  readonly spans: readonly object[];
  readonly forgedWorkflowRunId?: number;
}

function toArtifactMeta(art: ArtifactFixture) {
  const base = {
    id: art.id,
    name: `automation-telemetry-work-${art.workflowRunId ?? 9999}-1`,
    expired: false,
  };
  return art.workflowRunId === undefined
    ? base
    : { ...base, workflow_run: { id: art.workflowRunId, run_attempt: 1 } };
}

function respondArtifactZip(pathname: string, byId: ReadonlyMap<number, ArtifactFixture>) {
  const zipMatch = /\/artifacts\/(\d+)\/zip$/u.exec(pathname);
  if (!zipMatch) return null;
  const art = byId.get(Number(zipMatch[1]));
  const content = JSON.stringify({
    ...(art?.forgedWorkflowRunId === undefined
      ? {}
      : { artifactWorkflowRunId: art.forgedWorkflowRunId }),
    resourceSpans: [{ scopeSpans: [{ spans: art?.spans ?? [] }] }],
  });
  return new Response(Buffer.from(buildTestZip([{ name: "otel.jsonl", content }])));
}

async function collect(
  runs: readonly object[],
  main: readonly object[] = [],
  artifacts: readonly ArtifactFixture[] = [],
  context?: Record<string, unknown>,
  options: { readonly failMainFetch?: boolean } = {},
) {
  const byId = new Map(artifacts.map((art) => [art.id, art]));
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
        return Response.json({ artifacts: artifacts.map(toArtifactMeta) });
      const zipResponse = respondArtifactZip(pathname, byId);
      if (zipResponse) return zipResponse;
      if (pathname.endsWith("/actions/runs")) return runsResponse(runs);
      if (pathname.endsWith("/pr-require-checks.yml/runs"))
        return options.failMainFetch
          ? new Response("unavailable", { status: 500 })
          : runsResponse(main);
      if (pathname.endsWith("/jobs")) return Response.json({ jobs: [] });
      throw new Error(`unexpected request ${pathname}`);
    },
  });
  const warnings: string[] = [];
  const records = await createTelemetryCollector({
    client,
    onWarning: (_, msg) => warnings.push(msg),
  }).collectCycle({
    targets: [{ owner: "acme", repo: "app", defaultBranch: "main" }],
    ...(context === undefined ? {} : { mainHealthByRepo: new Map([["acme/app", context]]) }),
    snapshots: [],
    observedAt: AS_OF,
  });
  if (!options.failMainFetch) assert.deepEqual(warnings, []);
  if (artifacts.length) assert.ok(records.some((row) => row.resourceSpans));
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
    repository: "acme/app",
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
    gaps: [
      "review",
      "automatic_parent_edge",
      "main_health_context",
      "recovery",
      "restore_outcome",
      "complete_job_cost",
    ],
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

test("collector reads parent attempts, main traces, and restore evidence only from each run's own artifact", async () => {
  const reviewTrace = "e41066931e85f0f5b09b3e379f12bda8";
  const queueTrace = "284c5cd161aa32de8aaca0f90597a079";
  const mainTrace = "994c5cd161aa32de8aaca0f90597a079";
  const mainRunCheck = mainRun(1004, "success", "2026-12-28T00:55:00Z", {
    head_sha: SHA,
    run_attempt: 1,
  });
  const review = span(REVIEW.id, reviewTrace, {
    "automation.entity.kind": "pr",
    "automation.entity.id": "120",
    "automation.parent_run_id": String(CHECKS.id),
    "automation.parent_run_attempt": "1",
    "automation.origin_head_sha": HEAD,
  });
  const queue = span(QUEUE.id, queueTrace, {
    "automation.cache_restore_outcome": "miss",
  });
  const stale = span(QUEUE.id, "b".repeat(32), {
    "automation.run_attempt": "2",
    "automation.cache_restore_outcome": "exact",
  });
  const mainSpan = span(mainRunCheck.id, mainTrace, {});
  const spoofed = span(QUEUE.id, "f".repeat(32), {
    "automation.cache_restore_outcome": "exact",
  });
  const result = await collect(
    [CHECKS, REVIEW, QUEUE],
    [mainRunCheck],
    [
      { id: 701, workflowRunId: REVIEW.id, spans: [review, spoofed] },
      { id: 702, workflowRunId: QUEUE.id, spans: [queue, stale] },
      { id: 703, workflowRunId: mainRunCheck.id, spans: [mainSpan] },
      { id: 704, spans: [spoofed], forgedWorkflowRunId: QUEUE.id },
    ],
    {
      tipSha: SHA,
      bypassedShas: new Set(),
      cron: { expectedAt: "2026-12-28T00:48:00Z", observedAt: "2026-12-28T00:50:00Z" },
    },
  );
  assert.partialDeepStrictEqual(result, {
    review: {
      run: REVIEW.id,
      attempt: 1,
      traceId: reviewTrace,
      parentRun: { run: CHECKS.id, attempt: 1 },
    },
    queue: { run: QUEUE.id, attempt: 1, traceId: queueTrace },
    mainCheckRun: { run: mainRunCheck.id, attempt: 1, traceId: mainTrace },
    cacheRestoreOutcome: "miss",
    gaps: ["recovery", "complete_job_cost"],
  });
});

test("incomplete main-branch coverage downgrades queue_validated to unverified and records a gap", async () => {
  const result = await collect([QUEUE], [], [], undefined, { failMainFetch: true });
  assert.equal(result.landing, "queue_validated");
  assert.equal(result.health, "unverified");
  assert.ok(result.gaps.includes("main_branch_ci_coverage"));
  assert.ok(result.gaps.includes("main_health_context"));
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

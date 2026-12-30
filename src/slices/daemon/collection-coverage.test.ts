import assert from "node:assert/strict";
import { test } from "node:test";

import type { CoverageGap } from "../../shared/types.ts";
import { computeFleetStatus } from "../status/index.ts";
import { startCollection } from "./collection-time.ts";
import {
  createGitHubEtagClient,
  createMonitorDaemon,
  fetchRepoSnapshot,
  mapWorkflowRunsToEvents,
} from "./index.ts";
import { fetchOpenIssueSignals } from "./issue-signals.ts";
import { createTelemetryCollector } from "./telemetry-collector.ts";
import { mergeAndDedupeRuns } from "./workflow-pages.ts";

const at = "2026-12-08T01:23:45Z";
const repo = { owner: "org", repo: "project" };
const more = { link: '<https://api.github.com/page2>; rel="next"' };
const complete = { hasNextPage: false };

interface SampleOptions {
  readonly count?: number;
  readonly checks?: number;
  readonly threads?: number;
  readonly duplicate?: boolean;
  readonly changed?: boolean;
  readonly reviews?: number;
  readonly partial?: boolean;
}

interface SamplePull {
  readonly number: number;
  readonly head: { readonly sha: string };
  readonly base: { readonly ref: string };
}

function samplePulls(count: number): readonly SamplePull[] {
  return Array.from({ length: Math.min(count, 50) }, (_, i) => ({
    number: i + 1,
    head: { sha: (i + 1).toString(16).padStart(40, "0") },
    base: { ref: "main" },
  }));
}

function graphqlResponse(query: string, pulls: readonly SamplePull[], options: SampleOptions) {
  const { count = 1, threads = 0, changed = false, reviews, partial = false } = options;
  if (query.includes("MonitorOpenReadyIssues")) {
    return Response.json({ data: { repository: { issues: { pageInfo: complete, nodes: [] } } } });
  }
  assert.match(query, /headRefOid/u);
  assert.match(query, /UPDATED_AT/u);
  const nodes = pulls
    .map((p) => ({
      number: p.number,
      headRefOid: changed ? "new" : p.head.sha,
      mergeable: "MERGEABLE",
      reviewDecision: "APPROVED",
      reviewThreads: {
        pageInfo: { hasNextPage: threads > 100 },
        nodes: Array.from({ length: Math.min(threads, 100) }, (_, i) => ({
          id: String(i),
          isResolved: true,
          isOutdated: false,
          path: "file.ts",
        })),
      },
    }))
    .reverse();
  return Response.json({
    data: {
      repository: {
        pullRequests: {
          pageInfo: { hasNextPage: count > 50 },
          nodes: reviews === undefined ? nodes : [],
        },
      },
    },
    ...(partial ? { errors: [{ message: "partial response" }] } : {}),
  });
}

function pullsResponse(
  route: string,
  pulls: readonly SamplePull[],
  { count = 1, duplicate = false }: SampleOptions,
) {
  assert.match(route, /sort=updated&direction=desc&per_page=50/u);
  return Response.json(duplicate ? [...pulls, ...pulls] : pulls, {
    headers: count > 50 ? more : {},
  });
}

function checkRunsResponse(checks: number) {
  return Response.json({
    total_count: checks,
    check_runs: Array.from({ length: Math.min(checks, 100) }, (_, i) => ({
      id: i + 1,
      name: i ? `Job ${i}` : "CI Status",
      status: "completed",
      conclusion: "success",
    })),
  });
}

function reviewsResponse(reviews: number) {
  return Response.json(
    Array.from({ length: Math.min(reviews, 100) }, (_, i) => ({
      user: { login: "user" },
      state: i ? "APPROVED" : "CHANGES_REQUESTED",
    })),
    { headers: reviews > 100 ? more : {} },
  );
}

async function sample(options: SampleOptions) {
  const pulls = samplePulls(options.count ?? 1);
  let reads = 0;
  const client = createGitHubEtagClient({
    token: "test",
    maxRetries: 0,
    fetchImpl: async (url, init) => {
      const route = String(url);
      if (route.endsWith("/graphql")) {
        const body = JSON.parse(String(init?.body)) as { readonly query: string };
        return graphqlResponse(body.query, pulls, options);
      }
      if (route.includes("pulls?")) return pullsResponse(route, pulls, options);
      if (route.includes("/check-runs?")) {
        reads++;
        return checkRunsResponse(options.checks ?? 1);
      }
      if (route.includes("/reviews?")) return reviewsResponse(options.reviews ?? 0);
      return Response.json({ mergeable: true });
    },
  });
  const snapshot = await fetchRepoSnapshot(client, repo, at);
  assert.equal(reads, pulls.length);
  return computeFleetStatus([snapshot]).repositories[0];
}

test("open PR order matches by identity and head and only a real next page is truncated", async () => {
  for (const count of [0, 49, 50, 51]) {
    const r = await sample({ count });
    assert.equal(r?.prCount, Math.min(count, 50));
    assert.equal(r?.readyCount, r?.prCount);
    assert.equal(!!r?.gaps?.length, count > 50);
  }
  const repeated = await sample({ count: 2, duplicate: true });
  assert.equal(repeated?.prCount, 2);
  assert.ok(repeated?.gaps?.some((g) => g.reason.includes("duplicate")));
  for (const r of [await sample({ changed: true }), await sample({ partial: true })]) {
    assert.equal(r?.readyCount, 0);
    assert.ok(r?.gaps?.length);
  }
});
test("incomplete check runs, review threads and REST-only reviews cannot establish readiness", async () => {
  for (const count of [99, 100, 101]) {
    for (const options of [{ checks: count }, { threads: count }]) {
      const r = await sample(options);
      assert.equal(r?.readyCount, count > 100 ? 0 : 1);
      assert.equal(r?.waitingCount, count > 100 ? 1 : 0);
      assert.equal(!!r?.gaps?.length, count > 100);
    }
    const fallback = await sample({ reviews: count });
    assert.equal(fallback?.readyCount, 0);
    assert.equal(
      fallback?.gaps?.some((g) => g.source === "Reviews"),
      count > 100,
    );
  }
});
test("incomplete fields and repeated cursors preserve verified distinct issues", async () => {
  let pages = 0;
  const client = createGitHubEtagClient({
    token: "test",
    fetchImpl: async (url) => {
      if (!String(url).endsWith("/graphql")) return Response.json([]);
      pages++;
      const ready = {
        number: 1,
        issueFieldValues: {
          pageInfo: complete,
          nodes: [{ name: "agent-ready", field: { name: "Work status" } }],
        },
      };
      return Response.json({
        data: {
          repository: {
            issues: {
              nodes: [
                ready,
                { number: 2 },
                { number: 3, issueFieldValues: { pageInfo: { hasNextPage: true }, nodes: [] } },
              ],
              pageInfo: { hasNextPage: true, endCursor: "a" },
            },
          },
        },
      });
    },
  });
  const snapshot = await fetchRepoSnapshot(client, repo, at);
  assert.equal(snapshot.openReadyIssues, 1);
  assert.equal(pages, 2);
  for (const reason of ["Duplicate", "cursor", "10 issue fields", "unavailable"])
    assert.ok(
      snapshot.gaps?.some((g) => g.reason.includes(reason)),
      reason,
    );
});
test("conditional reads keep next-page information with the body", async () => {
  let calls = 0;
  const client = createGitHubEtagClient({
    fetchImpl: async () =>
      ++calls === 1
        ? Response.json([], { headers: { ...more, etag: '"x"' } })
        : new Response(null, { status: 304 }),
  });
  const first = await client.getJson("/pulls");
  const second = await client.getJson("/pulls");
  assert.equal(first.hasNextPage, true);
  assert.equal(second.fromCache, true);
  assert.equal(second.hasNextPage, true);
});
test("the last successful snapshot remains dated during an outage and recovers", async () => {
  let fail = true;
  let n = Date.parse(at);
  const daemon = createMonitorDaemon({
    repos: [repo],
    token: null,
    nowMs: () => n,
    resolveGhqRoot: () => null,
    fetchRepo: async (r, observedAt) => {
      if (fail) throw new Error("offline");
      return { ...r, observedAt, prs: [] };
    },
  });
  const cold = await daemon.runCycle();
  assert.equal(cold.status.summary.repoCount, 0);
  assert.equal(cold.collector.lastSuccessAt, undefined);
  fail = false;
  const first = await daemon.runCycle();
  n += 60000;
  fail = true;
  const stale = await daemon.runCycle();
  assert.equal(stale.status.repositories[0]?.stale, true);
  assert.equal(stale.status.repositories[0]?.lastSuccessAt, first.status.observedAt);
  assert.equal(stale.collector.lastSuccessAt, first.collector.completedAt);
  assert.equal(stale.collector.lastCycleAt, stale.collector.completedAt);
  assert.notEqual(stale.collector.completedAt, first.collector.completedAt);
  fail = false;
  const recovered = await daemon.runCycle();
  assert.ok(!recovered.status.repositories[0]?.stale);
  assert.ok(recovered.collector.durationsMs);
  assert.equal(recovered.collector.lastSuccessAt, recovered.collector.completedAt);
  assert.equal(recovered.collector.lastCycleAt, recovered.collector.completedAt);
  daemon.stop();
});

test("fleet collector.lastCycleAt advances independently when one repo succeeds and another fails", async () => {
  let n = Date.parse(at);
  const daemon = createMonitorDaemon({
    repos: [
      { owner: "org", repo: "healthy" },
      { owner: "org", repo: "broken" },
    ],
    token: null,
    nowMs: () => n,
    resolveGhqRoot: () => null,
    fetchRepo: async (r, observedAt) => {
      if (r.repo === "broken") throw new Error("repo down");
      return { ...r, observedAt, prs: [] };
    },
  });
  const c1 = await daemon.runCycle();
  assert.equal(c1.collector.lastCycleAt, c1.collector.completedAt);
  assert.equal(c1.collector.lastSuccessAt, undefined);
  const healthy1 = c1.status.repositories.find((r) => r.repository === "org/healthy");
  assert.equal(healthy1?.lastSuccessAt, c1.status.observedAt);

  n += 60_000;
  const c2 = await daemon.runCycle();
  assert.equal(c2.collector.lastCycleAt, c2.collector.completedAt);
  assert.notEqual(c2.collector.lastCycleAt, c1.collector.lastCycleAt);
  assert.equal(c2.collector.lastSuccessAt, undefined);
  daemon.stop();
});
test("hosted work uses the latest attempt and never duplicates richer evidence", () => {
  const run = {
    id: 7,
    run_attempt: 1,
    path: ".github/workflows/implement-work-item.yml",
    status: "completed",
    conclusion: "failure",
    created_at: "2026-12-08T01:20:00Z",
    run_started_at: "2026-12-08T01:21:00Z",
    updated_at: at,
  };
  const retry = { ...run, run_attempt: 2, conclusion: "success" };
  const data = mergeAndDedupeRuns([[run], [retry, run]]);
  assert.deepEqual(data, [retry]);
  const events = mapWorkflowRunsToEvents({
    runs: data,
    repoKey: "org/project",
    artifactSpanRunIds: new Set(),
    artifactLaneOutcomeRunIds: new Set(),
    observedAt: at,
  });
  assert.equal(events.filter((e) => e.kind === "workflow-run" && e.stage === "work").length, 1);
  const richer = mapWorkflowRunsToEvents({
    runs: data,
    repoKey: "org/project",
    artifactSpanRunIds: new Set(["7"]),
    artifactLaneOutcomeRunIds: new Set(["7"]),
    observedAt: at,
  });
  assert.deepEqual(
    richer.map((e) => e.kind),
    [],
  );
});

test("identical outcomes count once and separate attempts and legs survive", async () => {
  const collector = createTelemetryCollector({ client: createGitHubEtagClient() });
  const e = {
    kind: "lane-outcome",
    repository: "org/project",
    lane: "work",
    spanId: "a",
    runId: 1,
    runAttempt: 1,
    legId: "first",
    costUsd: 0.5,
  };
  const records = await collector.collectCycle({
    targets: [],
    snapshots: [],
    observedAt: at,
    fileEvents: [e, { ...e }, { ...e, runAttempt: 2 }, { ...e, legId: "second" }],
  });
  assert.equal(records.length, 3);
});

test("startCollection ignores main-branch-ci-coverage for latestEventAt and avoids mutating caller limits array", () => {
  const tracker = startCollection("2026-12-16T10:00:00Z");
  const limits = [
    { repository: "z/repo", message: "limit z" },
    { repository: "a/repo", message: "limit a" },
  ];
  const meta = tracker.finish({
    completedAt: "2026-12-16T10:00:05Z",
    lastSuccessAt: "2026-12-16T10:00:05Z",
    sinceCutoffMs: null,
    cacheEntries: 0,
    limits,
    records: [
      { kind: "lane-outcome", recordedAt: "2026-12-10T08:00:00Z" },
      { kind: "main-branch-ci-coverage", recordedAt: "2026-12-16T10:00:00Z" },
    ],
  });
  assert.equal(meta.latestEventAt, "2026-12-10T08:00:00.000Z");
  assert.deepEqual(
    limits.map((l) => l.repository),
    ["z/repo", "a/repo"],
  );
  assert.deepEqual(
    meta.historyLimits?.map((l) => l.repository),
    ["a/repo", "z/repo"],
  );
});

test("attempt-1 artifact failure never masks successful attempt-2 fallback outcome or synthetic trace span", async () => {
  const { buildAutomationSpanAttributes, buildOtlpSpanRecord, deriveTraceContext } = await import(
    "../../shared/contracts/index.ts"
  );
  const { queryTraces } = await import("../trace/index.ts");
  const { buildTestZip } = await import("./test-zip.ts");
  const { createGitHubEtagClient, createTelemetryCollector } = await import("./index.ts");

  const attempt1Ctx = deriveTraceContext({ stage: "work", runId: "500", runAttempt: 1 });
  const attempt1Span = buildOtlpSpanRecord({
    traceparent: attempt1Ctx.traceparent,
    spanName: "work-implementation (acme/app)",
    startTimeUnixNano: String(BigInt(Date.parse("2026-12-09T10:00:00Z")) * 1_000_000n),
    endTimeUnixNano: String(BigInt(Date.parse("2026-12-09T10:01:00Z")) * 1_000_000n),
    statusCode: "ERROR",
    attributes: {
      ...buildAutomationSpanAttributes({
        capability: "work-implementation",
        stage: "work",
        harness: "claude-code",
        provider: "anthropic",
        workType: "coding",
        routingEnforcement: "catalog-enforced",
        stopReason: "unknown-error",
        status: "fail",
        runId: "500",
        model: "claude-sonnet-4-6",
        turnsUsed: 2,
        durationMs: 60_000,
        inputTokens: 1000,
        outputTokens: 200,
      }),
      "automation.entity.kind": "pr",
      "automation.entity.id": "99",
    },
  });
  const attempt1Outcome = {
    v: 1,
    kind: "lane-outcome",
    lane: "work-implementation",
    stage: "work",
    outcome: "failure",
    repository: "acme/app",
    runId: 500,
    runAttempt: 1,
    traceId: attempt1Ctx.traceId,
    spanId: attempt1Ctx.spanId,
    recordedAt: "2026-12-09T10:01:00Z",
  };
  const attempt1Zip = buildTestZip([
    {
      name: "telemetry.jsonl",
      content: `${JSON.stringify(attempt1Span)}\n${JSON.stringify(attempt1Outcome)}\n`,
      method: 8,
    },
  ]);

  const collector = createTelemetryCollector({
    client: createGitHubEtagClient({
      token: "ghs_attempt_scope_test",
      fetchImpl: async (url) => {
        const target = String(url);
        if (target.includes("/actions/runs")) {
          return Response.json({
            workflow_runs: [
              {
                id: 500,
                run_attempt: 2,
                path: ".github/workflows/implement-work-item.yml",
                status: "completed",
                conclusion: "success",
                event: "workflow_dispatch",
                run_started_at: "2026-12-09T10:05:00Z",
                updated_at: "2026-12-09T10:06:00Z",
                pull_requests: [{ number: 99 }],
              },
            ],
          });
        }
        if (target.includes("/actions/artifacts?")) {
          return Response.json({
            artifacts: [
              {
                id: 9501,
                name: "automation-telemetry-work-500-1",
                expired: false,
                workflow_run: { id: 500, run_attempt: 1 },
              },
            ],
          });
        }
        if (target.endsWith("/actions/artifacts/9501/zip")) {
          return new Response(Buffer.from(attempt1Zip), { status: 200 });
        }
        if (target.includes("/pulls?state=closed")) {
          return Response.json([]);
        }
        return Response.json({});
      },
    }),
  });

  const records = await collector.collectCycle({
    targets: [{ owner: "acme", repo: "app", defaultBranch: "main" }],
    snapshots: [],
    observedAt: "2026-12-09T10:10:00Z",
  });

  const attempt2Outcome = records.find(
    (r) =>
      r.kind === "workflow-run" && r.runId === 500 && r.runAttempt === 2 && r.outcome === "success",
  );
  assert.ok(attempt2Outcome, "attempt 2 workflow-run must not be suppressed by attempt 1 artifact");

  const traceReport = queryTraces(records, { observedAt: "2026-12-09T10:10:00Z" });
  const allSpans = traceReport.traces.flatMap((t) => t.spans);
  assert.ok(
    allSpans.some((s) => s.stage === "work" && s.status === "success"),
    "attempt 2 synthetic span must not be suppressed by attempt 1 artifact span",
  );
});

test("enrichArtifactRecordsWithRunTiming matches runAttempt and never applies attempt-2 durations to attempt-1 artifacts", async () => {
  const { buildAutomationSpanAttributes, buildOtlpSpanRecord, deriveTraceContext } = await import(
    "../../shared/contracts/index.ts"
  );
  const { collectPositiveRunTimings, enrichArtifactRecordsWithRunTiming } = await import(
    "./index.ts"
  );

  const runAttempt2 = {
    id: 600,
    run_attempt: 2,
    status: "completed",
    conclusion: "success",
    created_at: "2026-12-09T11:00:00Z",
    run_started_at: "2026-12-09T11:00:00Z",
    updated_at: "2026-12-09T12:00:00Z",
  };
  const timingsOnlyAttempt2 = collectPositiveRunTimings([runAttempt2]);

  const ctx1 = deriveTraceContext({ stage: "work", runId: "600", runAttempt: 1 });
  const zeroNs = String(BigInt(Date.parse("2026-12-09T10:00:00Z")) * 1_000_000n);
  const attempt1Otlp = buildOtlpSpanRecord({
    traceparent: ctx1.traceparent,
    spanName: "automation.work",
    startTimeUnixNano: zeroNs,
    endTimeUnixNano: zeroNs,
    statusCode: "ERROR",
    attributes: buildAutomationSpanAttributes({
      capability: "work-implementation",
      stage: "work",
      harness: "claude-code",
      provider: "anthropic",
      workType: "coding",
      routingEnforcement: "catalog-enforced",
      stopReason: "unknown-error",
      status: "fail",
      runId: "600",
      model: "claude-sonnet-4-6",
      turnsUsed: 1,
      durationMs: 0,
      inputTokens: 100,
      outputTokens: 50,
    }),
  });
  const attempt1Outcome = {
    v: 1,
    kind: "lane-outcome",
    lane: "work-implementation",
    stage: "work",
    outcome: "failure",
    repository: "acme/app",
    runId: 600,
    runAttempt: 1,
    durationMs: 0,
    recordedAt: "2026-12-09T10:00:00Z",
  };

  const untouched = enrichArtifactRecordsWithRunTiming(
    [attempt1Otlp as unknown as Record<string, unknown>, attempt1Outcome],
    timingsOnlyAttempt2,
  );
  assert.equal(untouched[1]?.durationMs, 0);
  const untouchedSpan = (
    untouched[0]?.resourceSpans as Array<{
      readonly scopeSpans: Array<{
        readonly spans: Array<{
          readonly startTimeUnixNano: string;
          readonly endTimeUnixNano: string;
        }>;
      }>;
    }>
  )?.[0]?.scopeSpans?.[0]?.spans?.[0];
  assert.equal(untouchedSpan?.startTimeUnixNano, zeroNs);
  assert.equal(untouchedSpan?.endTimeUnixNano, zeroNs);

  const runAttempt1 = {
    id: 600,
    run_attempt: 1,
    status: "completed",
    conclusion: "failure",
    created_at: "2026-12-09T10:00:00Z",
    run_started_at: "2026-12-09T10:00:00Z",
    updated_at: "2026-12-09T10:01:30Z",
  };
  const bothTimings = collectPositiveRunTimings([runAttempt1, runAttempt2]);
  const matched = enrichArtifactRecordsWithRunTiming([attempt1Outcome], bothTimings);
  assert.equal(matched[0]?.durationMs, 90_000, "attempt 1 takes only the timing of attempt 1");
});

for (const readBefore of [true, false]) {
  test(`a repository that could not be read stays marked while events refresh others, until it is read (${readBefore ? "read" : "never read"} before)`, async () => {
    let down = !readBefore;
    const daemon = createMonitorDaemon({
      repos: [
        { owner: "org", repo: "a" },
        { owner: "org", repo: "b" },
      ],
      token: null,
      nowMs: () => Date.parse(at),
      resolveGhqRoot: () => null,
      fetchRepo: async (r, observedAt) => {
        if (down && r.repo === "b") throw new Error("offline");
        return { ...r, observedAt, prs: [] };
      },
    });
    const refresh = async (repository: string) => {
      daemon.triggerRepoRefresh(repository);
      const state = await daemon.runCycle();
      return {
        stale: state.status.repositories.find((r) => r.repository === "org/b")?.stale ?? false,
        errors: state.errors.map((e) => `${e.repository}: ${e.message}`),
      };
    };
    await daemon.runCycle();
    down = true;
    await daemon.runCycle();

    assert.deepEqual(await refresh("org/a"), { stale: readBefore, errors: ["org/b: offline"] });
    down = false;
    assert.deepEqual(await refresh("org/b"), { stale: false, errors: [] });
    assert.deepEqual(await refresh("org/a"), { stale: false, errors: [] });
    daemon.stop();
  });
}

test("the error of the last repository goes away when discovery no longer lists it", async () => {
  let archived = false;
  const daemon = createMonitorDaemon({
    repos: [],
    org: "org",
    token: "tok",
    discoveryIntervalCycles: 1,
    nowMs: () => Date.parse(at),
    resolveGhqRoot: () => null,
    fetchImpl: async (input) => {
      const url = String(input);
      if (url.includes("/orgs/org/repos")) {
        return Response.json([{ name: "a", owner: { login: "org" }, archived }]);
      }
      return url.endsWith("/repos/org/a/contents/automation.json")
        ? Response.json({ encoding: "base64", content: btoa('{"schemaVersion":1}') })
        : new Response("not found", { status: 404 });
    },
    fetchRepo: async () => {
      throw new Error("offline");
    },
  });
  const readErrors = async () =>
    (await daemon.runCycle()).errors.filter((e) => e.message === "offline").length;

  assert.equal(await readErrors(), 1);
  archived = true;
  assert.equal(await readErrors(), 0);
  daemon.stop();
});

test("a failed read of a changed issue list shows a gap until the list is read", async () => {
  let version = 1;
  let down = false;
  const ready = (number: number) => ({
    number,
    issueFieldValues: {
      pageInfo: complete,
      nodes: [{ name: "agent-ready", field: { name: "Work status" } }],
    },
  });
  const client = createGitHubEtagClient({
    token: "tok",
    fetchImpl: async (input, init) => {
      if (String(input).includes("/issues?")) {
        const etag = `"${version}"`;
        const unchanged = new Headers(init?.headers).get("if-none-match") === etag;
        return new Response(unchanged ? null : "[]", {
          status: unchanged ? 304 : 200,
          headers: { etag },
        });
      }
      if (down) return new Response("unavailable", { status: 400 });
      const nodes = Array.from({ length: version }, (_, i) => ready(i + 1));
      return Response.json({ data: { repository: { issues: { pageInfo: complete, nodes } } } });
    },
  });
  const read = async () => {
    const gaps: CoverageGap[] = [];
    const signals = await fetchOpenIssueSignals(client, "org", "project", gaps);
    return { count: signals.openReadyIssues, gap: gaps.some((g) => g.source === "Issues") };
  };
  assert.deepEqual(await read(), { count: 1, gap: false });

  version = 2;
  down = true;
  assert.deepEqual(await read(), { count: 0, gap: true });
  assert.deepEqual(await read(), { count: 0, gap: true }, "unread list keeps the gap");

  down = false;
  for (let cycle = 0; cycle < 12; cycle += 1) {
    assert.deepEqual(await read(), { count: 2, gap: false });
  }
});

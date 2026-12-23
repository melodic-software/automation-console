import assert from "node:assert/strict";
import { test } from "node:test";

import type { CoverageGap } from "../../shared/types.ts";
import { extractCommitRollupSignals, mergeCommitStatusChecks } from "./commit-status-contexts.ts";
import type { GitHubEtagClient } from "./github-etag-client.ts";
import { createGitHubEtagClient, fetchRepoSnapshot } from "./index.ts";
import {
  fetchGatedOpenPrsGraphql,
  fetchPaginatedCheckRuns,
  fetchPaginatedOpenPulls,
} from "./pr-fetch-helpers.ts";

function buildGqlPrPageResponse(isP2: boolean): Response {
  const list = isP2 ? [51, 52] : Array.from({ length: 50 }, (_, i) => i + 1);
  return new Response(
    JSON.stringify({
      data: {
        repository: {
          pullRequests: {
            pageInfo: isP2
              ? { hasNextPage: false, endCursor: null }
              : { hasNextPage: true, endCursor: "pr-cursor-2" },
            nodes: list.map((n) => ({
              number: n,
              headRefOid: `sha-${n}`.padEnd(40, "0"),
              mergeable: "MERGEABLE",
              reviewDecision: "APPROVED",
              commits: {
                nodes: [
                  {
                    commit: {
                      oid: `sha-${n}`.padEnd(40, "0"),
                      statusCheckRollup: {
                        state: "SUCCESS",
                        contexts: { pageInfo: { hasNextPage: false }, nodes: [] },
                      },
                    },
                  },
                ],
              },
              reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [] },
            })),
          },
        },
      },
    }),
    { status: 200 },
  );
}

interface D8SnapshotState {
  cycle: number;
  graphqlPrCalls: number;
  graphqlIssueCalls: number;
  activeChecks: number;
  peakActiveChecks: number;
}

function makeD8Pr(n: number) {
  return {
    number: n,
    draft: false,
    head: { sha: `sha-${n}`.padEnd(40, "0") },
    base: { ref: "main" },
    created_at: "2026-12-20T01:00:00Z",
    updated_at: "2026-12-20T02:00:00Z",
  };
}

function handleD8PullsRoute(target: string, headers: Headers, cycle: number): Response {
  const ifNoneMatch = headers.get("if-none-match");
  if (cycle === 2 && ifNoneMatch) {
    return new Response(null, { status: 304, headers: { etag: ifNoneMatch } });
  }
  if (target.includes("&page=2")) {
    return new Response(JSON.stringify([makeD8Pr(51), makeD8Pr(52)]), {
      status: 200,
      headers: { etag: '"pulls-p2"' },
    });
  }
  return new Response(JSON.stringify(Array.from({ length: 50 }, (_, i) => makeD8Pr(i + 1))), {
    status: 200,
    headers: {
      etag: '"pulls-p1"',
      link: '<https://api.github.com/repos/acme/big/pulls?state=open&page=2>; rel="next"',
    },
  });
}

function handleD8IssuesRoute(headers: Headers, cycle: number): Response {
  if (cycle === 2 && headers.get("if-none-match") === '"issues-p1"') {
    return new Response(null, { status: 304, headers: { etag: '"issues-p1"' } });
  }
  return new Response(JSON.stringify([{ number: 1 }]), {
    status: 200,
    headers: { etag: '"issues-p1"' },
  });
}

async function handleD8CheckRunsRoute(target: string, state: D8SnapshotState): Promise<Response> {
  state.activeChecks += 1;
  state.peakActiveChecks = Math.max(state.peakActiveChecks, state.activeChecks);
  await new Promise((r) => setTimeout(r, 5));
  state.activeChecks -= 1;
  return new Response(
    JSON.stringify({
      total_count: 1,
      check_runs: [{ name: "CI", status: "completed", conclusion: "success" }],
    }),
    { status: 200, headers: { etag: `"cr-${target}"` } },
  );
}

function handleD8GraphqlRoute(init: RequestInit | undefined, state: D8SnapshotState): Response {
  const body = JSON.parse(String(init?.body ?? "{}")) as {
    query?: string;
    variables?: { endCursor?: string | null };
  };
  if (body.query?.includes("MonitorOpenPrs")) {
    state.graphqlPrCalls += 1;
    return buildGqlPrPageResponse(body.variables?.endCursor === "pr-cursor-2");
  }
  state.graphqlIssueCalls += 1;
  return new Response(
    JSON.stringify({
      data: {
        repository: {
          issues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
        },
      },
    }),
    { status: 200 },
  );
}

function buildD8SnapshotClient(state: D8SnapshotState) {
  return createGitHubEtagClient({
    token: "ghs_d8_snapshot",
    fetchImpl: async (url, init) => {
      const target = String(url);
      const headers = new Headers(init?.headers);
      if (target.includes("/pulls?state=open")) {
        return handleD8PullsRoute(target, headers, state.cycle);
      }
      if (target.includes("/issues?state=all") && target.includes("per_page=1")) {
        return handleD8IssuesRoute(headers, state.cycle);
      }
      if (target.includes("/check-runs?")) {
        return handleD8CheckRunsRoute(target, state);
      }
      if (target.endsWith("/graphql")) {
        return handleD8GraphqlRoute(init, state);
      }
      return new Response(JSON.stringify([]), { status: 200 });
    },
  });
}

test("fetchRepoSnapshot gates GraphQL on 304, uses conwipHighWater, paginates >50 PRs, and parallelizes per-PR check fetches", async () => {
  const state = {
    cycle: 1,
    graphqlPrCalls: 0,
    graphqlIssueCalls: 0,
    activeChecks: 0,
    peakActiveChecks: 0,
  };
  const client = buildD8SnapshotClient(state);

  const convention = {
    repository: "acme/big",
    hasAutomationConfig: true,
    configValid: true,
    configError: null,
    enabledStages: ["work"],
    disabledStages: [],
    conwipEnabled: true,
    conwipLowWater: 2,
    conwipHighWater: 12,
    defaultAdapter: "claude-code",
    configuredReviewers: [],
    executionMode: "live",
    runnerDefault: "ubuntu-24.04",
  };

  const snap1 = await fetchRepoSnapshot(
    client,
    { owner: "acme", repo: "big" },
    "2026-12-20T04:00:00Z",
    convention,
  );
  assert.equal(snap1.prs.length, 52, "must paginate open PRs past 50");
  assert.equal(snap1.maxConcurrent, 12, "must read maxConcurrent from convention.conwipHighWater");
  assert.equal(snap1.defaultLimit, undefined);
  assert.ok(
    state.peakActiveChecks > 1,
    `expected parallel check-runs fetches, saw peak=${state.peakActiveChecks}`,
  );
  const prGqlAfterC1 = state.graphqlPrCalls;
  const issueGqlAfterC1 = state.graphqlIssueCalls;

  state.cycle = 2;
  const snap2 = await fetchRepoSnapshot(
    client,
    { owner: "acme", repo: "big" },
    "2026-12-20T04:05:00Z",
    convention,
  );
  assert.equal(snap2.prs.length, 52);
  assert.equal(
    state.graphqlPrCalls,
    prGqlAfterC1,
    "MonitorOpenPrs GraphQL must be skipped on REST 304",
  );
  assert.equal(
    state.graphqlIssueCalls,
    issueGqlAfterC1,
    "MonitorOpenReadyIssues GraphQL must be skipped on REST 304",
  );
});

function createFakePrHelperClient(handlers: {
  getJson: GitHubEtagClient["getJson"];
  postGraphql: GitHubEtagClient["postGraphql"];
}): GitHubEtagClient {
  return {
    hasToken: true,
    getJson: handlers.getJson,
    postGraphql: handlers.postGraphql,
    getBudgetState: () => ({
      requestsSent: 0,
      notModifiedHits: 0,
      remaining: 5000,
      limit: 5000,
      resetAtIso: null,
      peakUtilizationRatio: 0,
    }),
  };
}

test("pr-fetch-helpers covers multi-page REST/GraphQL, 304 cache hits, 6-cycle refresh, mismatch and error cache invalidation, and check-run page caps", async () => {
  let gqlCalls = 0;
  let gqlMode: "normal" | "mismatch" | "error" = "normal";
  const client = createFakePrHelperClient({
    getJson: async <T>(routePath: string) => {
      if (routePath.includes("/pulls?")) {
        const isP2 = routePath.includes("&page=2");
        const list = isP2
          ? [{ number: 51, head: { sha: "sha-51" } }]
          : Array.from({ length: 50 }, (_, i) => ({
              number: i + 1,
              head: { sha: `sha-${i + 1}` },
            }));
        return { data: list as T, hasNextPage: !isP2, fromCache: false, status: 200 };
      }
      if (routePath.includes("/check-runs?")) {
        const page = Number(
          new URL(`https://api.github.com${routePath}`).searchParams.get("page") ?? "1",
        );
        return {
          data: {
            total_count: 350,
            check_runs: Array.from({ length: 100 }, (_, i) => ({
              id: page * 1000 + i,
              name: `chk-${page}-${i}`,
            })),
          } as T,
          hasNextPage: true,
          fromCache: false,
          status: 200,
        };
      }
      return { data: [] as T, hasNextPage: false, fromCache: false, status: 200 };
    },
    postGraphql: async <T>(_query: string, vars: Record<string, unknown>) => {
      gqlCalls += 1;
      if (gqlMode === "error") throw new Error("transient graphql failure");
      if (gqlMode === "mismatch") {
        return {
          repository: {
            pullRequests: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [{ number: 999, headRefOid: "sha-999" }],
            },
          },
        } as T;
      }
      const isP2 = vars.endCursor === "cursor-p2";
      const nums = isP2 ? [51] : Array.from({ length: 50 }, (_, i) => i + 1);
      return {
        repository: {
          pullRequests: {
            pageInfo: isP2
              ? { hasNextPage: false, endCursor: null }
              : { hasNextPage: true, endCursor: "cursor-p2" },
            nodes: nums.map((n) => ({ number: n, headRefOid: `sha-${n}` })),
          },
        },
      } as T;
    },
  });

  const restGaps: CoverageGap[] = [];
  const rest = await fetchPaginatedOpenPulls(client, "acme", "repo", restGaps);
  assert.equal(rest.pulls.length, 51);
  assert.equal(restGaps.length, 0);

  const initial = await fetchGatedOpenPrsGraphql({
    client,
    owner: "acme",
    repo: "repo",
    rawPulls: rest.pulls,
    allPullsFromCache: false,
    gaps: [],
  });
  assert.equal(initial.size, 51);
  assert.equal(gqlCalls, 2);

  for (let i = 0; i < 6; i += 1) {
    const cached = await fetchGatedOpenPrsGraphql({
      client,
      owner: "acme",
      repo: "repo",
      rawPulls: rest.pulls,
      allPullsFromCache: true,
      gaps: [],
    });
    assert.equal(cached.size, 51);
  }
  assert.equal(gqlCalls, 2, "6 cached 304 cycles must skip GraphQL");

  await fetchGatedOpenPrsGraphql({
    client,
    owner: "acme",
    repo: "repo",
    rawPulls: rest.pulls,
    allPullsFromCache: true,
    gaps: [],
  });
  assert.equal(gqlCalls, 4, "7th cycle must force a GraphQL refresh");

  gqlMode = "mismatch";
  const mismatchGaps: CoverageGap[] = [];
  await fetchGatedOpenPrsGraphql({
    client,
    owner: "acme",
    repo: "repo",
    rawPulls: rest.pulls,
    allPullsFromCache: false,
    gaps: mismatchGaps,
  });
  assert.ok(mismatchGaps.some((g) => g.reason.includes("PR lists changed")));

  gqlMode = "normal";
  await fetchGatedOpenPrsGraphql({
    client,
    owner: "acme",
    repo: "repo",
    rawPulls: rest.pulls,
    allPullsFromCache: true,
    gaps: [],
  });
  assert.equal(gqlCalls, 7, "mismatch must invalidate cache so next 304 refreshes GraphQL");

  gqlMode = "error";
  await fetchGatedOpenPrsGraphql({
    client,
    owner: "acme",
    repo: "repo",
    rawPulls: rest.pulls,
    allPullsFromCache: false,
    gaps: [],
  });

  gqlMode = "normal";
  await fetchGatedOpenPrsGraphql({
    client,
    owner: "acme",
    repo: "repo",
    rawPulls: rest.pulls,
    allPullsFromCache: true,
    gaps: [],
  });
  assert.equal(gqlCalls, 10, "GraphQL error must invalidate cache so next 304 refreshes GraphQL");

  const incompleteReasons: string[] = [];
  const checkRuns = await fetchPaginatedCheckRuns(client, "acme", "repo", "sha-1", (r) =>
    incompleteReasons.push(r),
  );
  assert.equal(checkRuns.length, 300);
  assert.equal(incompleteReasons.length, 1);
  assert.match(incompleteReasons[0] ?? "", /300 check runs/u);
});

test("mergeCommitStatusChecks adds a rollup check only when the read checks do not explain the state", async () => {
  const client = createGitHubEtagClient({ token: "tok" });
  const success = { name: "ci", status: "COMPLETED", conclusion: "SUCCESS" };
  const pending = { name: "ci", status: "IN_PROGRESS", conclusion: null };
  const failure = { name: "ci", status: "COMPLETED", conclusion: "FAILURE" };
  const addedFor = async (state: string, existing?: typeof success | typeof pending) => {
    const commits = {
      nodes: [{ commit: { oid: "abc", statusCheckRollup: { state, contexts: { nodes: [] } } } }],
    };
    const existingChecks = existing ? [existing] : [];
    const merged = await mergeCommitStatusChecks({
      client,
      owner: "acme",
      repo: "app",
      sha: "abc",
      existingChecks,
      rollupSignals: extractCommitRollupSignals({ commits }, "abc"),
      onIncompleteChecks: () => {},
    });
    return merged.slice(existingChecks.length);
  };
  const rollup = (status: string, conclusion: string | null) => [
    { name: "commit-status-rollup", status, conclusion },
  ];

  assert.deepEqual(await addedFor("FAILURE", success), rollup("COMPLETED", "FAILURE"));
  assert.deepEqual(await addedFor("ERROR", pending), rollup("COMPLETED", "FAILURE"));
  assert.deepEqual(await addedFor("FAILURE", failure), []);
  assert.deepEqual(await addedFor("PENDING", success), rollup("IN_PROGRESS", null));
  assert.deepEqual(await addedFor("EXPECTED", success), rollup("IN_PROGRESS", null));
  assert.deepEqual(await addedFor("PENDING", pending), []);
  assert.deepEqual(await addedFor("PENDING", failure), []);
  assert.deepEqual(await addedFor("SUCCESS"), rollup("COMPLETED", "SUCCESS"));
  assert.deepEqual(await addedFor("SUCCESS", success), []);
  assert.deepEqual(await addedFor("UNKNOWN"), []);
});

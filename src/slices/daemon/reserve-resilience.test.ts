import assert from "node:assert/strict";
import { test } from "node:test";

import { mergeCommitStatusChecks } from "./commit-status-contexts.ts";
import { createHostSystemdCollector, fetchOpenIssueSignals } from "./index.ts";
import { fetchGatedOpenPrsGraphql } from "./pr-fetch-helpers.ts";

test("fetchOpenIssueSignals carries forward cached counts on GraphQL reserve and refreshes immediately upon recovery", async () => {
  let graphqlCalls = 0;
  let reserveBreached = false;
  let restFromCache = false;
  const warnings: string[] = [];

  const mockClient = {
    hasToken: true,
    async getJson() {
      return { data: [], fromCache: restFromCache, status: restFromCache ? 304 : 200 };
    },
    async postGraphql() {
      graphqlCalls += 1;
      if (reserveBreached) {
        throw new Error(
          "GitHub API budget reserve: 1900 of 5000 graphql requests left, below the reserve of 2000.",
        );
      }
      return {
        repository: {
          issues: {
            pageInfo: { hasNextPage: false, endCursor: null },
            nodes: [
              {
                number: 10,
                title: "Agent ready task",
                url: "https://github.com/acme/web/issues/10",
                createdAt: "2026-12-24T00:00:00Z",
                updatedAt: "2026-12-24T01:00:00Z",
                body: "",
                author: { __typename: "User", login: "octocat" },
                labels: { nodes: [] },
                issueFieldValues: {
                  pageInfo: { hasNextPage: false },
                  nodes: [{ name: "Agent Ready", field: { name: "Work status" } }],
                },
              },
            ],
          },
        },
      };
    },
    getBudgetState: () => ({
      requestsSent: graphqlCalls,
      notModifiedHits: 0,
      remaining: reserveBreached ? 1900 : 4000,
      limit: 5000,
      resetAtIso: "2026-12-24T10:00:00Z",
      peakUtilizationRatio: 0.2,
    }),
    getReserveBreach: () =>
      reserveBreached
        ? {
            pool: "graphql" as const,
            remaining: 1900,
            limit: 5000,
            reserve: 2000,
            resetAtIso: "2026-12-24T10:00:00Z",
          }
        : null,
  };

  const gaps1: { source: string; reason: string }[] = [];
  const first = await fetchOpenIssueSignals(mockClient as never, "acme", "web", gaps1, {
    onWarning: (m) => warnings.push(m),
  });
  assert.equal(first.openReadyIssues, 1);
  assert.equal(gaps1.length, 0);
  assert.equal(warnings.length, 0);

  reserveBreached = true;
  const gaps2: { source: string; reason: string }[] = [];
  const second = await fetchOpenIssueSignals(mockClient as never, "acme", "web", gaps2, {
    onWarning: (m) => warnings.push(m),
  });
  assert.equal(second.openReadyIssues, 1);
  assert.equal(warnings.length, 0);
  assert.equal(graphqlCalls, 1);
  assert.ok(gaps2.some((g) => /budget reserve/iu.test(g.reason)));

  reserveBreached = false;
  restFromCache = true;
  const gaps3: { source: string; reason: string }[] = [];
  const third = await fetchOpenIssueSignals(mockClient as never, "acme", "web", gaps3, {
    onWarning: (m) => warnings.push(m),
  });
  assert.equal(third.openReadyIssues, 1);
  assert.equal(graphqlCalls, 2);
  assert.equal(gaps3.length, 0);
});

test("fetchGatedOpenPrsGraphql carries forward on pre-check and mid-pagination reserve, then refreshes on recovery", async () => {
  let graphqlCalls = 0;
  let reserveBreached = false;
  let throwReserveMidPage = false;
  let reviewDecision = "APPROVED";

  const rawPulls = [{ number: 5, head: { sha: "abc123" } }];
  const mockClient = {
    hasToken: true,
    async postGraphql() {
      graphqlCalls += 1;
      if (throwReserveMidPage) {
        throw new Error(
          "GitHub API budget reserve: 1950 of 5000 graphql requests left, below the reserve of 2000.",
        );
      }
      return {
        repository: {
          pullRequests: {
            pageInfo: { hasNextPage: false, endCursor: null },
            nodes: [
              {
                number: 5,
                headRefOid: "abc123",
                reviewDecision,
              },
            ],
          },
        },
      };
    },
    getReserveBreach: () =>
      reserveBreached
        ? {
            pool: "graphql" as const,
            remaining: 1950,
            limit: 5000,
            reserve: 2000,
            resetAtIso: "2026-12-24T10:00:00Z",
          }
        : null,
  };

  const g1: { source: string; reason: string }[] = [];
  const r1 = await fetchGatedOpenPrsGraphql({
    client: mockClient as never,
    owner: "acme",
    repo: "web",
    rawPulls,
    allPullsFromCache: false,
    gaps: g1,
  });
  assert.equal(r1.get(5)?.reviewDecision, "APPROVED");
  assert.equal(graphqlCalls, 1);

  reserveBreached = true;
  const g2: { source: string; reason: string }[] = [];
  const r2 = await fetchGatedOpenPrsGraphql({
    client: mockClient as never,
    owner: "acme",
    repo: "web",
    rawPulls,
    allPullsFromCache: false,
    gaps: g2,
  });
  assert.equal(r2.get(5)?.reviewDecision, "APPROVED");
  assert.equal(graphqlCalls, 1);
  assert.ok(g2.some((g) => /budget reserve/iu.test(g.reason)));

  reserveBreached = false;
  throwReserveMidPage = true;
  const g3: { source: string; reason: string }[] = [];
  const r3 = await fetchGatedOpenPrsGraphql({
    client: mockClient as never,
    owner: "acme",
    repo: "web",
    rawPulls,
    allPullsFromCache: true,
    gaps: g3,
  });
  assert.equal(r3.get(5)?.reviewDecision, "APPROVED");
  assert.equal(graphqlCalls, 2);
  assert.ok(g3.some((g) => /budget reserve/iu.test(g.reason)));

  throwReserveMidPage = false;
  reviewDecision = "CHANGES_REQUESTED";
  const g4: { source: string; reason: string }[] = [];
  const r4 = await fetchGatedOpenPrsGraphql({
    client: mockClient as never,
    owner: "acme",
    repo: "web",
    rawPulls,
    allPullsFromCache: true,
    gaps: g4,
  });
  assert.equal(r4.get(5)?.reviewDecision, "CHANGES_REQUESTED");
  assert.equal(graphqlCalls, 3);
  assert.equal(g4.length, 0);

  reserveBreached = true;
  const g5: { source: string; pr?: number; reason: string }[] = [];
  const r5 = await fetchGatedOpenPrsGraphql({
    client: mockClient as never,
    owner: "acme",
    repo: "web",
    rawPulls: [
      { number: 5, head: { sha: "abc123" } },
      { number: 6, head: { sha: "newsha" } },
    ],
    allPullsFromCache: false,
    gaps: g5,
  });
  assert.equal(r5.get(5)?.reviewDecision, "CHANGES_REQUESTED");
  assert.equal(r5.has(6), false);
  assert.ok(g5.some((g) => g.pr === 5 && /carried forward.*budget reserve/iu.test(g.reason)));
  assert.ok(g5.some((g) => g.pr === 6 && /deferred.*budget reserve/iu.test(g.reason)));

  const g6: { source: string; pr?: number; reason: string }[] = [];
  const r6 = await fetchGatedOpenPrsGraphql({
    client: mockClient as never,
    owner: "acme",
    repo: "web",
    rawPulls: [{ number: 9, head: { sha: "brandnew" } }],
    allPullsFromCache: false,
    gaps: g6,
  });
  assert.equal(r6.size, 0);
  assert.equal(g6.filter((g) => g.pr === 9).length, 1);
  assert.equal(graphqlCalls, 3);
});

test("createHostSystemdCollector ignores optional not-found default units when another unit is loaded", async () => {
  const showOutput = [
    "Id=automation-console.service",
    "LoadState=loaded",
    "ActiveState=active",
    "SubState=running",
    "UnitFileState=enabled",
    "",
    "Id=automation-console-refresh.timer",
    "LoadState=not-found",
    "ActiveState=inactive",
    "SubState=dead",
    "UnitFileState=not-found",
  ].join("\n");

  const collector = createHostSystemdCollector({
    execFileImpl: async () => ({ stdout: showOutput, stderr: "" }),
  });
  const res = await collector.collect({ observedAt: "2026-12-24T09:00:00Z" });
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.value.data.units.length, 1);
    assert.equal(res.value.data.units[0]?.unit, "automation-console.service");
    assert.equal(res.value.data.units[0]?.healthy, true);
  }
});

test("mergeCommitStatusChecks falls back to REST commit statuses when GraphQL rollup contexts exceed 100", async () => {
  let restCalls = 0;
  let restError: Error | null = null;
  const mockClient = {
    async getJson() {
      restCalls += 1;
      if (restError) throw restError;
      return {
        data: {
          state: "success",
          statuses: [
            { context: "deploy/preview", state: "success", target_url: "https://example.test/1" },
          ],
        },
        hasNextPage: false,
      };
    },
  };

  const gapsOk: string[] = [];
  const mergedOk = await mergeCommitStatusChecks({
    client: mockClient as never,
    owner: "acme",
    repo: "heavy",
    sha: "sha1",
    existingChecks: [{ name: "ci-job", status: "COMPLETED", conclusion: "SUCCESS" }],
    rollupSignals: {
      priorCommitRollups: [],
      headRollupState: "SUCCESS",
      headStatusContexts: [],
      hasHeadContexts: true,
      headContextsTruncated: true,
    },
    onIncompleteChecks: (r) => gapsOk.push(r),
  });
  assert.equal(restCalls, 1);
  assert.deepEqual(gapsOk, []);
  assert.ok(mergedOk.some((c) => c.name === "deploy/preview"));

  const gapsClean: string[] = [];
  await mergeCommitStatusChecks({
    client: mockClient as never,
    owner: "acme",
    repo: "light",
    sha: "sha2",
    existingChecks: [],
    rollupSignals: {
      priorCommitRollups: [],
      headRollupState: "SUCCESS",
      headStatusContexts: [{ name: "gql/status", status: "COMPLETED", conclusion: "SUCCESS" }],
      hasHeadContexts: true,
      headContextsTruncated: false,
    },
    onIncompleteChecks: (r) => gapsClean.push(r),
  });
  assert.equal(restCalls, 1);
  assert.deepEqual(gapsClean, []);

  restError = new Error("GitHub API budget reserve: 1500 of 5000 rest requests left");
  const gapsFallback: string[] = [];
  const mergedFallback = await mergeCommitStatusChecks({
    client: mockClient as never,
    owner: "acme",
    repo: "heavy",
    sha: "sha3",
    existingChecks: [],
    rollupSignals: {
      priorCommitRollups: [],
      headRollupState: "FAILURE",
      headStatusContexts: [{ name: "partial/status", status: "COMPLETED", conclusion: "FAILURE" }],
      hasHeadContexts: true,
      headContextsTruncated: true,
    },
    onIncompleteChecks: (r) => gapsFallback.push(r),
  });
  assert.equal(restCalls, 2);
  assert.deepEqual(gapsFallback, ["Only 100 commit status contexts observed"]);
  assert.ok(mergedFallback.some((c) => c.name === "partial/status"));

  restError = new Error("HTTP 404 Not Found");
  const gaps404: string[] = [];
  const merged404 = await mergeCommitStatusChecks({
    client: mockClient as never,
    owner: "acme",
    repo: "heavy",
    sha: "sha4",
    existingChecks: [],
    rollupSignals: {
      priorCommitRollups: [],
      headRollupState: "FAILURE",
      headStatusContexts: [{ name: "gql/404-kept", status: "COMPLETED", conclusion: "FAILURE" }],
      hasHeadContexts: true,
      headContextsTruncated: true,
    },
    onIncompleteChecks: (r) => gaps404.push(r),
  });
  assert.equal(restCalls, 3);
  assert.deepEqual(gaps404, ["Only 100 commit status contexts observed"]);
  assert.ok(merged404.some((c) => c.name === "gql/404-kept"));
});

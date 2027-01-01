import assert from "node:assert/strict";
import { test } from "node:test";

import { projectNeedsYouSignals } from "../../shared/needs-you-signals.ts";
import { buildOrgRegistrySnapshot } from "../../shared/registry-defaults.ts";
import { normalizeDashboardSnapshot } from "../dashboard/index.ts";
import { computeFleetStatus } from "../status/index.ts";
import { createGitHubEtagClient, fetchRepoSnapshot } from "./index.ts";
import { etagJsonResponse } from "./test-etag-response.ts";

function buildPrGraphqlResponse(): Response {
  return new Response(
    JSON.stringify({
      data: {
        repository: {
          pullRequests: {
            pageInfo: { hasNextPage: false, endCursor: null },
            nodes: [
              {
                number: 41,
                headRefOid: "a".repeat(40),
                mergeable: "MERGEABLE",
                reviewDecision: "REVIEW_REQUIRED",
                labels: {
                  nodes: [
                    { name: "size/S", description: "Small change" },
                    { name: "gate:owner", description: "Requires approval from maintainer" },
                  ],
                },
                reviewRequests: {
                  nodes: [
                    { requestedReviewer: { __typename: "User", login: "lead-reviewer" } },
                    { requestedReviewer: { __typename: "Team", slug: "core-maintainers" } },
                  ],
                },
                commits: {
                  nodes: [
                    {
                      commit: {
                        oid: "a".repeat(40),
                        statusCheckRollup: {
                          state: "SUCCESS",
                          contexts: { pageInfo: { hasNextPage: false }, nodes: [] },
                        },
                      },
                    },
                  ],
                },
                reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [] },
              },
            ],
          },
        },
      },
    }),
    { status: 200 },
  );
}

function buildIssuesGraphqlResponse(): Response {
  return new Response(
    JSON.stringify({
      data: {
        repository: {
          issues: {
            pageInfo: { hasNextPage: false, endCursor: null },
            nodes: [
              {
                number: 77,
                title: "Approve rollout checkpoint",
                url: "https://github.com/acme/console/issues/77",
                createdAt: "2026-12-23T09:00:00Z",
                updatedAt: "2026-12-24T00:30:00Z",
                body: 'Review PR #41\n<!-- automation-handoff:v1 checkpoint_id="cp-77" phase="release-gate" branch="feat/issue-77" linked_pr=41 -->',
                author: { __typename: "Bot", login: "github-actions[bot]" },
                labels: {
                  nodes: [
                    {
                      name: "decision-required",
                      description: "Awaiting human decision before continuing",
                    },
                  ],
                },
                assignees: { nodes: [] },
              },
              {
                number: 78,
                title: "Ready queue task",
                url: "https://github.com/acme/console/issues/78",
                createdAt: "2026-12-23T11:00:00Z",
                updatedAt: "2026-12-24T00:15:00Z",
                body: "Implement helper",
                author: { __typename: "User", login: "operator" },
                labels: { nodes: [{ name: "run:implement" }] },
                assignees: { nodes: [{ login: "operator" }, { login: "outsider" }] },
              },
            ],
          },
        },
      },
    }),
    { status: 200 },
  );
}

function handleRestPulls(init: RequestInit | undefined): Response {
  return etagJsonResponse(init, '"pulls-1"', [
    {
      number: 41,
      title: "Add port contracts",
      html_url: "https://github.com/acme/console/pull/41",
      draft: false,
      mergeable: true,
      created_at: "2026-12-23T10:00:00Z",
      updated_at: "2026-12-24T00:00:00Z",
      head: { sha: "a".repeat(40), ref: "feat/ports" },
      base: { ref: "main" },
      labels: [{ name: "size/S" }],
      requested_reviewers: [{ login: "lead-reviewer" }],
      requested_teams: [],
    },
  ]);
}

function buildNeedsYouClient() {
  let graphqlCalls = 0;

  const client = createGitHubEtagClient({
    token: "ghs_needs_you_test",
    fetchImpl: async (url, init) => {
      const target = String(url);
      if (target.includes("/pulls?state=open")) return handleRestPulls(init);
      if (target.includes("/issues?state=all")) {
        return etagJsonResponse(init, '"issues-1"', [{ number: 77 }]);
      }
      if (target.includes("/check-runs?")) {
        return new Response(
          JSON.stringify({
            total_count: 1,
            check_runs: [{ name: "CI", status: "completed", conclusion: "success" }],
          }),
          { status: 200 },
        );
      }
      if (target.endsWith("/graphql")) {
        graphqlCalls += 1;
        const body = JSON.parse(String(init?.body ?? "{}")) as { query?: string };
        return body.query?.includes("MonitorOpenPrs")
          ? buildPrGraphqlResponse()
          : buildIssuesGraphqlResponse();
      }
      return new Response("not found", { status: 404 });
    },
  });

  return { client, getGraphqlCalls: () => graphqlCalls };
}

test("fetchRepoSnapshot projects live PR labels, review requests, and issues that wait for a person at zero extra API cost", async () => {
  const { client, getGraphqlCalls } = buildNeedsYouClient();
  const registry = buildOrgRegistrySnapshot({
    source: "remote",
    loadedAt: null,
    trustedActors: [{ login: "operator", kind: "human" }],
  });
  const snap1 = await fetchRepoSnapshot(
    client,
    { owner: "acme", repo: "console" },
    "2026-12-24T01:00:00Z",
    undefined,
    { registry },
  );

  assert.equal(getGraphqlCalls(), 2, "only the 2 existing GraphQL queries should run");
  assert.equal(snap1.openReadyIssues, 1);
  assert.equal(snap1.prSignals?.length, 1);
  assert.deepEqual(snap1.prSignals?.[0]?.humanGateLabels, ["gate:owner"]);
  assert.deepEqual(snap1.prSignals?.[0]?.reviewRequestedLogins, ["lead-reviewer"]);
  assert.deepEqual(snap1.prSignals?.[0]?.reviewRequestedTeams, ["core-maintainers"]);
  assert.equal(snap1.prSignals?.[0]?.hasDirectReviewRequest, true);

  assert.equal(snap1.workStatusIssues?.length, 2);
  const hilIssue = snap1.workStatusIssues?.find((i) => i.number === 77);
  assert.ok(hilIssue);
  assert.deepEqual(hilIssue.humanGateLabels, ["decision-required"]);
  assert.equal(hilIssue.linkedPrNumber, 41);
  assert.equal(hilIssue.handoffCheckpoint?.checkpointId, "cp-77");
  assert.equal(hilIssue.authorTrusted, true);
  assert.equal(hilIssue.updatedAt, "2026-12-24T00:30:00Z");

  const summary = projectNeedsYouSignals({
    prSignals: snap1.prSignals,
    workStatusIssues: snap1.workStatusIssues,
  });
  assert.deepEqual(summary.humanGatePrNumbers, [41]);
  assert.deepEqual(summary.directReviewRequestedPrNumbers, [41]);
  assert.deepEqual(summary.humanGateIssueNumbers, [77]);
  assert.deepEqual(summary.checkpointedIssueNumbers, [77]);
  assert.deepEqual(summary.assignedIssueNumbers, [78]);
  assert.equal(summary.totalNeedsYouCount, 3);

  const snap2 = await fetchRepoSnapshot(
    client,
    { owner: "acme", repo: "console" },
    "2026-12-24T01:05:00Z",
    undefined,
    { registry },
  );
  assert.equal(getGraphqlCalls(), 2);
  assert.equal(snap2.workStatusIssues?.length, 2);
  assert.equal(snap2.prSignals?.length, 1);

  const fleet = computeFleetStatus([snap1], { observedAt: "2026-12-24T01:00:00Z" });
  const normalized = normalizeDashboardSnapshot(
    { status: fleet },
    { generatedAt: "2026-12-24T01:00:00Z" },
  );
  assert.equal(normalized.status.repositories[0]?.prSignals?.length, 1);
  assert.equal(normalized.status.repositories[0]?.workStatusIssues?.length, 2);
  assert.equal(
    normalized.status.repositories[0]?.workStatusIssues?.[0]?.handoffCheckpoint?.checkpointId,
    "cp-77",
  );
  assert.equal(normalized.status.repositories[0]?.workStatusIssues?.[0]?.authorTrusted, true);
  assert.deepEqual(normalized.status.repositories[0]?.workStatusIssues?.[1]?.trustedAssignees, [
    "operator",
  ]);
});

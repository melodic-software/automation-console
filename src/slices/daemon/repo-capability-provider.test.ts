import assert from "node:assert/strict";
import { test } from "node:test";

import type { CoverageGap } from "../../shared/types.ts";
import { createGitHubEtagClient } from "./github-etag-client.ts";
import { fetchOpenIssueSignals } from "./issue-signals.ts";
import { createRepoCapabilityProvider } from "./repo-capability-provider.ts";

test("createRepoCapabilityProvider probes /rules/branches/{branch}, extracts merge queue & required checks, and caches by TTL", async () => {
  let calls = 0;
  let now = 10_000;
  const fetchImpl: typeof fetch = async (input) => {
    calls += 1;
    assert.ok(String(input).endsWith("/repos/acme/app/rules/branches/main"));
    return new Response(
      JSON.stringify([
        { type: "merge_queue", parameters: { merge_method: "SQUASH" } },
        {
          type: "required_status_checks",
          parameters: {
            required_status_checks: [{ context: "CI / test" }, { context: "CI / lint" }],
          },
        },
      ]),
      { status: 200, headers: { etag: '"rules-1"' } },
    );
  };

  const client = createGitHubEtagClient({ fetchImpl, token: "tok", nowMs: () => now });
  const provider = createRepoCapabilityProvider({
    client,
    ttlMs: 300_000,
    nowMs: () => now,
  });

  const first = await provider.loadCapabilities({
    owner: "acme",
    repo: "app",
    defaultBranch: "main",
    visibility: "internal",
    ownerType: "Organization",
  });
  assert.equal(first.rulesetProbed, true);
  assert.equal(first.hasMergeQueue, true);
  assert.deepEqual(first.requiredStatusChecks, ["CI / lint", "CI / test"]);
  assert.equal(first.visibility, "internal");
  assert.equal(first.ownerType, "Organization");
  assert.equal(first.supportsIssueFields, true);
  assert.equal(calls, 1);

  now += 60_000;
  const cached = await provider.loadCapabilities({
    owner: "acme",
    repo: "app",
    defaultBranch: "main",
  });
  assert.equal(cached.hasMergeQueue, true);
  assert.equal(calls, 1);
});

test("createRepoCapabilityProvider degrades gracefully on 403/404 and disables issue fields on User repos", async () => {
  const fetchImpl: typeof fetch = async () => new Response("forbidden", { status: 403 });
  const client = createGitHubEtagClient({ fetchImpl, token: "tok", maxRetries: 0 });
  const provider = createRepoCapabilityProvider({ client });

  const caps = await provider.loadCapabilities({
    owner: "alice",
    repo: "personal-app",
    defaultBranch: "main",
    visibility: "private",
    ownerType: "User",
  });

  assert.equal(caps.rulesetProbed, false);
  assert.equal(caps.hasMergeQueue, false);
  assert.deepEqual(caps.requiredStatusChecks, []);
  assert.equal(caps.visibility, "private");
  assert.equal(caps.ownerType, "User");
  assert.equal(caps.supportsIssueFields, false);
});

test("fetchOpenIssueSignals skips org-only issueFieldValues on User repos without recording coverage gaps", async () => {
  const seenQueries: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.includes("/issues?")) {
      return new Response(JSON.stringify([]), { status: 200 });
    }
    if (url.endsWith("/graphql")) {
      const body = JSON.parse(String(init?.body ?? "{}")) as { query?: string };
      seenQueries.push(body.query ?? "");
      return new Response(
        JSON.stringify({
          data: {
            repository: {
              issues: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [
                  {
                    number: 12,
                    title: "Normal issue",
                    url: "https://github.com/alice/tool/issues/12",
                    createdAt: "2026-04-01T00:00:00Z",
                    body: "Just a regular personal issue",
                    author: { __typename: "User", login: "alice" },
                  },
                ],
              },
            },
          },
        }),
        { status: 200 },
      );
    }
    return new Response("not found", { status: 404 });
  };

  const client = createGitHubEtagClient({ fetchImpl, token: "tok" });
  const gaps: CoverageGap[] = [];
  const signals = await fetchOpenIssueSignals(client, "alice", "tool", gaps, {
    ownerType: "User",
  });

  assert.equal(signals.openReadyIssues, 0);
  assert.equal(signals.unattendedMergeDemotions.length, 0);
  assert.deepEqual(gaps, []);
  assert.equal(seenQueries.length, 1);
  assert.ok(!seenQueries[0]?.includes("issueFieldValues"));
});

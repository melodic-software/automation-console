import assert from "node:assert/strict";
import { test } from "node:test";

import { buildOrgRegistrySnapshot } from "../../shared/registry-defaults.ts";
import type { CoverageGap } from "../../shared/types.ts";
import { createGitHubEtagClient } from "./github-etag-client.ts";
import { createMonitorDaemon } from "./index.ts";
import { fetchOpenIssueSignals } from "./issue-signals.ts";
import {
  createRepoCapabilityProvider,
  resolvePrimaryCiWorkflowFile,
} from "./repo-capability-provider.ts";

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

test("createRepoCapabilityProvider keeps probed capabilities through a transient failure and probes again", async () => {
  const statuses = [200, 503, 503, 404];
  let calls = 0;
  const fetchImpl: typeof fetch = async () => {
    const status = statuses[calls] ?? 500;
    calls += 1;
    return status === 200 ? Response.json([{ type: "merge_queue" }]) : new Response("", { status });
  };
  let now = 0;
  const client = createGitHubEtagClient({ fetchImpl, token: "tok", maxRetries: 0 });
  const provider = createRepoCapabilityProvider({ client, ttlMs: 1000, nowMs: () => now });
  const target = { owner: "acme", repo: "app", defaultBranch: "main" };

  const probed = await provider.loadCapabilities(target);
  assert.equal(probed.hasMergeQueue, true);

  now = 2000;
  assert.equal(await provider.loadCapabilities(target), probed);
  assert.equal(await provider.loadCapabilities(target), probed);
  assert.equal(calls, 3);

  const unreadable = await provider.loadCapabilities(target);
  assert.equal(unreadable.rulesetProbed, false);
  assert.equal(await provider.loadCapabilities(target), unreadable);
  assert.equal(calls, 4);
});

test("createRepoCapabilityProvider probes again after a rate-limited 403 and caches a permission 403", async () => {
  const responses = [
    Response.json([{ type: "merge_queue" }]),
    Response.json(
      { message: "You have exceeded a secondary rate limit." },
      { status: 403, headers: { "x-ratelimit-remaining": "4000" } },
    ),
    new Response("", { status: 403, headers: { "retry-after": "1" } }),
    Response.json({ message: "Resource not accessible by integration" }, { status: 403 }),
  ];
  let calls = 0;
  const fetchImpl: typeof fetch = async () => {
    const response = responses[calls] ?? new Response("", { status: 500 });
    calls += 1;
    return response;
  };
  let now = 0;
  const client = createGitHubEtagClient({ fetchImpl, token: "tok", maxRetries: 0 });
  const provider = createRepoCapabilityProvider({ client, ttlMs: 1000, nowMs: () => now });
  const target = { owner: "acme", repo: "app", defaultBranch: "main" };

  const probed = await provider.loadCapabilities(target);
  assert.equal(probed.hasMergeQueue, true);

  now = 2000;
  assert.equal(await provider.loadCapabilities(target), probed);
  assert.equal(await provider.loadCapabilities(target), probed);
  assert.equal(calls, 3);

  const unreadable = await provider.loadCapabilities(target);
  assert.equal(unreadable.rulesetProbed, false);
  assert.equal(await provider.loadCapabilities(target), unreadable);
  assert.equal(calls, 4);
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

test("fetchOpenIssueSignals reads the issues again when the status field or field support changes and the probe is unchanged", async () => {
  let queries = 0;
  const fetchImpl: typeof fetch = async (input, init) => {
    if (String(input).includes("/issues?")) {
      const known = new Headers(init?.headers).get("if-none-match") !== null;
      return new Response(known ? null : "[]", {
        status: known ? 304 : 200,
        headers: { etag: '"probe"' },
      });
    }
    queries += 1;
    const node = {
      number: 7,
      issueFieldValues: {
        pageInfo: { hasNextPage: false },
        nodes: [{ name: "agent-ready", field: { name: "Work status" } }],
      },
    };
    const issues = { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [node] };
    return new Response(JSON.stringify({ data: { repository: { issues } } }), { status: 200 });
  };
  const client = createGitHubEtagClient({ fetchImpl, token: "tok" });
  const readyCount = async (statusField: string, supportsIssueFields = true) =>
    (await fetchOpenIssueSignals(client, "acme", "app", [], { statusField, supportsIssueFields }))
      .openReadyIssues;

  assert.equal(await readyCount("Work status"), 1);
  assert.equal(await readyCount("Stage"), 0);
  assert.equal(await readyCount("Stage"), 0);
  assert.equal(queries, 2, "unchanged settings reuse the cached signals");
  assert.equal(await readyCount("Work status"), 1);
  assert.equal(await readyCount("Work status", false), 0);
  assert.equal(queries, 4, "changed field support reads the issues again");
});

test("resolvePrimaryCiWorkflowFile preserves active fallbackFile over PR-only required checks and resolves CI checks when fallback is absent", () => {
  const capsWithContract = {
    repository: "acme/app",
    visibility: "public" as const,
    ownerType: "Organization" as const,
    hasMergeQueue: true,
    requiredStatusChecks: ["CI Status", "PR Check Contract"],
    supportsIssueFields: true,
    rulesetProbed: true,
  };
  const standardMetadata = {
    repository: "acme/app",
    defaultBranch: "main",
    labels: [],
    workflows: [
      {
        id: 1,
        name: "PR Check Contract",
        path: ".github/workflows/pr-check-contract.yml",
        fileName: "pr-check-contract.yml",
        stem: "pr-check-contract",
        state: "active",
      },
      {
        id: 2,
        name: "PR Require Checks",
        path: ".github/workflows/pr-require-checks.yml",
        fileName: "pr-require-checks.yml",
        stem: "pr-require-checks",
        state: "active",
      },
    ],
  };

  assert.equal(
    resolvePrimaryCiWorkflowFile(capsWithContract, standardMetadata, "pr-require-checks.yml"),
    "pr-require-checks.yml",
  );

  const customMetadata = {
    repository: "acme/custom",
    defaultBranch: "main",
    labels: [],
    workflows: [
      {
        id: 10,
        name: "PR Check Contract",
        path: ".github/workflows/pr-check-contract.yml",
        fileName: "pr-check-contract.yml",
        stem: "pr-check-contract",
        state: "active",
      },
      {
        id: 11,
        name: "CI",
        path: ".github/workflows/ci.yml",
        fileName: "ci.yml",
        stem: "ci",
        state: "active",
      },
    ],
  };

  assert.equal(
    resolvePrimaryCiWorkflowFile(
      { ...capsWithContract, requiredStatusChecks: ["PR Check Contract", "CI / test"] },
      customMetadata,
      "pr-require-checks.yml",
    ),
    "ci.yml",
  );

  assert.equal(
    resolvePrimaryCiWorkflowFile(
      { ...capsWithContract, requiredStatusChecks: ["PR Check Contract"] },
      customMetadata,
      "pr-require-checks.yml",
    ),
    "pr-require-checks.yml",
  );
});

function mockCustomGateFetch(seenUrls: string[]): typeof fetch {
  const routes: readonly (readonly [string, () => Response])[] = [
    [
      "/rules/branches/main",
      () =>
        Response.json([
          {
            type: "required_status_checks",
            parameters: { required_status_checks: [{ context: "Custom Gate" }] },
          },
        ]),
    ],
    [
      "/actions/workflows?per_page=100",
      () =>
        Response.json({
          workflows: [
            {
              id: 1,
              name: "Custom Gate",
              path: ".github/workflows/custom-gate.yml",
              state: "active",
            },
            { id: 2, name: "Main Build", path: ".github/workflows/ci.yml", state: "active" },
          ],
        }),
    ],
    ["/actions/workflows/custom-gate.yml/runs?", () => Response.json({ workflow_runs: [] })],
    [
      "/actions/runs?branch=main&event=push",
      () =>
        Response.json({
          workflow_runs: [
            {
              id: 501,
              path: ".github/workflows/ci.yml",
              head_branch: "main",
              event: "push",
              status: "completed",
              conclusion: "success",
              updated_at: "2026-12-21T11:00:00Z",
            },
          ],
        }),
    ],
    ["/actions/runs?per_page=", () => Response.json({ workflow_runs: [] })],
    ["/actions/artifacts?", () => Response.json({ artifacts: [] })],
    ["/graphql", () => Response.json({ data: { repository: { issues: { nodes: [] } } } })],
    ["/contents/automation.json", () => new Response("not found", { status: 404 })],
  ];
  return async (url) => {
    const target = String(url);
    seenUrls.push(target);
    const match = routes.find(([needle]) => target.includes(needle));
    return match ? match[1]() : Response.json([]);
  };
}

test("createMonitorDaemon falls back to branch push runs when an inferred non-default primary workflow has zero completed main runs", async () => {
  const observedAt = "2026-12-21T12:00:00Z";
  const seenUrls: string[] = [];
  const daemon = createMonitorDaemon({
    repos: [{ owner: "acme", repo: "custom-gate", defaultBranch: "main" }],
    token: "ghs_test_token",
    nowMs: () => Date.parse(observedAt),
    fetchImpl: mockCustomGateFetch(seenUrls),
  });

  const state = await daemon.runCycle();
  daemon.stop();

  assert.ok(seenUrls.some((u) => u.includes("/actions/workflows/custom-gate.yml/runs?")));
  assert.ok(seenUrls.some((u) => u.includes("/actions/runs?branch=main&event=push")));
  assert.equal(state.mainRedDurationMs, 0);
});

test("resolvePrimaryCiWorkflowFile handles on-pr-* callers, PR-only audit/lint/scan workflows, .yaml fallback, canonical preference, and custom registry", () => {
  const baseCaps = {
    repository: "acme/app",
    visibility: "public" as const,
    ownerType: "Organization" as const,
    hasMergeQueue: true,
    requiredStatusChecks: [
      "PR Check Contract",
      "PR Audit Workflows",
      "Alpha Lint",
      "Custom Sweep",
      "CI / test",
    ],
    supportsIssueFields: true,
    rulesetProbed: true,
  };
  const customRegistry = buildOrgRegistrySnapshot({
    source: "remote",
    loadedAt: "2026-12-21T12:00:00Z",
    vocabulary: {
      stages: [{ name: "maintenance" }],
      functions: { maintenance: [{ name: "custom-sweep" }] },
      capabilities: [],
      engines: ["claude"],
    },
  });

  const yamlFallbackMeta = {
    repository: "acme/app",
    defaultBranch: "main",
    labels: [],
    workflows: [
      {
        id: 1,
        name: "PR Check Contract",
        path: ".github/workflows/on-pr-check-contract.yml",
        fileName: "on-pr-check-contract.yml",
        stem: "on-pr-check-contract",
        state: "active",
      },
      {
        id: 2,
        name: "PR Require Checks",
        path: ".github/workflows/pr-require-checks.yaml",
        fileName: "pr-require-checks.yaml",
        stem: "pr-require-checks",
        state: "active",
      },
    ],
  };
  assert.equal(
    resolvePrimaryCiWorkflowFile(baseCaps, yamlFallbackMeta, "pr-require-checks.yml"),
    "pr-require-checks.yaml",
  );

  const mixedMeta = {
    repository: "acme/mixed",
    defaultBranch: "main",
    labels: [],
    workflows: [
      {
        id: 1,
        name: "Alpha Lint",
        path: ".github/workflows/alpha-lint.yml",
        fileName: "alpha-lint.yml",
        stem: "alpha-lint",
        state: "active",
      },
      {
        id: 2,
        name: "CI",
        path: ".github/workflows/ci.yml",
        fileName: "ci.yml",
        stem: "ci",
        state: "active",
      },
      {
        id: 3,
        name: "Custom Sweep",
        path: ".github/workflows/custom-sweep.yml",
        fileName: "custom-sweep.yml",
        stem: "custom-sweep",
        state: "active",
      },
      {
        id: 4,
        name: "PR Check Contract",
        path: ".github/workflows/on-pr-check-contract.yml",
        fileName: "on-pr-check-contract.yml",
        stem: "on-pr-check-contract",
        state: "active",
      },
      {
        id: 5,
        name: "PR Audit Workflows",
        path: ".github/workflows/pr-audit-workflows.yml",
        fileName: "pr-audit-workflows.yml",
        stem: "pr-audit-workflows",
        state: "active",
      },
    ],
  };

  assert.equal(
    resolvePrimaryCiWorkflowFile(
      {
        ...baseCaps,
        requiredStatusChecks: ["PR Check Contract", "PR Audit Workflows", "CI / test"],
      },
      mixedMeta,
      "pr-require-checks.yml",
    ),
    "ci.yml",
  );
  assert.equal(
    resolvePrimaryCiWorkflowFile(
      { ...baseCaps, requiredStatusChecks: ["Alpha Lint", "CI / test"] },
      mixedMeta,
      "pr-require-checks.yml",
    ),
    "ci.yml",
  );
  assert.equal(
    resolvePrimaryCiWorkflowFile(
      { ...baseCaps, requiredStatusChecks: ["Custom Sweep"] },
      mixedMeta,
      "pr-require-checks.yml",
      customRegistry,
    ),
    "pr-require-checks.yml",
  );
  assert.equal(
    resolvePrimaryCiWorkflowFile(
      { ...baseCaps, requiredStatusChecks: ["PR Check Contract", "PR Audit Workflows"] },
      mixedMeta,
      "pr-require-checks.yml",
    ),
    "pr-require-checks.yml",
  );
});

test("createMonitorDaemon falls back to branch push runs when an inferred non-default primary workflow only has non-qualifying runs on main", async () => {
  const observedAt = "2026-12-21T12:00:00Z";
  const seenUrls: string[] = [];
  const baseFetch = mockCustomGateFetch(seenUrls);
  const daemon = createMonitorDaemon({
    repos: [{ owner: "acme", repo: "custom-gate", defaultBranch: "main" }],
    token: "ghs_test_token",
    nowMs: () => Date.parse(observedAt),
    fetchImpl: async (url, init) => {
      const target = String(url);
      if (target.includes("/actions/workflows/custom-gate.yml/runs?")) {
        seenUrls.push(target);
        return Response.json({
          workflow_runs: [
            {
              id: 401,
              path: ".github/workflows/custom-gate.yml",
              head_branch: "main",
              event: "workflow_dispatch",
              status: "completed",
              conclusion: "success",
              updated_at: "2026-12-21T11:30:00Z",
            },
            {
              id: 402,
              path: ".github/workflows/custom-gate.yml",
              head_branch: "main",
              event: "push",
              status: "completed",
              conclusion: "cancelled",
              updated_at: "2026-12-21T11:15:00Z",
            },
          ],
        });
      }
      return baseFetch(url, init);
    },
  });

  const state = await daemon.runCycle();
  daemon.stop();

  assert.ok(seenUrls.some((u) => u.includes("/actions/workflows/custom-gate.yml/runs?")));
  assert.ok(seenUrls.some((u) => u.includes("/actions/runs?branch=main&event=push")));
  assert.equal(state.mainRedDurationMs, 0);
});

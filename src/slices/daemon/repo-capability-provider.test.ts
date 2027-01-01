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
    return Response.json(
      [
        { type: "merge_queue", parameters: { merge_method: "SQUASH" } },
        {
          type: "required_status_checks",
          parameters: {
            required_status_checks: [{ context: "CI / test" }, { context: "CI / lint" }],
          },
        },
      ],
      { headers: { etag: '"rules-1"' } },
    );
  };

  const client = createGitHubEtagClient({ fetchImpl, token: "tok", nowMs: () => now });
  const provider = createRepoCapabilityProvider({ client, ttlMs: 300_000, nowMs: () => now });

  const first = await provider.loadCapabilities({
    owner: "acme",
    repo: "app",
    defaultBranch: "main",
    visibility: "internal",
  });
  assert.equal(first.rulesetProbed, true);
  assert.equal(first.hasMergeQueue, true);
  assert.deepEqual(first.requiredStatusChecks, ["CI / lint", "CI / test"]);
  assert.equal(first.visibility, "internal");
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

test("createRepoCapabilityProvider degrades gracefully on 403/404", async () => {
  const fetchImpl: typeof fetch = async () => new Response("forbidden", { status: 403 });
  const client = createGitHubEtagClient({ fetchImpl, token: "tok", maxRetries: 0 });
  const provider = createRepoCapabilityProvider({ client });

  const caps = await provider.loadCapabilities({
    owner: "alice",
    repo: "personal-app",
    defaultBranch: "main",
    visibility: "private",
  });

  assert.equal(caps.rulesetProbed, false);
  assert.equal(caps.hasMergeQueue, false);
  assert.deepEqual(caps.requiredStatusChecks, []);
  assert.equal(caps.visibility, "private");
});

async function assertReprobesUntilUnreadable(responses: readonly Response[]): Promise<void> {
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
}

test("createRepoCapabilityProvider keeps probed capabilities through a transient failure and probes again", async () => {
  await assertReprobesUntilUnreadable([
    Response.json([{ type: "merge_queue" }]),
    new Response("", { status: 503 }),
    new Response("", { status: 503 }),
    new Response("", { status: 404 }),
  ]);
});

test("createRepoCapabilityProvider probes again after a rate-limited 403 and caches a permission 403", async () => {
  await assertReprobesUntilUnreadable([
    Response.json([{ type: "merge_queue" }]),
    Response.json(
      { message: "You have exceeded a secondary rate limit." },
      { status: 403, headers: { "x-ratelimit-remaining": "4000" } },
    ),
    new Response("", { status: 403, headers: { "retry-after": "1" } }),
    Response.json({ message: "Resource not accessible by integration" }, { status: 403 }),
  ]);
});

test("fetchOpenIssueSignals asks for assignees and not for issue fields in one query without recording coverage gaps", async () => {
  const seenQueries: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.includes("/issues?")) {
      return Response.json([]);
    }
    if (url.endsWith("/graphql")) {
      const body = JSON.parse(String(init?.body ?? "{}")) as { query?: string };
      seenQueries.push(body.query ?? "");
      return Response.json({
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
      });
    }
    return new Response("not found", { status: 404 });
  };

  const client = createGitHubEtagClient({ fetchImpl, token: "tok" });
  const gaps: CoverageGap[] = [];
  const signals = await fetchOpenIssueSignals(client, "alice", "tool", gaps);

  assert.equal(signals.openReadyIssues, 0);
  assert.equal(signals.unattendedMergeDemotions.length, 0);
  assert.deepEqual(gaps, []);
  assert.equal(seenQueries.length, 1);
  assert.match(seenQueries[0] ?? "", /assignees\(/u);
  assert.doesNotMatch(seenQueries[0] ?? "", /issueField/iu);
});

test("fetchOpenIssueSignals reports a missing page as a gap and keeps the issues it read", async () => {
  const pages = [
    {
      pageInfo: { hasNextPage: true, endCursor: "p2" },
      nodes: [{ number: 1, labels: { nodes: [{ name: "run:implement" }] } }],
    },
    null,
  ];
  const client = {
    hasToken: true,
    getJson: async () => ({ data: null, fromCache: false, status: 200 }),
    postGraphql: async () => ({ repository: { issues: pages.shift() } }),
  };
  const gaps: CoverageGap[] = [];
  const signals = await fetchOpenIssueSignals(client as never, "acme", "app", gaps);

  assert.equal(signals.openReadyIssues, 1);
  assert.deepEqual(gaps, [{ source: "Issues", reason: "Missing issue page · 1 issues read" }]);
});

function issueWithLabels(labelNames: readonly string[]) {
  return {
    hasToken: true,
    getJson: async () => ({ data: null, fromCache: false, status: 200 }),
    postGraphql: async (query: string) => {
      const pageSize = Number(/labels\(first: (\d+)\)/u.exec(query)?.[1]);
      const labels = {
        pageInfo: { hasNextPage: labelNames.length > pageSize },
        nodes: labelNames.slice(0, pageSize).map((name) => ({ name })),
      };
      const nodes = [{ number: 1, labels }];
      return { repository: { issues: { pageInfo: { hasNextPage: false }, nodes } } };
    },
  };
}

test("fetchOpenIssueSignals counts a ready issue whose ready label comes after many others", async () => {
  const client = issueWithLabels([
    ...Array.from({ length: 20 }, (_, i) => `area:${i}`),
    "run:implement",
  ]);
  const gaps: CoverageGap[] = [];
  const signals = await fetchOpenIssueSignals(client as never, "acme", "app", gaps);

  assert.equal(signals.openReadyIssues, 1);
  assert.deepEqual(gaps, []);
});

test("fetchOpenIssueSignals reports an issue with more labels than one query reads as a gap", async () => {
  const client = issueWithLabels(Array.from({ length: 101 }, (_, i) => `area:${i}`));
  const gaps: CoverageGap[] = [];
  await fetchOpenIssueSignals(client as never, "acme", "app", gaps);

  assert.deepEqual(gaps, [
    { source: "Issues", reason: "Issue label limit reached (100) · 1 issues read" },
  ]);
});

test("fetchOpenIssueSignals reads the issues again when the trusted actors change and the probe is unchanged", async () => {
  let queries = 0;
  const node = {
    number: 9,
    body: `<!-- post-merge-failure sha=${"a".repeat(40)} signal=ci -->`,
    author: { __typename: "User", login: "maintainer" },
  };
  const client = {
    hasToken: true,
    getJson: async () => ({ data: null, fromCache: true, status: 304 }),
    postGraphql: async () => {
      queries += 1;
      return { repository: { issues: { pageInfo: { hasNextPage: false }, nodes: [node] } } };
    },
  };
  const demotions = async (...humans: string[]) => {
    const trustedActors = { bots: new Set<string>(), humans: new Set(humans) };
    const opts = { trustedActors };
    const signals = await fetchOpenIssueSignals(client as never, "acme", "app", [], opts);
    return signals.unattendedMergeDemotions.length;
  };

  assert.equal(await demotions("maintainer", "octocat"), 1);
  assert.equal(await demotions("octocat", "maintainer"), 1);
  assert.equal(queries, 1, "the same actors in another order reuse the cached signals");
  assert.equal(await demotions("octocat"), 0);
  assert.equal(queries, 2, "changed actors read the issues again");
});

const BASE_CAPS = {
  repository: "acme/app",
  visibility: "public" as const,
  hasMergeQueue: true,
  rulesetProbed: true,
};

function activeWorkflow(id: number, name: string, fileName: string) {
  return {
    id,
    name,
    path: `.github/workflows/${fileName}`,
    fileName,
    stem: fileName.replace(/\.ya?ml$/u, ""),
    state: "active",
  };
}

test("resolvePrimaryCiWorkflowFile preserves active fallbackFile over PR-only required checks and resolves CI checks when fallback is absent", () => {
  const capsWithContract = {
    ...BASE_CAPS,
    requiredStatusChecks: ["CI Status", "PR Check Contract"],
  };
  const standardMetadata = {
    repository: "acme/app",
    defaultBranch: "main",
    labels: [],
    workflows: [
      activeWorkflow(1, "PR Check Contract", "pr-check-contract.yml"),
      activeWorkflow(2, "PR Require Checks", "pr-require-checks.yml"),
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
      activeWorkflow(10, "PR Check Contract", "pr-check-contract.yml"),
      activeWorkflow(11, "CI", "ci.yml"),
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

function mockCustomGateFetch(seenUrls: string[], gateRuns: readonly unknown[]): typeof fetch {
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
    ["/actions/workflows/custom-gate.yml/runs?", () => Response.json({ workflow_runs: gateRuns })],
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

async function assertFallsBackToPushRuns(gateRuns: readonly unknown[]): Promise<void> {
  const seenUrls: string[] = [];
  const daemon = createMonitorDaemon({
    repos: [{ owner: "acme", repo: "custom-gate", defaultBranch: "main" }],
    token: "ghs_test_token",
    nowMs: () => Date.parse("2026-12-21T12:00:00Z"),
    fetchImpl: mockCustomGateFetch(seenUrls, gateRuns),
  });

  const state = await daemon.runCycle();
  daemon.stop();

  assert.ok(seenUrls.some((u) => u.includes("/actions/workflows/custom-gate.yml/runs?")));
  assert.ok(seenUrls.some((u) => u.includes("/actions/runs?branch=main&event=push")));
  assert.equal(state.mainRedDurationMs, 0);
}

test("createMonitorDaemon falls back to branch push runs when an inferred non-default primary workflow has zero completed main runs", async () => {
  await assertFallsBackToPushRuns([]);
});

test("resolvePrimaryCiWorkflowFile handles on-pr-* callers, PR-only workflows, .yaml fallback, canonical preference, and custom registry", () => {
  const baseCaps = {
    ...BASE_CAPS,
    requiredStatusChecks: [
      "PR Check Contract",
      "PR Scan Dependencies",
      "Alpha Lint",
      "Custom Sweep",
      "CI / test",
    ],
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
      activeWorkflow(1, "PR Check Contract", "on-pr-check-contract.yml"),
      activeWorkflow(2, "PR Require Checks", "pr-require-checks.yaml"),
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
      activeWorkflow(1, "Alpha Lint", "alpha-lint.yml"),
      activeWorkflow(2, "CI", "ci.yml"),
      activeWorkflow(3, "Custom Sweep", "custom-sweep.yml"),
      activeWorkflow(4, "PR Check Contract", "on-pr-check-contract.yml"),
      activeWorkflow(5, "PR Scan Dependencies", "pr-scan-dependencies.yml"),
    ],
  };

  assert.equal(
    resolvePrimaryCiWorkflowFile(
      {
        ...baseCaps,
        requiredStatusChecks: ["PR Check Contract", "PR Scan Dependencies", "CI / test"],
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
      { ...baseCaps, requiredStatusChecks: ["PR Check Contract", "PR Scan Dependencies"] },
      mixedMeta,
      "pr-require-checks.yml",
    ),
    "pr-require-checks.yml",
  );
});

test("createMonitorDaemon falls back to branch push runs when an inferred non-default primary workflow only has non-qualifying runs on main", async () => {
  await assertFallsBackToPushRuns([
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
  ]);
});

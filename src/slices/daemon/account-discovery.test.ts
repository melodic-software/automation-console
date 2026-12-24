import assert from "node:assert/strict";
import { test } from "node:test";

import {
  type DiscoverySource,
  discoverAccountRepositories,
  resolveDiscoveryMode,
} from "./account-discovery.ts";
import { createGitHubEtagClient } from "./github-etag-client.ts";
import { slimOrgRepos } from "./github-payload-slim.ts";
import {
  mergeRediscoveredRepos,
  type RefreshTargetsState,
  refreshMonitoredTargets,
} from "./org-discovery.ts";
import type { RepoConfigProvider } from "./repo-config-provider.ts";

function createFakeConfigProvider(configuredRepos: ReadonlySet<string>): RepoConfigProvider {
  return {
    async loadRepoConfig(target) {
      const repoKey = `${target.owner}/${target.repo}`;
      const hasConfig = configuredRepos.has(repoKey);
      return {
        rawConfig: null,
        resolvedConfig: null,
        summary: {
          repository: repoKey,
          hasAutomationConfig: hasConfig,
          configValid: hasConfig,
          configError: null,
          enabledStages: [],
          disabledStages: [],
          conwipEnabled: false,
          conwipLowWater: null,
          conwipHighWater: null,
          defaultAdapter: "none",
          configuredReviewers: [],
          executionMode: "none",
        },
        fromCache: false,
      };
    },
  };
}

test("slimOrgRepos preserves visibility, private flag, and owner.type", () => {
  const slimmed = slimOrgRepos([
    {
      name: "internal-svc",
      owner: { login: "acme", type: "Organization", id: 42 },
      private: true,
      visibility: "internal",
      archived: false,
      disabled: false,
      default_branch: "main",
      description: "bulky unused text",
    },
    {
      name: "personal-tool",
      owner: { login: "alice", type: "User" },
      private: true,
      archived: false,
      disabled: false,
      default_branch: "main",
    },
  ]);

  assert.equal(slimmed.length, 2);
  assert.deepEqual(slimmed[0], {
    name: "internal-svc",
    owner: { login: "acme", type: "Organization" },
    private: true,
    visibility: "internal",
    archived: false,
    disabled: false,
    default_branch: "main",
  });
  assert.deepEqual(slimmed[1], {
    name: "personal-tool",
    owner: { login: "alice", type: "User" },
    private: true,
    visibility: undefined,
    archived: false,
    disabled: false,
    default_branch: "main",
  });
});

test("discoverAccountRepositories supports org, user (authenticated /user/repos), enterprise fan-out, and explicit sources", async () => {
  const requestedRoutes: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    requestedRoutes.push(url);
    if (url.endsWith("/user")) {
      return new Response(JSON.stringify({ login: "alice" }), { status: 200 });
    }
    if (url.includes("/user/repos?")) {
      return new Response(
        JSON.stringify([
          {
            name: "dotfiles",
            owner: { login: "alice", type: "User" },
            private: true,
            visibility: "private",
            archived: false,
            disabled: false,
            default_branch: "main",
          },
          {
            name: "other-org-repo",
            owner: { login: "someone-else", type: "Organization" },
            private: false,
            visibility: "public",
            archived: false,
            disabled: false,
            default_branch: "main",
          },
        ]),
        { status: 200 },
      );
    }
    if (url.endsWith("/graphql")) {
      const payload = JSON.parse(String(init?.body ?? "{}")) as {
        variables?: { slug?: string };
      };
      assert.equal(payload.variables?.slug, "acme-ent");
      return new Response(
        JSON.stringify({
          data: {
            enterprise: {
              organizations: {
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [{ login: "acme-org" }],
              },
            },
          },
        }),
        { status: 200 },
      );
    }
    if (url.includes("/orgs/acme-org/repos?")) {
      return new Response(
        JSON.stringify([
          {
            name: "platform",
            owner: { login: "acme-org", type: "Organization" },
            private: true,
            visibility: "internal",
            archived: false,
            disabled: false,
            default_branch: "main",
          },
        ]),
        { status: 200 },
      );
    }
    return new Response(JSON.stringify([]), { status: 200 });
  };

  const client = createGitHubEtagClient({ fetchImpl, token: "tok" });
  const sources: readonly DiscoverySource[] = [
    { kind: "user", login: "alice" },
    { kind: "enterprise", slug: "acme-ent" },
    { kind: "explicit", repos: [{ owner: "extra", repo: "manual" }] },
  ];

  const result = await discoverAccountRepositories({
    client,
    sources,
    configProvider: createFakeConfigProvider(
      new Set(["alice/dotfiles", "acme-org/platform", "extra/manual"]),
    ),
    host: "acme.ghe.com",
  });

  assert.equal(result.errors.length, 0);
  assert.deepEqual(
    result.repositories.map((r) => ({
      slug: `${r.owner}/${r.repo}`,
      visibility: r.visibility,
      ownerType: r.ownerType,
      host: r.host,
    })),
    [
      {
        slug: "acme-org/platform",
        visibility: "internal",
        ownerType: "Organization",
        host: "acme.ghe.com",
      },
      { slug: "alice/dotfiles", visibility: "private", ownerType: "User", host: "acme.ghe.com" },
      { slug: "extra/manual", visibility: undefined, ownerType: undefined, host: "acme.ghe.com" },
    ],
  );
  assert.ok(requestedRoutes.some((u) => u.includes("/user/repos?")));
});

test("resolveDiscoveryMode classifies org, user, enterprise, multi, and configured modes", () => {
  assert.equal(resolveDiscoveryMode([{ kind: "org", login: "acme" }]), "org");
  assert.equal(resolveDiscoveryMode([{ kind: "user", login: "alice" }]), "user");
  assert.equal(resolveDiscoveryMode([{ kind: "enterprise", slug: "ent" }]), "enterprise");
  assert.equal(
    resolveDiscoveryMode([
      { kind: "org", login: "acme" },
      { kind: "user", login: "alice" },
    ]),
    "multi",
  );
  assert.equal(resolveDiscoveryMode([]), "configured");
});

test("mergeRediscoveredRepos preserves targets for failed org, user, and enterprise sources", () => {
  const previous = [
    { owner: "alpha", repo: "svc", ownerType: "Organization" as const },
    { owner: "beta", repo: "api", ownerType: "Organization" as const },
    { owner: "alice", repo: "tool", ownerType: "User" as const },
  ];
  const discovered = [{ owner: "beta", repo: "api", ownerType: "Organization" as const }];

  const preservedOrg = mergeRediscoveredRepos(previous, discovered, [
    { repository: "org:alpha", message: "HTTP 502" },
  ]);
  assert.deepEqual(
    preservedOrg.map((r) => `${r.owner}/${r.repo}`),
    ["alpha/svc", "beta/api"],
  );

  const preservedEnt = mergeRediscoveredRepos(previous, discovered, [
    { repository: "enterprise:acme-ent", message: "timeout" },
  ]);
  assert.deepEqual(
    preservedEnt.map((r) => `${r.owner}/${r.repo}`),
    ["alice/tool", "alpha/svc", "beta/api"],
  );
});

test("refreshMonitoredTargets preserves failed-source repos and retries on the next cycle", async () => {
  let alphaCalls = 0;
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes("/orgs/alpha/repos")) {
      alphaCalls += 1;
      if (alphaCalls === 2) return new Response("bad gateway", { status: 502 });
      return new Response(
        JSON.stringify([{ name: "svc", owner: { login: "alpha", type: "Organization" } }]),
        { status: 200 },
      );
    }
    if (url.includes("/orgs/beta/repos")) {
      return new Response(
        JSON.stringify([{ name: "api", owner: { login: "beta", type: "Organization" } }]),
        { status: 200 },
      );
    }
    return new Response("not found", { status: 404 });
  };

  const client = createGitHubEtagClient({ fetchImpl, token: "tok", maxRetries: 0 });
  const configProvider = createFakeConfigProvider(new Set(["alpha/svc", "beta/api"]));
  const state: RefreshTargetsState = { discoveredRepos: [], lastDiscoverySucceeded: false };
  const conventionByRepo = new Map();
  const sources: readonly DiscoverySource[] = [
    { kind: "org", login: "alpha" },
    { kind: "org", login: "beta" },
  ];

  const cycle1 = await refreshMonitoredTargets({
    client,
    configProvider,
    sources,
    explicitRepos: [],
    conventionByRepo,
    state,
    cycleCount: 1,
    discoveryIntervalCycles: 5,
    shouldLoadExplicitConfig: false,
    token: "tok",
    cycleErrors: [],
  });
  assert.deepEqual(
    cycle1.map((r) => `${r.owner}/${r.repo}`),
    ["alpha/svc", "beta/api"],
  );
  assert.equal(state.lastDiscoverySucceeded, true);

  const cycle6Errors: { repository: string; message: string }[] = [];
  const cycle6 = await refreshMonitoredTargets({
    client,
    configProvider,
    sources,
    explicitRepos: [],
    conventionByRepo,
    state,
    cycleCount: 6,
    discoveryIntervalCycles: 5,
    shouldLoadExplicitConfig: false,
    token: "tok",
    cycleErrors: cycle6Errors,
  });
  assert.deepEqual(
    cycle6.map((r) => `${r.owner}/${r.repo}`),
    ["alpha/svc", "beta/api"],
  );
  assert.equal(state.lastDiscoverySucceeded, false);
  assert.ok(cycle6Errors.some((e) => e.repository === "org:alpha"));

  const cycle7 = await refreshMonitoredTargets({
    client,
    configProvider,
    sources,
    explicitRepos: [],
    conventionByRepo,
    state,
    cycleCount: 7,
    discoveryIntervalCycles: 5,
    shouldLoadExplicitConfig: false,
    token: "tok",
    cycleErrors: [],
  });
  assert.deepEqual(
    cycle7.map((r) => `${r.owner}/${r.repo}`),
    ["alpha/svc", "beta/api"],
  );
  assert.equal(alphaCalls, 3);
  assert.equal(state.lastDiscoverySucceeded, true);
});

test("refreshMonitoredTargets reports a failed single source under the source it queried", async () => {
  const client = createGitHubEtagClient({
    fetchImpl: async () => new Response("bad gateway", { status: 502 }),
    token: "tok",
    maxRetries: 0,
  });
  const cycleErrors: { repository: string; message: string }[] = [];
  await refreshMonitoredTargets({
    client,
    configProvider: createFakeConfigProvider(new Set()),
    org: "alpha",
    sources: [{ kind: "org", login: "beta" }],
    explicitRepos: [],
    conventionByRepo: new Map(),
    state: { discoveredRepos: [], lastDiscoverySucceeded: false },
    cycleCount: 1,
    discoveryIntervalCycles: 5,
    shouldLoadExplicitConfig: false,
    token: "tok",
    cycleErrors,
  });
  assert.deepEqual(
    cycleErrors.map((e) => e.repository),
    ["org:beta"],
  );
});

test("a repository typed with different letter case is monitored once under its GitHub name", async () => {
  const client = createGitHubEtagClient({
    token: "tok",
    fetchImpl: async () =>
      new Response(JSON.stringify([{ name: "svc", owner: { login: "acme" } }]), { status: 200 }),
  });
  const typed = { owner: "Acme", repo: "SVC", maxConcurrent: 3 };
  const configProvider = createFakeConfigProvider(new Set(["acme/svc"]));
  const names = (repos: readonly { readonly owner: string; readonly repo: string }[]) =>
    repos.map((r) => `${r.owner}/${r.repo}`);

  const discovered = await discoverAccountRepositories({
    client,
    configProvider,
    sources: [
      { kind: "explicit", repos: [typed] },
      { kind: "org", login: "acme" },
      { kind: "explicit", repos: [typed] },
    ],
  });
  assert.deepEqual(names(discovered.repositories), ["acme/svc"]);

  const conventionByRepo = new Map();
  const targets = await refreshMonitoredTargets({
    client,
    configProvider,
    org: "acme",
    explicitRepos: [typed],
    conventionByRepo,
    state: { discoveredRepos: [], lastDiscoverySucceeded: false },
    cycleCount: 1,
    discoveryIntervalCycles: 5,
    shouldLoadExplicitConfig: true,
    token: "tok",
    cycleErrors: [],
  });
  assert.deepEqual(names(targets), ["acme/svc"]);
  assert.equal(targets[0]?.maxConcurrent, 3);
  assert.deepEqual([...conventionByRepo.keys()], ["acme/svc"]);
});

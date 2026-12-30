import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";

import { createGitHubEtagClient } from "./github-etag-client.ts";
import {
  createCredentialRouter,
  createGitHubInstanceTransport,
  DEFAULT_GITHUB_API_VERSION,
  DEFAULT_GITHUB_HOST,
  resolveGitHubHostConfig,
} from "./github-transport.ts";
import { resolveLocalRepoCloneDir } from "./local-worktree-collector.ts";
import { initializeDaemonDeps } from "./monitor-daemon-helpers.ts";

test("resolveGitHubHostConfig derives github.com, GHEC data residency, and GHES URLs", () => {
  const pub = resolveGitHubHostConfig();
  assert.equal(pub.host, DEFAULT_GITHUB_HOST);
  assert.equal(pub.apiBaseUrl, "https://api.github.com");
  assert.equal(pub.webBaseUrl, "https://github.com");
  assert.equal(pub.apiVersion, DEFAULT_GITHUB_API_VERSION);
  assert.equal(pub.apiVersion, "2022-11-28");

  const ghecDr = resolveGitHubHostConfig({ host: "acme.ghe.com" });
  assert.equal(ghecDr.host, "acme.ghe.com");
  assert.equal(ghecDr.apiBaseUrl, "https://api.acme.ghe.com");
  assert.equal(ghecDr.webBaseUrl, "https://acme.ghe.com");

  const ghes = resolveGitHubHostConfig({ host: "git.internal.example", apiVersion: "2026-03-10" });
  assert.equal(ghes.host, "git.internal.example");
  assert.equal(ghes.apiBaseUrl, "https://git.internal.example/api/v3");
  assert.equal(ghes.webBaseUrl, "https://git.internal.example");
  assert.equal(ghes.graphqlUrl, "https://git.internal.example/api/graphql");
  assert.equal(ghes.apiVersion, "2026-03-10");

  assert.throws(() => resolveGitHubHostConfig({ host: "bad host/path" }), RangeError);
});

test("GHES postGraphql routes to /api/graphql on both transport and ETag client", async () => {
  const seenUrls: string[] = [];
  const fetchImpl: typeof fetch = async (input) => {
    seenUrls.push(String(input));
    return Response.json({ data: { viewer: { login: "octo" } } });
  };

  const transport = createGitHubInstanceTransport({
    host: "git.internal.example",
    credentials: createCredentialRouter({ defaultToken: { token: "tok", source: "explicit" } }),
    fetchImpl,
  });
  await transport.postGraphql("query { viewer { login } }", {});

  const client = createGitHubEtagClient({
    host: "git.internal.example",
    apiBaseUrl: transport.config.apiBaseUrl,
    token: "tok",
    fetchImpl,
  });
  await client.postGraphql("query { viewer { login } }", {});

  assert.deepEqual(seenUrls, [
    "https://git.internal.example/api/graphql",
    "https://git.internal.example/api/graphql",
  ]);
});

test("createGitHubEtagClient reports hasToken=true when credentialRouter is configured without static token", async () => {
  const seenAuth: (string | undefined)[] = [];
  const fetchImpl: typeof fetch = async (_input, init) => {
    const hdrs = (init?.headers ?? {}) as Record<string, string>;
    seenAuth.push(hdrs.authorization);
    return Response.json({ ok: true });
  };
  const router = createCredentialRouter({ tokensByOwner: { acme: "owner-scoped-token" } });
  const client = createGitHubEtagClient({ token: null, credentialRouter: router, fetchImpl });

  assert.equal(client.hasToken, true);
  await client.getJson("/repos/acme/app");
  assert.equal(seenAuth[0], "Bearer owner-scoped-token");
});

test("createCredentialRouter routes owner > host > default > fallback tokens", async () => {
  const router = createCredentialRouter({
    defaultToken: { token: "default-tok", source: "env" },
    tokensByHost: { "acme.ghe.com": "host-tok" },
    tokensByOwner: { beta: "owner-tok" },
  });

  const ownerRes = await router.resolveFor({ host: "acme.ghe.com", owner: "BETA" });
  assert.equal(ownerRes.token, "owner-tok");
  assert.equal(ownerRes.source, "owner-token");

  const hostRes = await router.resolveFor({ host: "acme.ghe.com", owner: "alpha" });
  assert.equal(hostRes.token, "host-tok");
  assert.equal(hostRes.source, "host-token");

  const defRes = await router.resolveFor({ host: "github.com", owner: "alpha" });
  assert.equal(defRes.token, "default-tok");
  assert.equal(defRes.source, "env");
});

test("GH_TOKEN fallback stays on GitHub-operated hosts while explicit overrides reach other hosts", async (t) => {
  const savedEnv = { ...process.env };
  t.after(() => {
    process.env = savedEnv;
  });
  process.env.GH_TOKEN = "github-tok";
  delete process.env.GH_ENTERPRISE_TOKEN;

  const seenAuth: (string | undefined)[] = [];
  const fetchImpl: typeof fetch = async (_input, init) => {
    seenAuth.push(((init?.headers ?? {}) as Record<string, string>).authorization);
    return new Response("{}", { status: 200 });
  };
  const request = { routePath: "/repos/acme/web", method: "GET", owner: "acme" } as const;

  await assert.rejects(
    createGitHubInstanceTransport({ host: "git.internal.example", fetchImpl }).requestJson(request),
    /git\.internal\.example/u,
  );
  assert.deepEqual(seenAuth, []);

  for (const host of [undefined, "acme.ghe.com"]) {
    await createGitHubInstanceTransport({ host, fetchImpl }).requestJson(request);
  }
  assert.deepEqual(seenAuth, ["Bearer github-tok", "Bearer github-tok"]);

  seenAuth.length = 0;
  const { client, transport } = initializeDaemonDeps({
    options: {
      repos: [],
      githubHost: "git.internal.example",
      cacheFilePath: null,
      fetchImpl,
      credentialRouter: createCredentialRouter({ tokensByOwner: { acme: "owner-tok" } }),
    },
    nowMs: Date.now,
    budgetReserve: 0,
    onWarning: () => undefined,
    onLimit: () => undefined,
  });
  await client.getJson("/repos/acme/web");
  await transport.requestJson(request);
  assert.deepEqual(seenAuth, ["Bearer owner-tok", "Bearer owner-tok"]);
  await assert.rejects(client.getJson("/repos/other/web"), /git\.internal\.example/u);
  assert.equal(seenAuth.length, 2);
});

test("createGitHubInstanceTransport sends X-GitHub-Api-Version, supports per-call override, and scrubs secrets", async () => {
  const seenHeaders: Record<string, string>[] = [];
  const seenUrls: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    seenUrls.push(String(input));
    seenHeaders.push((init?.headers ?? {}) as Record<string, string>);
    if (String(input).includes("/fail")) {
      return new Response("boom", { status: 500 });
    }
    return Response.json({ ok: true });
  };

  const transport = createGitHubInstanceTransport({
    host: "acme.ghe.com",
    credentials: createCredentialRouter({
      defaultToken: { token: "ghp_supersecret1234567890abcd", source: "explicit" },
    }),
    fetchImpl,
  });

  assert.equal(transport.buildWebUrl("acme/web/pull/7"), "https://acme.ghe.com/acme/web/pull/7");

  const res1 = await transport.requestJson({
    routePath: "/repos/acme/web",
    method: "GET",
    owner: "acme",
  });
  assert.equal(res1.status, 200);
  assert.equal(seenUrls[0], "https://api.acme.ghe.com/repos/acme/web");
  assert.equal(seenHeaders[0]?.["x-github-api-version"], "2022-11-28");
  assert.equal(seenHeaders[0]?.authorization, "Bearer ghp_supersecret1234567890abcd");

  await transport.requestJson({
    routePath: "/repos/acme/web",
    method: "GET",
    apiVersion: "2026-03-10",
  });
  assert.equal(seenHeaders[1]?.["x-github-api-version"], "2026-03-10");

  await assert.rejects(
    () => transport.requestJson({ routePath: "/fail", method: "POST", body: {} }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.ok(!error.message.includes("ghp_supersecret"));
      return true;
    },
  );
});

test("postGraphql redacts the token of the requested owner from a GraphQL error and keeps the rest", async () => {
  const transport = createGitHubInstanceTransport({
    credentials: createCredentialRouter({
      defaultToken: { token: "default-value-1", source: "explicit" },
      tokensByOwner: { acme: "owner-value-2" },
    }),
    fetchImpl: async () =>
      Response.json({ errors: [{ message: "Field 'x' rejected owner-value-2" }, {}] }),
  });
  await assert.rejects(transport.postGraphql("query { x }", {}, { owner: "acme" }), {
    message: "GitHub GraphQL error: Field 'x' rejected [REDACTED]; unknown",
  });
});

const BROKEN_GRAPHQL_ANSWERS = [
  ["a text", "zq81-private-body"],
  ["a list", []],
  ["null", null],
  ["an object without data", { ok: true }],
  ["data that is null", { data: null }],
  ["data that is a list", { data: [] }],
] as const;

for (const [kind, answer] of BROKEN_GRAPHQL_ANSWERS) {
  test(`both clients refuse a GraphQL answer that is ${kind} and do not quote it`, async () => {
    const fetchImpl: typeof fetch = async () => Response.json(answer);
    const credentials = createCredentialRouter({
      defaultToken: { token: "tok", source: "explicit" },
    });
    const clients = [
      createGitHubInstanceTransport({ credentials, fetchImpl }),
      createGitHubEtagClient({ token: "tok", fetchImpl }),
    ];
    for (const client of clients) {
      await assert.rejects(client.postGraphql("query { x }", {}), (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /^GitHub GraphQL answer has no data object\. Fix: /u);
        assert.doesNotMatch(error.message, /zq81/u);
        return true;
      });
    }
  });
}

test("a GraphQL error entry that is not an object counts as unknown in both clients", async () => {
  const fetchImpl: typeof fetch = async () => Response.json({ errors: [null, { message: 7 }] });
  const credentials = createCredentialRouter({
    defaultToken: { token: "tok", source: "explicit" },
  });
  const message = "GitHub GraphQL error: unknown; unknown";
  await assert.rejects(
    createGitHubInstanceTransport({ credentials, fetchImpl }).postGraphql("query { x }", {}),
    { message },
  );
  await assert.rejects(
    createGitHubEtagClient({ token: "tok", fetchImpl }).postGraphql("query { x }", {}),
    { message },
  );
});

test("requestJson names the route and never quotes a response body that is not JSON", async () => {
  const transport = createGitHubInstanceTransport({
    credentials: createCredentialRouter({ defaultToken: { token: "tok", source: "explicit" } }),
    fetchImpl: async () => new Response("zq81-private-body"),
  });
  await assert.rejects(
    transport.requestJson({ routePath: "/repos/acme/web", method: "GET" }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /\/repos\/acme\/web .+ Fix: .+ Not a fix: /u);
      assert.doesNotMatch(error.message, /zq81/u);
      return true;
    },
  );
});

test("createGitHubEtagClient sends X-GitHub-Api-Version header with default and per-call override", async () => {
  const seenVersions: (string | undefined)[] = [];
  const fetchImpl: typeof fetch = async (_input, init) => {
    const hdrs = (init?.headers ?? {}) as Record<string, string>;
    seenVersions.push(hdrs["x-github-api-version"]);
    return Response.json({ ok: true });
  };

  const client = createGitHubEtagClient({ fetchImpl, token: "test-token" });
  await client.getJson("/repos/acme/app");
  await client.getJson("/repos/acme/app/rules/branches/main", { apiVersion: "2026-03-10" });

  assert.deepEqual(seenVersions, ["2022-11-28", "2026-03-10"]);
});

test("resolveLocalRepoCloneDir honors configured GitHub host directory before fallback", () => {
  const root = "/tmp/ghq-root";
  const gheClone = path.join(root, "acme.ghe.com", "acme", "svc");
  const resolved = resolveLocalRepoCloneDir(
    root,
    { owner: "acme", repo: "svc" },
    (p) => p === path.join(gheClone, ".git"),
    "acme.ghe.com",
  );
  assert.equal(resolved, gheClone);
});

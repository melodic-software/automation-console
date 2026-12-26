import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  parseAndValidateContextRepos,
  parseAndValidatePrefetchUrls,
  parseVerifiedRepoMeta,
} from "./ad-hoc-context-resolve.ts";
import { AD_HOC_DISPATCH_INPUT_KEYS } from "./ad-hoc-dispatch-route.ts";
import { type DashboardSnapshot, startDashboardServer } from "./dashboard-server.ts";
import { createTransportHilMutationClient } from "./hil-github-client.ts";
import { fetchGitHubEntityViaGh } from "./terminal/github-entity-fetch.ts";
import { parseAutomationPreviewMarkers } from "./terminal/github-preview-markers.ts";

function makeSnapshot(repos: readonly string[]): DashboardSnapshot {
  return {
    status: {
      observedAt: "2026-12-26T02:00:00Z",
      repositories: repos.map((repository) => ({
        repository,
        pullRequests: [],
        issues: [],
        workflowRuns: [],
        labels: [],
      })),
      summary: { repoCount: repos.length, totalPrs: 0, totalIssues: 0, totalRuns: 0 },
    },
    bottlenecks: { items: [], summary: { total: 0 } },
    traces: { traces: [] },
    worktrees: null,
    budget: { totalRequests: 0, conditionalHits: 0, limit: 5000, remaining: 5000 },
    history: { snapshots: [] },
    repoConventions: [],
  } as unknown as DashboardSnapshot;
}

async function startAdHocServer(
  repoMetaMap: Readonly<
    Record<
      string,
      {
        readonly id: number;
        readonly full_name: string;
        readonly private: boolean;
        readonly visibility: string;
      }
    >
  >,
) {
  const dispatched: Array<{
    readonly repository: string;
    readonly workflow: string;
    readonly ref: string;
    readonly inputs: Readonly<Record<string, string>>;
  }> = [];
  const mutationClient = createTransportHilMutationClient({
    async requestJson({ routePath, method, body }) {
      if (method === "GET" && routePath.startsWith("/repos/")) {
        const slug = routePath.slice("/repos/".length).toLowerCase();
        const found = repoMetaMap[slug];
        if (!found) throw new Error(`HTTP 404 for ${slug}`);
        return { status: 200, data: found as never };
      }
      if (method === "POST" && routePath.endsWith("/dispatches")) {
        const m = /^\/repos\/([^/]+\/[^/]+)\/actions\/workflows\/([^/]+)\/dispatches$/u.exec(
          routePath,
        );
        const payload = body as { ref: string; inputs: Record<string, string> };
        dispatched.push({
          repository: decodeURIComponent(m?.[1] ?? ""),
          workflow: decodeURIComponent(m?.[2] ?? ""),
          ref: payload.ref,
          inputs: payload.inputs,
        });
        return {
          status: 204,
          data: {
            workflow_run_id: 987654,
            html_url: "https://github.com/acme/app/actions/runs/987654",
          } as never,
        };
      }
      throw new Error(`Unexpected ${method} ${routePath}`);
    },
    async postGraphql() {
      throw new Error("GraphQL not expected");
    },
  });

  const server = await startDashboardServer({
    getSnapshot: () => makeSnapshot(["acme/private-app", "acme/public-app"]),
    hil: {
      enabled: true,
      allowDispatch: true,
      allowedRepositories: ["acme/private-app", "acme/public-app", "acme/unknown-target"],
      allowedWorkflows: ["on-ad-hoc-agent.yml", "run-checks.yml"],
      mutationClient,
    },
  });
  return { server, csrf: server.csrfToken, dispatched };
}

test("ad-hoc context validators enforce same-owner slugs, https-only prefetch URLs, and verified repo IDs", () => {
  const okRepos = parseAndValidateContextRepos(
    ["acme/prompts", "acme/app", "acme/prompts", "acme/.github"],
    "acme/app",
  );
  assert.deepEqual(okRepos, { ok: true, repos: ["acme/prompts", "acme/.github"] });

  assert.equal(parseAndValidateContextRepos(["other/repo"], "acme/app").ok, false);
  assert.equal(parseAndValidateContextRepos(["acme/.."], "acme/app").ok, false);
  assert.equal(parseAndValidateContextRepos(["acme/."], "acme/app").ok, false);
  assert.equal(
    parseAndValidateContextRepos(
      ["acme/a", "acme/b", "acme/c", "acme/d", "acme/e", "acme/f"],
      "acme/app",
    ).ok,
    false,
  );

  const okUrls = parseAndValidatePrefetchUrls(
    "https://docs.github.com/en/actions\nhttps://raw.githubusercontent.com/melodic-software/agent-prompts/0123456789abcdef0123456789abcdef01234567/ROOT.md",
  );
  assert.equal(okUrls.ok, true);
  if (okUrls.ok) assert.equal(okUrls.urls.length, 2);

  assert.equal(parseAndValidatePrefetchUrls(["http://docs.github.com"]).ok, false);
  assert.equal(parseAndValidatePrefetchUrls(["https://user:pass@docs.github.com"]).ok, false);
  assert.equal(parseAndValidatePrefetchUrls(["not-a-url"]).ok, false);

  const meta = parseVerifiedRepoMeta("acme/prompts", {
    id: 4242,
    full_name: "acme/prompts",
    private: false,
    visibility: "public",
  });
  assert.equal(meta.id, 4242);
  const missingVis = parseVerifiedRepoMeta("acme/prompts", { id: 4242, full_name: "acme/prompts" });
  assert.equal(missingVis.isPrivate, true);
  assert.equal(missingVis.visibility, "private");
  assert.throws(() => parseVerifiedRepoMeta("acme/prompts", { id: 4242 }));
  assert.throws(() =>
    parseVerifiedRepoMeta("acme/prompts", { id: 4242, full_name: "acme/renamed" }),
  );
  assert.throws(() => parseVerifiedRepoMeta("acme/prompts", { id: 0, full_name: "acme/prompts" }));
});

test("POST /api/ad-hoc/dispatch resolves verified context_repo_ids, enforces visibility, and fails closed", async () => {
  const { server, csrf, dispatched } = await startAdHocServer({
    "acme/private-app": {
      id: 100,
      full_name: "acme/private-app",
      private: true,
      visibility: "private",
    },
    "acme/public-app": {
      id: 101,
      full_name: "acme/public-app",
      private: false,
      visibility: "public",
    },
    "acme/prompts": { id: 201, full_name: "acme/prompts", private: false, visibility: "public" },
    "acme/secrets-lib": {
      id: 202,
      full_name: "acme/secrets-lib",
      private: true,
      visibility: "private",
    },
    "acme/unknown-vis": {
      id: 203,
      full_name: "acme/unknown-vis",
    } as never,
    "acme/unknown-target": {
      id: 102,
      full_name: "acme/unknown-target",
    } as never,
  });
  const post = (path: string, body: unknown) =>
    fetch(`${server.url}${path}`, {
      method: "POST",
      headers: {
        Origin: server.url,
        "Content-Type": "application/json",
        "X-Console-Token": csrf,
      },
      body: JSON.stringify(body),
    });

  try {
    const privRes = await post("/api/ad-hoc/dispatch", {
      repository: "acme/private-app",
      mode: "readonly",
      capability: "scan-architecture",
      contextRepos: ["acme/prompts", "acme/secrets-lib"],
      prefetchUrls: ["https://docs.github.com/en/actions"],
    });
    assert.equal(privRes.status, 202);
    const privJson = (await privRes.json()) as {
      contextRepos: string[];
      contextRepoIds: number[];
      prefetchUrls: string[];
      workflowRunId: number;
    };
    assert.deepEqual(privJson.contextRepos, ["acme/prompts", "acme/secrets-lib"]);
    assert.deepEqual(privJson.contextRepoIds, [201, 202]);
    assert.equal(privJson.workflowRunId, 987654);
    assert.equal(dispatched[0]?.workflow, "on-ad-hoc-agent.yml");
    assert.equal(dispatched[0]?.inputs.context_repos, "acme/prompts,acme/secrets-lib");
    assert.equal(dispatched[0]?.inputs.context_repo_ids, "201,202");
    assert.equal(dispatched[0]?.inputs.prefetch_urls, "https://docs.github.com/en/actions");

    const pubRes = await post("/api/ad-hoc/dispatch", {
      repository: "acme/public-app",
      mode: "readonly",
      taskInstructions: "Inspect sibling public repo",
      contextRepos: ["acme/prompts"],
    });
    assert.equal(pubRes.status, 202);
    assert.equal(dispatched[1]?.inputs.context_repos, "acme/prompts");
    assert.equal(
      dispatched[1]?.inputs.context_repo_ids,
      undefined,
      "public caller must omit explicit context_repo_ids per prepare-prefetch contract",
    );

    const visBlocked = await post("/api/ad-hoc/dispatch", {
      repository: "acme/public-app",
      mode: "readonly",
      capability: "simplify-code",
      contextRepos: ["acme/secrets-lib"],
    });
    assert.equal(visBlocked.status, 400);

    const unknownVisBlocked = await post("/api/ad-hoc/dispatch", {
      repository: "acme/public-app",
      mode: "readonly",
      capability: "simplify-code",
      contextRepos: ["acme/unknown-vis"],
    });
    assert.equal(unknownVisBlocked.status, 400);

    const lookupFail = await post("/api/ad-hoc/dispatch", {
      repository: "acme/private-app",
      mode: "readonly",
      capability: "simplify-code",
      contextRepos: ["acme/does-not-exist"],
    });
    assert.equal(lookupFail.status, 502);

    const badUrl = await post("/api/ad-hoc/dispatch", {
      repository: "acme/private-app",
      mode: "readonly",
      capability: "simplify-code",
      prefetchUrls: ["http://insecure.example.com"],
    });
    assert.equal(badUrl.status, 400);

    const callerMissingVis = await post("/api/ad-hoc/dispatch", {
      repository: "acme/unknown-target",
      mode: "readonly",
      capability: "simplify-code",
      contextRepos: ["acme/secrets-lib"],
    });
    assert.equal(callerMissingVis.status, 502);

    const disallowedAdHocKey = await post("/api/ad-hoc/dispatch", {
      repository: "acme/private-app",
      mode: "readonly",
      capability: "simplify-code",
      inputs: { "simulated-spend": "1" },
    });
    assert.equal(disallowedAdHocKey.status, 400);

    const wrongWf = await post("/api/hil/dispatch", {
      repository: "acme/private-app",
      workflow: "run-checks.yml",
      ref: "main",
      inputs: { context_repos: "acme/prompts" },
    });
    assert.equal(wrongWf.status, 400);

    const hilBadRepo = await post("/api/hil/dispatch", {
      repository: "acme/private-app",
      workflow: "on-ad-hoc-agent.yml",
      ref: "main",
      inputs: { mode: "readonly", context_repos: "other/private-repo" },
    });
    assert.equal(hilBadRepo.status, 400);

    const hilSpoofedIds = await post("/api/hil/dispatch", {
      repository: "acme/private-app",
      workflow: "on-ad-hoc-agent.yml",
      ref: "main",
      inputs: { mode: "readonly", context_repo_ids: "123" },
    });
    assert.equal(hilSpoofedIds.status, 400);

    const hilBadUrl = await post("/api/hil/dispatch", {
      repository: "acme/private-app",
      workflow: "on-ad-hoc-agent.yml",
      ref: "main",
      inputs: { mode: "readonly", prefetch_urls: "http://evil.example" },
    });
    assert.equal(hilBadUrl.status, 400);

    const multilinePrefetch = await post("/api/hil/dispatch", {
      repository: "acme/private-app",
      workflow: "on-ad-hoc-agent.yml",
      ref: "main",
      inputs: {
        mode: "readonly",
        context_repos: "acme/prompts",
        context_repo_ids: "999999",
        prefetch_urls: "https://docs.github.com/en/actions\r\nhttps://nodejs.org/api/fs.html",
      },
    });
    assert.equal(multilinePrefetch.status, 202);
    assert.equal(dispatched[2]?.inputs.context_repo_ids, "201");
    assert.equal(
      dispatched[2]?.inputs.prefetch_urls,
      "https://docs.github.com/en/actions,https://nodejs.org/api/fs.html",
    );
    assert.equal(dispatched.length, 3);
  } finally {
    await server.close();
  }
});

test("parseAutomationPreviewMarkers and fetchGitHubEntityViaGh hydrate verified live previews only", async () => {
  const markers = parseAutomationPreviewMarkers([
    {
      kind: "comment",
      author: "bot",
      createdAt: "2026-12-26T01:00:00Z",
      body: "<!-- automation-preview:v1 provider=cloudflare-pages url=https://old.demo.pages.dev sha=1111111 -->",
    },
    {
      kind: "comment",
      author: "attacker",
      createdAt: "2026-12-26T01:01:00Z",
      body: [
        "<!-- automation-preview:v1 provider=evil url=https://evil.example.com sha=2222222 -->",
        "<!-- automation-preview:v1 provider=cloudflare-pages url=http://pr-1.demo.pages.dev sha=3333333 -->",
        "<!-- automation-preview:v1 provider=cloudflare-pages url=https://user:pass@pr-1.demo.pages.dev sha=4444444 -->",
        "<!-- automation-preview:v1 provider=cloudflare-pages url=https://pages.dev/foo sha=5555555 -->",
      ].join("\n"),
    },
    {
      kind: "comment",
      author: "github-actions[bot]",
      createdAt: "2026-12-26T02:00:00Z",
      body: "Deployed preview:\n<!-- automation-preview:v1 sha=abcdef1234567890 url=https://pr-42.demo.pages.dev/app provider=cloudflare-pages -->",
    },
  ]);

  assert.equal(markers.length, 2);
  assert.equal(markers[0]?.provider, "cloudflare-pages");
  assert.equal(markers[0]?.url, "https://pr-42.demo.pages.dev/app");
  assert.equal(markers[0]?.sha, "abcdef1234567890");

  const makeRealisticPrExec = (params: {
    readonly number: number;
    readonly title: string;
    readonly body?: string;
    readonly viewComments: readonly Record<string, unknown>[];
    readonly graphqlComments?: readonly Record<string, unknown>[] | null;
    readonly graphqlReviews?: readonly Record<string, unknown>[];
  }) => {
    return async (_file: string, args: readonly string[]) => {
      if (args[0] === "api" && args[1] === "graphql") {
        if (params.graphqlComments === null) throw new Error("graphql unavailable");
        return {
          stdout: JSON.stringify({
            data: {
              repository: {
                pullRequest: {
                  body: params.body ?? "",
                  author: { __typename: "User", login: "kyle-sexton" },
                  authorAssociation: "MEMBER",
                  comments: { nodes: params.graphqlComments ?? [] },
                  reviews: { nodes: params.graphqlReviews ?? [] },
                },
              },
            },
          }),
          stderr: "",
        };
      }
      return {
        stdout: JSON.stringify({
          number: params.number,
          title: params.title,
          state: "OPEN",
          url: `https://github.com/acme/demo/pull/${params.number}`,
          body: params.body ?? "",
          labels: [],
          comments: params.viewComments,
        }),
        stderr: "",
      };
    };
  };

  const prEntity = await fetchGitHubEntityViaGh(
    "pull_request",
    "acme/demo",
    42,
    makeRealisticPrExec({
      number: 42,
      title: "Prototype PR",
      body: "Preview ready",
      viewComments: [
        {
          author: { login: "github-actions" },
          authorAssociation: "NONE",
          createdAt: "2026-12-26T02:00:00Z",
          body: "<!-- automation-preview:v1 provider=cloudflare-pages url=https://pr-42.demo.pages.dev sha=deadbeef01 -->",
        },
      ],
      graphqlComments: [
        {
          author: { __typename: "Bot", login: "github-actions" },
          authorAssociation: "NONE",
          createdAt: "2026-12-26T02:00:00Z",
          body: "<!-- automation-preview:v1 provider=cloudflare-pages url=https://pr-42.demo.pages.dev sha=deadbeef01 -->",
        },
      ],
    }),
  );

  assert.equal(prEntity.previews?.length, 1);
  assert.equal(prEntity.previews?.[0]?.url, "https://pr-42.demo.pages.dev/");
  assert.equal(prEntity.previews?.[0]?.sha, "deadbeef01");
  assert.equal(prEntity.previews?.[0]?.trusted, true);

  const previewClient = (await import(
    new URL("./client/prototype-preview-live.js", import.meta.url).href
  )) as {
    detectPreviewState: (entity: unknown) => {
      detectedLive: boolean;
      detectedMode: string;
      tunnel: string;
      pages: string;
      livePreview: { provider: string; url: string; sha: string } | null;
    };
    renderLivePreviewCard: (preview: { provider: string; url: string; sha: string }) => {
      className: string;
      attrs: Map<string, string>;
      children: unknown[];
    };
  };

  const state = previewClient.detectPreviewState(prEntity);
  assert.equal(state.detectedLive, true);
  assert.equal(state.detectedMode, "pages");
  assert.equal(state.pages, "https://pr-42.demo.pages.dev/");
  assert.deepEqual(state.livePreview, {
    provider: "cloudflare-pages",
    url: "https://pr-42.demo.pages.dev/",
    sha: "deadbeef01",
    author: "github-actions",
    trusted: true,
  });

  const redosPayload = `<!-- automation-preview:v1 ${" ".repeat(60_000)}`;
  const t0 = performance.now();
  assert.deepEqual(parseAutomationPreviewMarkers([], redosPayload), []);
  const clientRedos = previewClient.detectPreviewState({
    repository: "acme/demo",
    number: 1,
    body: redosPayload,
    activity: [],
  });
  assert.equal(clientRedos.livePreview, null);
  assert.ok(performance.now() - t0 < 250, "unterminated whitespace marker must scan linearly");

  const longComments = [
    {
      author: { __typename: "Bot", login: "github-actions" },
      authorAssociation: "NONE",
      createdAt: "2026-12-26T00:00:00Z",
      body: `${"x".repeat(5000)}\n<!-- automation-preview:v1 provider=cloudflare-pages url=https://sticky.demo.pages.dev sha=0123456 -->`,
    },
    ...Array.from({ length: 45 }, (_, idx) => ({
      author: { __typename: "User", login: "reviewer" },
      authorAssociation: "NONE",
      createdAt: `2026-12-26T01:${String(idx).padStart(2, "0")}:00Z`,
      body: `Regular review comment #${idx}`,
    })),
  ];
  const busyPr = await fetchGitHubEntityViaGh(
    "pull_request",
    "acme/demo",
    88,
    makeRealisticPrExec({
      number: 88,
      title: "Busy PR",
      viewComments: longComments.map((c) => ({ ...c, author: { login: c.author.login } })),
      graphqlComments: longComments,
    }),
  );
  assert.equal(busyPr.previews?.[0]?.url, "https://sticky.demo.pages.dev/");
  assert.equal(busyPr.previews?.[0]?.trusted, true);

  const spoofed = previewClient.detectPreviewState({
    repository: "acme/demo",
    number: 99,
    body: "https://evil.example/?q=pages.dev http://evil.pages.dev https://evil.example/?q=127.0.0.1:4173",
    activity: [],
  });
  assert.equal(spoofed.detectedLive, false);
  assert.equal(spoofed.livePreview, null);
  assert.equal(spoofed.pages, "https://pr-99.demo.pages.dev");

  const tunnelWins = previewClient.detectPreviewState({
    repository: "acme/demo",
    number: 77,
    body: "Older preview https://pr-77.demo.pages.dev",
    activity: [
      {
        body: "<!-- automation-preview:v1 provider=cloudflare-tunnel url=https://fresh.trycloudflare.com sha=abcdef1 -->",
      },
    ],
  });
  assert.equal(tunnelWins.detectedMode, "tunnel");
  assert.equal(tunnelWins.tunnel, "https://fresh.trycloudflare.com/");
  assert.equal(tunnelWins.livePreview?.provider, "cloudflare-tunnel");

  const g = globalThis as Record<string, unknown>;
  const prevDoc = g.document;
  const makeNode = (tag: string) => {
    const node = {
      tagName: tag.toUpperCase(),
      className: "",
      textContent: "",
      href: "",
      target: "",
      rel: "",
      title: "",
      attrs: new Map<string, string>(),
      children: [] as unknown[],
      setAttribute(k: string, v: string) {
        node.attrs.set(k, v);
      },
      append(...kids: unknown[]) {
        node.children.push(...kids);
      },
      appendChild(kid: unknown) {
        node.children.push(kid);
        return kid;
      },
    };
    return node;
  };
  g.document = { createElement: makeNode };
  try {
    assert.ok(state.livePreview);
    const card = previewClient.renderLivePreviewCard(state.livePreview);
    assert.equal(card.className, "proto-live-card");
    assert.equal(card.attrs.get("data-live-preview-card"), "true");
    const link = card.children[1] as ReturnType<typeof makeNode>;
    assert.equal(link.href, "https://pr-42.demo.pages.dev/");
    assert.equal(link.target, "_blank");
    assert.equal(link.rel, "noopener noreferrer");
  } finally {
    g.document = prevDoc;
  }
});

function findRepoRoot(startDir: string): string {
  let dir = startDir;
  while (!existsSync(path.join(dir, "package.json"))) {
    const parent = path.dirname(dir);
    if (parent === dir) throw new Error("Unable to locate repository root");
    dir = parent;
  }
  return dir;
}

test("on-ad-hoc-agent.yml declares every forwarded /api/ad-hoc/dispatch input key", () => {
  const repoRoot = findRepoRoot(path.dirname(new URL(import.meta.url).pathname));
  const wfPath = path.join(repoRoot, ".github/workflows/on-ad-hoc-agent.yml");
  const yaml = readFileSync(wfPath, "utf8");
  const lines = yaml.split(/\r?\n/u);
  const inputsIdx = lines.findIndex((line) => /^\s{4}inputs:\s*$/u.test(line));
  assert.ok(inputsIdx >= 0, "workflow_dispatch.inputs block must exist");
  const declared = new Set<string>();
  for (let i = inputsIdx + 1; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (/^\S/u.test(line)) break;
    const match = /^\s{6}([a-zA-Z0-9_-]+):\s*$/u.exec(line);
    if (match?.[1]) declared.add(match[1]);
  }
  for (const key of AD_HOC_DISPATCH_INPUT_KEYS) {
    assert.equal(
      declared.has(key),
      true,
      `on-ad-hoc-agent.yml must declare workflow_dispatch input "${key}"`,
    );
  }
});

test("preview markers harden bot trust via GraphQL actor type, chronological sorting, trust precedence, and tunnel hostname matching", async () => {
  const bareFallbackPr = await fetchGitHubEntityViaGh(
    "pull_request",
    "acme/demo",
    101,
    async (_file, args) => {
      if (args[0] === "api" && args[1] === "graphql") throw new Error("graphql unavailable");
      return {
        stdout: JSON.stringify({
          number: 101,
          title: "GraphQL unavailable fails closed on bare login",
          state: "OPEN",
          url: "https://github.com/acme/demo/pull/101",
          body: "",
          labels: [],
          comments: [
            {
              author: { login: "github-actions" },
              authorAssociation: "NONE",
              createdAt: "2026-12-26T01:00:00Z",
              body: "<!-- automation-preview:v1 provider=cloudflare-pages url=https://bare.demo.pages.dev sha=aaaaaaa -->",
            },
          ],
        }),
        stderr: "",
      };
    },
  );
  assert.equal(bareFallbackPr.previews?.length, 1);
  assert.equal(bareFallbackPr.previews?.[0]?.trusted, false);

  const reviewVsCommentPr = await fetchGitHubEntityViaGh(
    "pull_request",
    "acme/demo",
    102,
    async (_file, args) => {
      if (args[0] === "api" && args[1] === "graphql") {
        return {
          stdout: JSON.stringify({
            data: {
              repository: {
                pullRequest: {
                  body: "",
                  author: { __typename: "User", login: "kyle-sexton" },
                  authorAssociation: "MEMBER",
                  comments: {
                    nodes: [
                      {
                        author: { __typename: "Bot", login: "github-actions" },
                        authorAssociation: "NONE",
                        createdAt: "2026-12-26T03:00:00Z",
                        body: "<!-- automation-preview:v1 provider=cloudflare-pages url=https://newer-comment.demo.pages.dev sha=bbbbbbb -->",
                      },
                    ],
                  },
                  reviews: {
                    nodes: [
                      {
                        author: { __typename: "Bot", login: "melodic-automation-lanes" },
                        authorAssociation: "CONTRIBUTOR",
                        submittedAt: "2026-12-26T01:00:00Z",
                        body: "<!-- automation-preview:v1 provider=cloudflare-pages url=https://older-review.demo.pages.dev sha=aaaaaaa -->",
                      },
                    ],
                  },
                },
              },
            },
          }),
          stderr: "",
        };
      }
      return {
        stdout: JSON.stringify({
          number: 102,
          title: "Review vs comment timestamp ordering",
          state: "OPEN",
          url: "https://github.com/acme/demo/pull/102",
          body: "",
          labels: [],
          comments: [
            {
              author: { login: "github-actions" },
              authorAssociation: "NONE",
              createdAt: "2026-12-26T03:00:00Z",
              body: "<!-- automation-preview:v1 provider=cloudflare-pages url=https://newer-comment.demo.pages.dev sha=bbbbbbb -->",
            },
          ],
          reviews: [
            {
              author: { login: "melodic-automation-lanes" },
              authorAssociation: "CONTRIBUTOR",
              submittedAt: "2026-12-26T01:00:00Z",
              body: "<!-- automation-preview:v1 provider=cloudflare-pages url=https://older-review.demo.pages.dev sha=aaaaaaa -->",
            },
          ],
        }),
        stderr: "",
      };
    },
  );
  assert.equal(reviewVsCommentPr.previews?.[0]?.url, "https://newer-comment.demo.pages.dev/");
  assert.equal(reviewVsCommentPr.previews?.[0]?.sha, "bbbbbbb");
  assert.equal(reviewVsCommentPr.previews?.[0]?.trusted, true);
  assert.equal(reviewVsCommentPr.previews?.[1]?.url, "https://older-review.demo.pages.dev/");
  assert.equal(reviewVsCommentPr.previews?.[1]?.trusted, true);

  const trustPrecedencePr = await fetchGitHubEntityViaGh(
    "pull_request",
    "acme/demo",
    103,
    async (_file, args) => {
      if (args[0] === "api" && args[1] === "graphql") {
        return {
          stdout: JSON.stringify({
            data: {
              repository: {
                pullRequest: {
                  body: "",
                  author: { __typename: "User", login: "kyle-sexton" },
                  authorAssociation: "MEMBER",
                  comments: {
                    nodes: [
                      {
                        author: { __typename: "Bot", login: "github-actions" },
                        authorAssociation: "NONE",
                        createdAt: "2026-12-26T01:00:00Z",
                        body: "<!-- automation-preview:v1 provider=cloudflare-pages url=https://genuine.demo.pages.dev sha=1111111 -->",
                      },
                      {
                        author: { __typename: "User", login: "github-actions" },
                        authorAssociation: "NONE",
                        createdAt: "2026-12-26T02:00:00Z",
                        body: "<!-- automation-preview:v1 provider=cloudflare-pages url=https://genuine.demo.pages.dev sha=9999999 -->",
                      },
                      {
                        author: { __typename: "User", login: "external-user" },
                        authorAssociation: "NONE",
                        createdAt: "2026-12-26T03:00:00Z",
                        body: "<!-- automation-preview:v1 provider=cloudflare-pages url=https://attacker.demo.pages.dev sha=8888888 -->",
                      },
                    ],
                  },
                  reviews: { nodes: [] },
                },
              },
            },
          }),
          stderr: "",
        };
      }
      return {
        stdout: JSON.stringify({
          number: 103,
          title: "Untrusted comments cannot displace trusted bot preview",
          state: "OPEN",
          url: "https://github.com/acme/demo/pull/103",
          body: "",
          labels: [],
          comments: [
            {
              author: { login: "github-actions" },
              authorAssociation: "NONE",
              createdAt: "2026-12-26T01:00:00Z",
              body: "<!-- automation-preview:v1 provider=cloudflare-pages url=https://genuine.demo.pages.dev sha=1111111 -->",
            },
          ],
        }),
        stderr: "",
      };
    },
  );
  assert.equal(trustPrecedencePr.previews?.length, 2);
  assert.equal(trustPrecedencePr.previews?.[0]?.url, "https://genuine.demo.pages.dev/");
  assert.equal(trustPrecedencePr.previews?.[0]?.sha, "1111111");
  assert.equal(trustPrecedencePr.previews?.[0]?.trusted, true);
  assert.equal(trustPrecedencePr.previews?.[1]?.url, "https://attacker.demo.pages.dev/");
  assert.equal(trustPrecedencePr.previews?.[1]?.trusted, false);

  const previewClient = (await import(
    new URL("./client/prototype-preview-live.js", import.meta.url).href
  )) as {
    detectPreviewState: (entity: unknown) => {
      detectedMode: string;
      pages: string;
      tunnel: string;
      livePreview: { url: string; sha: string; trusted: boolean } | null;
    };
  };

  const clientPrefersTrusted = previewClient.detectPreviewState({
    repository: "acme/demo",
    number: 103,
    body: "",
    activity: [],
    previews: [
      {
        provider: "cloudflare-pages",
        url: "https://attacker.demo.pages.dev/",
        sha: "8888888",
        author: "external-user",
        trusted: false,
      },
      {
        provider: "cloudflare-pages",
        url: "https://genuine.demo.pages.dev/",
        sha: "1111111",
        author: "github-actions[bot]",
        trusted: true,
      },
    ],
  });
  assert.equal(clientPrefersTrusted.livePreview?.url, "https://genuine.demo.pages.dev/");
  assert.equal(clientPrefersTrusted.livePreview?.sha, "1111111");
  assert.equal(clientPrefersTrusted.livePreview?.trusted, true);

  const pagesWithTunnelQuery = previewClient.detectPreviewState({
    repository: "acme/demo",
    number: 104,
    body: "",
    activity: [],
    previews: [
      {
        provider: "cloudflare-pages",
        url: "https://pr-1.demo.pages.dev/?from=x.trycloudflare.com",
        sha: "abcdef1",
        author: "github-actions[bot]",
        trusted: true,
      },
    ],
  });
  assert.equal(pagesWithTunnelQuery.detectedMode, "pages");
  assert.equal(pagesWithTunnelQuery.pages, "https://pr-1.demo.pages.dev/?from=x.trycloudflare.com");
  assert.equal(pagesWithTunnelQuery.tunnel, "https://preview-104.trycloudflare.com");
});

test("preview allowlist accepts 4-label *.workers.dev and 3+-label *.melodicsoftware.com while rejecting apex/3-label workers.dev, http, and creds", async () => {
  const markers = parseAutomationPreviewMarkers([
    {
      kind: "comment",
      author: "github-actions[bot]",
      createdAt: "2026-12-26T04:00:00Z",
      body: [
        "<!-- automation-preview:v1 provider=cloudflare-workers-assets url=https://pr-42-melodic-previews-public.ksexton.workers.dev/app sha=1234567 -->",
        "<!-- automation-preview:v1 provider=cloudflare-workers-assets url=https://preview.melodicsoftware.com/demo sha=2345678 -->",
        "<!-- automation-preview:v1 provider=cloudflare-workers-assets url=https://pr-42.previews.melodicsoftware.com sha=3456789 -->",
        "<!-- automation-preview:v1 provider=cloudflare-workers-assets url=https://ksexton.workers.dev sha=4567890 -->",
        "<!-- automation-preview:v1 provider=cloudflare-workers-assets url=https://workers.dev sha=5678901 -->",
        "<!-- automation-preview:v1 provider=cloudflare-workers-assets url=https://melodicsoftware.com sha=6789012 -->",
        "<!-- automation-preview:v1 provider=cloudflare-workers-assets url=http://pr-42-melodic-previews-public.ksexton.workers.dev sha=7890123 -->",
        "<!-- automation-preview:v1 provider=cloudflare-workers-assets url=https://user:pass@pr-42-melodic-previews-public.ksexton.workers.dev sha=8901234 -->",
        "<!-- automation-preview:v1 provider=cloudflare-workers-assets url=https://evilmelodicsoftware.com sha=9012345 -->",
      ].join("\n"),
    },
  ]);

  assert.deepEqual(
    markers.map((m) => ({ provider: m.provider, url: m.url, sha: m.sha, trusted: m.trusted })),
    [
      {
        provider: "cloudflare-workers-assets",
        url: "https://pr-42.previews.melodicsoftware.com/",
        sha: "3456789",
        trusted: true,
      },
      {
        provider: "cloudflare-workers-assets",
        url: "https://preview.melodicsoftware.com/demo",
        sha: "2345678",
        trusted: true,
      },
      {
        provider: "cloudflare-workers-assets",
        url: "https://pr-42-melodic-previews-public.ksexton.workers.dev/app",
        sha: "1234567",
        trusted: true,
      },
    ],
  );

  const previewClient = (await import(
    new URL("./client/prototype-preview-live.js", import.meta.url).href
  )) as {
    detectPreviewState: (entity: unknown) => {
      detectedLive: boolean;
      detectedMode: string;
      pages: string;
      tunnel: string;
      livePreview: { provider: string; url: string; sha: string; trusted: boolean } | null;
    };
    renderLivePreviewCard: (preview: {
      provider: string;
      url: string;
      sha: string;
      trusted: boolean;
    }) => {
      children: Array<{ children: Array<{ textContent: string }> }>;
    };
  };

  const workersPreview = previewClient.detectPreviewState({
    repository: "acme/demo",
    number: 201,
    body: "",
    activity: [
      {
        body: "<!-- automation-preview:v1 provider=cloudflare-workers-assets url=https://pr-201-melodic-previews-public.ksexton.workers.dev/?from=x.trycloudflare.com sha=abcdef1 -->",
      },
    ],
  });
  assert.equal(workersPreview.detectedLive, true);
  assert.equal(workersPreview.detectedMode, "pages");
  assert.equal(
    workersPreview.pages,
    "https://pr-201-melodic-previews-public.ksexton.workers.dev/?from=x.trycloudflare.com",
  );
  assert.equal(workersPreview.livePreview?.provider, "cloudflare-workers-assets");

  const rejectedWorkers = previewClient.detectPreviewState({
    repository: "acme/demo",
    number: 202,
    body: "https://ksexton.workers.dev https://workers.dev https://melodicsoftware.com http://a-b.ksexton.workers.dev https://user:pass@a-b.ksexton.workers.dev https://evil.example/?q=a.b.workers.dev",
    activity: [],
  });
  assert.equal(rejectedWorkers.detectedLive, false);
  assert.equal(rejectedWorkers.livePreview, null);

  const fallbackWorkers = previewClient.detectPreviewState({
    repository: "acme/demo",
    number: 203,
    body: "Live preview: https://issue-203-melodic-previews-private.ksexton.workers.dev/index.html",
    activity: [],
  });
  assert.equal(fallbackWorkers.detectedLive, true);
  assert.equal(fallbackWorkers.detectedMode, "pages");
  assert.equal(
    fallbackWorkers.pages,
    "https://issue-203-melodic-previews-private.ksexton.workers.dev/index.html",
  );

  const g = globalThis as Record<string, unknown>;
  const prevDoc = g.document;
  g.document = {
    createElement: (tag: string) => {
      const node = {
        tagName: tag.toUpperCase(),
        className: "",
        textContent: "",
        href: "",
        target: "",
        rel: "",
        title: "",
        children: [] as unknown[],
        setAttribute() {},
        append(...kids: unknown[]) {
          node.children.push(...kids);
        },
        appendChild(kid: unknown) {
          node.children.push(kid);
          return kid;
        },
      };
      return node;
    },
  };
  try {
    const card = previewClient.renderLivePreviewCard({
      provider: "cloudflare-workers-assets",
      url: "https://pr-201-melodic-previews-public.ksexton.workers.dev/",
      sha: "abcdef1",
      trusted: true,
    });
    assert.equal(card.children[0]?.children[0]?.textContent, "Hosted preview");
    assert.equal(card.children[0]?.children[1]?.textContent, "cloudflare-workers-assets");
  } finally {
    g.document = prevDoc;
  }
});

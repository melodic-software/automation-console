import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import { parseLifecycleEvent } from "../../shared/contracts/telemetry.ts";
import {
  formatHilFieldHint,
  formatHilReadOnlyNotice,
  formatHilRepoAllowlistHint,
  HIL_CONFIG_FLAGS,
  HIL_REPO_NOT_ALLOWLISTED_MESSAGE,
} from "../../shared/hil-hints.ts";
import { type DashboardSnapshot, startDashboardServer } from "./dashboard-server.ts";
import { createTransportHilMutationClient } from "./hil-github-client.ts";
import { fetchGitHubEntityViaGh } from "./terminal/github-entity-fetch.ts";
import { extractFallbackPreviewUrls } from "./terminal/github-preview-fallback.ts";
import { parseAutomationPreviewMarkers } from "./terminal/github-preview-markers.ts";

function makeSnapshot(observedAt: string, cycleCount: number): DashboardSnapshot {
  return {
    status: {
      observedAt,
      repositories: [
        {
          repository: "acme/app",
          pullRequests: [],
          issues: [],
          workflowRuns: [],
          labels: [],
        },
      ],
      summary: { repoCount: 1, totalPrs: 0, totalIssues: 0, totalRuns: 0 },
    },
    bottlenecks: { items: [], summary: { total: 0 } },
    traces: { traces: [] },
    worktrees: null,
    budget: { totalRequests: 0, conditionalHits: 0, limit: 5000, remaining: 5000 },
    history: { snapshots: [] },
    repoConventions: [],
    collector: { cycleCount },
  } as unknown as DashboardSnapshot;
}

async function readSseUntil(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  predicate: (buf: string) => boolean,
  timeoutMs = 2000,
): Promise<string> {
  const decoder = new TextDecoder();
  let buf = "";
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const remaining = Math.max(10, deadline - Date.now());
    const next = await Promise.race([
      reader.read(),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), remaining)),
    ]);
    if (!next || next.done) break;
    buf += decoder.decode(next.value, { stream: true });
    if (predicate(buf)) return buf;
  }
  return buf;
}

test("shared HIL hint helpers and client preview modules eliminate stale --hil-repo-only text and parser duplication", () => {
  assert.match(HIL_CONFIG_FLAGS, /--hil-org/u);
  assert.match(HIL_CONFIG_FLAGS, /AUTOMATION_CONSOLE_HIL_ORG/u);
  assert.match(HIL_CONFIG_FLAGS, /--hil-repo/u);
  assert.match(formatHilRepoAllowlistHint("acme/app"), /--hil-org acme/u);
  assert.match(formatHilRepoAllowlistHint("acme/app"), /AUTOMATION_CONSOLE_HIL_ORG/u);
  assert.match(formatHilRepoAllowlistHint("acme/app"), /--hil-repo acme\/app/u);
  assert.match(HIL_REPO_NOT_ALLOWLISTED_MESSAGE, /--hil-org/u);
  assert.match(formatHilFieldHint("a workflow"), /AUTOMATION_CONSOLE_HIL_ORG/u);
  assert.match(formatHilReadOnlyNotice("dispatch"), /--hil-org/u);

  const clientDir = path.resolve(import.meta.dirname, "client");
  const liveClientSrc = readFileSync(path.join(clientDir, "prototype-preview-live.js"), "utf8");
  assert.doesNotMatch(liveClientSrc, /automation-preview:v1/u);
  assert.doesNotMatch(liveClientSrc, /workers\.dev|pages\.dev|trycloudflare\.com/u);
  assert.doesNotMatch(liveClientSrc, /127\.0\.0\.1:4173/u);

  const previewClientSrc = readFileSync(path.join(clientDir, "prototype-preview.js"), "utf8");
  assert.match(previewClientSrc, /id:\s*"hosted"/u);
  assert.doesNotMatch(previewClientSrc, /id:\s*"pages"/u);
  assert.doesNotMatch(previewClientSrc, /--hil-repo required/u);
});

test("server preview SSOT parses lifecycle attributes and excludes unmarked melodicsoftware.com links from fallback URLs", () => {
  const markers = parseAutomationPreviewMarkers([
    {
      kind: "comment",
      author: "github-actions[bot]",
      createdAt: "2026-12-26T05:00:00Z",
      body: [
        "<!-- automation-preview:v1 provider=cloudflare-workers-assets url=https://demo.melodic-software.workers.dev/ sha=abcdef1 lifecycle=persistent -->",
        "<!-- automation-preview:v1 provider=cloudflare-workers-assets url=https://pr-9-melodic-previews-public.melodic-software.workers.dev/ sha=1234567 lifecycle=ephemeral -->",
        "<!-- automation-preview:v1 provider=cloudflare-workers-assets url=https://pr-10.melodicsoftware.com/ sha=7654321 lifecycle=bogus -->",
      ].join("\n"),
    },
  ]);
  assert.equal(markers.length, 3);
  assert.equal(markers[0]?.lifecycle, undefined);
  assert.equal(markers[1]?.lifecycle, "ephemeral");
  assert.equal(markers[2]?.lifecycle, "persistent");

  const fallback = extractFallbackPreviewUrls(
    {
      body: "Docs: https://www.melodicsoftware.com/docs and old tunnel https://old-body.trycloudflare.com",
      author: { login: "maintainer" },
      authorAssociation: "MEMBER",
      comments: [
        {
          author: { login: "github-actions[bot]" },
          createdAt: "2026-12-26T01:00:00Z",
          body: "Expired tunnel: https://expired-1.trycloudflare.com",
        },
        {
          author: { login: "github-actions[bot]" },
          createdAt: "2026-12-26T05:00:00Z",
          body: "Fresh replacement tunnel: https://fresh-42.trycloudflare.com",
        },
        {
          author: { login: "outsider" },
          authorAssociation: "NONE",
          createdAt: "2026-12-26T06:00:00Z",
          body: "Phishing tunnel: https://attacker.trycloudflare.com and https://evil.demo.pages.dev",
        },
      ],
    },
    [],
  );
  assert.deepEqual(fallback, {
    tunnel: "https://fresh-42.trycloudflare.com/",
    tunnelTrusted: true,
    tunnelEmbeddable: false,
    hosted: "https://evil.demo.pages.dev/",
    hostedTrusted: false,
    hostedEmbeddable: false,
  });

  const bodyBeatsOutsider = extractFallbackPreviewUrls(
    {
      body: "PR author preview: https://pr-body.demo.pages.dev",
      author: { login: "maintainer" },
      authorAssociation: "MEMBER",
      comments: [
        {
          author: { login: "outsider" },
          authorAssociation: "NONE",
          createdAt: "2026-12-26T07:00:00Z",
          body: "Hijack preview: https://outsider.demo.pages.dev",
        },
      ],
    },
    [],
  );
  assert.deepEqual(bodyBeatsOutsider, {
    hosted: "https://pr-body.demo.pages.dev/",
    hostedTrusted: true,
    hostedEmbeddable: false,
  });

  const t0 = performance.now();
  assert.equal(extractFallbackPreviewUrls({ body: "http://".repeat(9000) }, []), undefined);
  assert.equal(extractFallbackPreviewUrls({ body: "https://".repeat(9000) }, []), undefined);
  assert.equal(extractFallbackPreviewUrls({ body: "https://x ".repeat(13_000) }, []), undefined);
  assert.equal(extractFallbackPreviewUrls({ body: "http://x ".repeat(13_000) }, []), undefined);
  assert.ok(
    performance.now() - t0 < 150,
    "repeated scheme payloads must scan linearly in one pass",
  );

  assert.deepEqual(
    extractFallbackPreviewUrls(
      {
        body: "İ https://unicode-ok.demo.pages.dev and http://127.0.0.1/no-port and http://127.0.0.1:4173/ok",
        author: { login: "outsider" },
        authorAssociation: "NONE",
      },
      [],
    ),
    {
      hosted: "https://unicode-ok.demo.pages.dev/",
      hostedTrusted: false,
      hostedEmbeddable: false,
      local: "http://127.0.0.1:4173/ok",
      localTrusted: false,
      localEmbeddable: false,
    },
  );
});

test("fetchGitHubEntityViaGh hydrates GraphQL trust for unmarked fallback URLs and client syncPrivacyBadge warns on untrusted links", async () => {
  const entity = await fetchGitHubEntityViaGh("pull_request", "acme/demo", 301, async (_, args) => {
    if (args[0] === "api" && args[1] === "graphql") {
      return {
        stdout: JSON.stringify({
          data: {
            repository: {
              pullRequest: {
                body: "Stale body preview: https://stale-body.demo.pages.dev",
                author: { __typename: "User", login: "maintainer" },
                authorAssociation: "MEMBER",
                comments: {
                  nodes: [
                    {
                      author: { __typename: "Bot", login: "github-actions" },
                      authorAssociation: "NONE",
                      createdAt: "2026-12-26T02:00:00Z",
                      body: "Bot preview: https://bot-live.demo.pages.dev",
                    },
                    {
                      author: { __typename: "User", login: "outsider" },
                      authorAssociation: "NONE",
                      createdAt: "2026-12-26T03:00:00Z",
                      body: "Spoofed: https://outsider.demo.pages.dev and http://127.0.0.1:9999/x",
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
        number: 301,
        title: "Unmarked fallback trust",
        state: "OPEN",
        url: "https://github.com/acme/demo/pull/301",
        body: "Stale body preview: https://stale-body.demo.pages.dev",
        labels: [],
        comments: [
          {
            author: { login: "github-actions" },
            authorAssociation: "NONE",
            createdAt: "2026-12-26T02:00:00Z",
            body: "Bot preview: https://bot-live.demo.pages.dev",
          },
          {
            author: { login: "outsider" },
            authorAssociation: "NONE",
            createdAt: "2026-12-26T03:00:00Z",
            body: "Spoofed: https://outsider.demo.pages.dev and http://127.0.0.1:9999/x",
          },
        ],
      }),
      stderr: "",
    };
  });

  assert.deepEqual(entity.previewUrls, {
    hosted: "https://bot-live.demo.pages.dev/",
    hostedTrusted: true,
    hostedEmbeddable: false,
    local: "http://127.0.0.1:9999/x",
    localTrusted: false,
    localEmbeddable: false,
  });

  const previewClient = (await import(
    new URL("./client/prototype-preview-live.js", import.meta.url).href
  )) as {
    detectPreviewState: (e: unknown) => {
      trustedSlots: Record<"local" | "tunnel" | "hosted", boolean>;
    };
    syncPrivacyBadge: (
      badge: { textContent: string; className: string },
      spec: { privacy: string; tone: string },
      modeKey: "local" | "tunnel" | "hosted",
      hasUrl: boolean,
      trustedSlots: Record<"local" | "tunnel" | "hosted", boolean>,
    ) => void;
  };

  const state = previewClient.detectPreviewState(entity);
  assert.deepEqual(state.trustedSlots, { local: false, tunnel: false, hosted: true });

  const overridden = previewClient.detectPreviewState({
    previewUrls: { hosted: "https://outsider.demo.pages.dev/", hostedTrusted: false },
    previews: [
      {
        provider: "cloudflare-workers-assets",
        url: "https://trusted.sub.workers.dev/",
        sha: "abcdef1",
        mode: "hosted",
        trusted: true,
      },
    ],
  });
  assert.equal(overridden.trustedSlots.hosted, true);

  const badge = { textContent: "", className: "" };
  const hostedSpec = { privacy: "Access-gated", tone: "info" };
  previewClient.syncPrivacyBadge(badge, hostedSpec, "hosted", true, {
    local: false,
    tunnel: false,
    hosted: false,
  });
  assert.match(badge.textContent, /Unverified external link/u);
  assert.equal(badge.className, "badge badge-warn");

  previewClient.syncPrivacyBadge(badge, hostedSpec, "hosted", true, state.trustedSlots);
  assert.equal(badge.textContent, "Access-gated");
  assert.equal(badge.className, "badge badge-info");

  previewClient.syncPrivacyBadge(
    badge,
    { privacy: "Localhost only", tone: "ok" },
    "local",
    true,
    state.trustedSlots,
  );
  assert.match(badge.textContent, /Unverified external link/u);
  assert.equal(badge.className, "badge badge-warn");

  previewClient.syncPrivacyBadge(badge, hostedSpec, "hosted", false, {
    local: false,
    tunnel: false,
    hosted: false,
  });
  assert.equal(badge.textContent, "Access-gated");
  assert.equal(badge.className, "badge badge-info");

  const outsideGraphqlWindow = await fetchGitHubEntityViaGh(
    "pull_request",
    "acme/demo",
    302,
    async (_, args) => {
      if (args[0] === "api" && args[1] === "graphql") {
        return {
          stdout: JSON.stringify({
            data: {
              repository: {
                pullRequest: {
                  body: "",
                  author: { __typename: "User", login: "maintainer" },
                  authorAssociation: "MEMBER",
                  comments: {
                    nodes: [
                      {
                        author: { __typename: "User", login: "reviewer" },
                        authorAssociation: "MEMBER",
                        createdAt: "2026-12-26T05:00:00Z",
                        body: "Recent comment without preview link",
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
          number: 302,
          title: "Busy PR with older preview outside last-100 GraphQL window",
          state: "OPEN",
          url: "https://github.com/acme/demo/pull/302",
          body: "",
          labels: [],
          comments: [
            {
              author: { login: "github-actions" },
              authorAssociation: "NONE",
              createdAt: "2026-12-26T01:00:00Z",
              body: "Older preview: https://older-comment.demo.pages.dev",
            },
          ],
        }),
        stderr: "",
      };
    },
  );
  assert.deepEqual(outsideGraphqlWindow.previewUrls, {
    hosted: "https://older-comment.demo.pages.dev/",
    hostedTrusted: false,
    hostedEmbeddable: false,
  });
});

test("all HIL write routes trigger non-blocking refresh, emit SSE lifecycle + snapshot.updated, and return --hil-org hints on 403", async () => {
  let observedAt = "2026-12-26T22:00:00Z";
  let cycleCount = 1;
  const refreshedRepos: string[] = [];
  let shouldThrowOnRefresh = false;

  const mutationClient = createTransportHilMutationClient({
    async requestJson({ routePath, method }) {
      if (method === "GET" && routePath === "/repos/acme/app") {
        return {
          status: 200,
          data: { id: 100, full_name: "acme/app", private: true, visibility: "private" } as never,
        };
      }
      if (method === "POST" && routePath.endsWith("/dispatches")) {
        return { status: 204, data: { workflow_run_id: 501 } as never };
      }
      if (method === "POST" && routePath.endsWith("/labels")) {
        return { status: 200, data: [] as never };
      }
      if (method === "POST" && routePath.endsWith("/cancel")) {
        return { status: 202, data: {} as never };
      }
      throw new Error(`Unexpected ${method} ${routePath}`);
    },
    async postGraphql() {
      throw new Error("GraphQL not expected");
    },
  });

  const server = await startDashboardServer({
    getSnapshot: () => makeSnapshot(observedAt, cycleCount),
    snapshotWatchIntervalMs: 0,
    heartbeatIntervalMs: 0,
    triggerRepoRefresh: (repo) => {
      refreshedRepos.push(repo);
      if (shouldThrowOnRefresh) throw new Error("refresh failure must not fail HTTP POST");
    },
    hil: {
      enabled: true,
      allowDispatch: true,
      allowSignal: true,
      allowedRepositories: ["acme/app"],
      allowedWorkflows: ["on-ad-hoc-agent.yml", "run-checks.yml"],
      allowedLabels: ["do-not-merge"],
      mutationClient,
    },
    hilEntityClient: {
      createIssue: async ({ repository, title, labels }) => ({
        repository,
        number: 77,
        title,
        url: "https://github.com/acme/app/issues/77",
        labels,
      }),
      postAsyncResume: async () => undefined,
      fetchJobDetails: async () => ({
        name: "Run Checks",
        workflowName: "CI",
        workflowPath: ".github/workflows/ci.yml",
        runJobNames: ["Run Checks"],
      }),
      rerunJob: async () => undefined,
    },
  });

  const sseAc = new AbortController();
  const sseRes = await fetch(`${server.url}/api/events`, { signal: sseAc.signal });
  assert.equal(sseRes.status, 200);
  assert.ok(sseRes.body);
  const reader = sseRes.body.getReader();

  const post = (route: string, body: unknown) =>
    fetch(`${server.url}${route}`, {
      method: "POST",
      headers: {
        Origin: server.url,
        "Content-Type": "application/json",
        "X-Console-Token": server.csrfToken,
      },
      body: JSON.stringify(body),
    });

  try {
    const forbidden = await post("/api/hil/dispatch", {
      repository: "other/repo",
      workflow: "run-checks.yml",
    });
    assert.equal(forbidden.status, 403);
    const forbiddenBody = (await forbidden.json()) as { hint?: string };
    assert.match(forbiddenBody.hint ?? "", /--hil-org other/u);
    assert.match(forbiddenBody.hint ?? "", /AUTOMATION_CONSOLE_HIL_ORG/u);

    const forbiddenEntity = await fetch(`${server.url}/api/entity/pr?repo=other%2Frepo&number=1`, {
      headers: { Origin: server.url },
    });
    assert.equal(forbiddenEntity.status, 403);
    const forbiddenEntityBody = (await forbiddenEntity.json()) as { error?: string };
    assert.match(forbiddenEntityBody.error ?? "", /--hil-org/u);

    assert.equal(
      (
        await post("/api/hil/dispatch", {
          repository: "acme/app",
          workflow: "run-checks.yml",
        })
      ).status,
      202,
    );
    assert.equal(
      (
        await post("/api/ad-hoc/dispatch", {
          repository: "acme/app",
          mode: "readonly",
          capability: "simplify-code",
        })
      ).status,
      202,
    );
    assert.equal(
      (
        await post("/api/hil/signal", {
          repository: "acme/app",
          targetKind: "pull_request",
          targetNumber: 12,
          action: "add-label",
          label: "do-not-merge",
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await post("/api/hil/issue", {
          repository: "acme/app",
          title: "Track write-through SSE",
          body: "body",
          labels: [],
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await post("/api/hil/async-resume", {
          repository: "acme/app",
          targetKind: "pull_request",
          targetNumber: 12,
          decision: "approve",
          comment: "Ship it",
        })
      ).status,
      200,
    );
    shouldThrowOnRefresh = true;
    assert.equal(
      (
        await post("/api/hil/rerun-job", {
          repository: "acme/app",
          jobId: 9001,
        })
      ).status,
      202,
    );
    assert.equal(
      (
        await post("/api/hil/cancel-run", {
          repository: "acme/app",
          runId: 501,
        })
      ).status,
      202,
    );

    assert.equal(refreshedRepos.length, 7);
    assert.ok(refreshedRepos.every((r) => r === "acme/app"));

    const mutationStream = await readSseUntil(
      reader,
      (buf) =>
        buf.includes("hil-create-issue") &&
        buf.includes("hil-async-resume") &&
        buf.includes("hil-rerun-job") &&
        buf.includes("hil-cancel-run"),
    );
    assert.match(mutationStream, /hil-create-issue/u);
    assert.match(mutationStream, /hil-async-resume/u);
    assert.match(mutationStream, /hil-rerun-job/u);
    assert.match(mutationStream, /hil-cancel-run/u);
    assert.doesNotMatch(
      mutationStream,
      /event: snapshot\.updated/u,
      "mutations must not emit premature snapshot.updated before a real snapshot changes",
    );
    const dataLines = mutationStream
      .split("\n")
      .filter((line) => line.startsWith("data: "))
      .map((line) => JSON.parse(line.slice("data: ".length)) as Record<string, unknown>);
    assert.ok(dataLines.length >= 7, "expected at least 7 emitted HIL lifecycle SSE events");
    for (const rawEvent of dataLines) {
      const parsed = parseLifecycleEvent(rawEvent);
      assert.equal(parsed.schemaVersion, 1);
      assert.ok(parsed.traceparent.length > 0);
      assert.ok(parsed.runRef.id.length > 0);
    }

    observedAt = "2026-12-26T22:01:00Z";
    cycleCount = 2;
    server.notifySnapshotUpdated();
    const pushedStream = await readSseUntil(reader, (buf) => buf.includes("2026-12-26T22:01:00Z"));
    assert.match(pushedStream, /event: snapshot\.updated/u);
    assert.match(pushedStream, /2026-12-26T22:01:00Z/u);
  } finally {
    sseAc.abort();
    reader.releaseLock();
    await server.close();
  }
});

test("preview allowlist accepts 4-label *.workers.dev and 3+-label *.melodicsoftware.com while rejecting apex/3-label workers.dev, http, and creds", async () => {
  const markers = parseAutomationPreviewMarkers([
    {
      kind: "comment",
      author: "github-actions[bot]",
      createdAt: "2026-12-26T04:00:00Z",
      body: [
        "<!-- automation-preview:v1 provider=cloudflare-workers-assets url=https://pr-42-melodic-previews-public.ksexton.workers.dev/app sha=1234567 lifecycle=ephemeral -->",
        "<!-- automation-preview:v1 provider=cloudflare-workers-assets url=https://preview.melodicsoftware.com/demo sha=2345678 lifecycle=persistent -->",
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
    markers.map((m) => ({
      provider: m.provider,
      url: m.url,
      sha: m.sha,
      mode: m.mode,
      lifecycle: m.lifecycle,
      trusted: m.trusted,
    })),
    [
      {
        provider: "cloudflare-workers-assets",
        url: "https://pr-42.previews.melodicsoftware.com/",
        sha: "3456789",
        mode: "hosted",
        lifecycle: undefined,
        trusted: true,
      },
      {
        provider: "cloudflare-workers-assets",
        url: "https://preview.melodicsoftware.com/demo",
        sha: "2345678",
        mode: "hosted",
        lifecycle: "persistent",
        trusted: true,
      },
      {
        provider: "cloudflare-workers-assets",
        url: "https://pr-42-melodic-previews-public.ksexton.workers.dev/app",
        sha: "1234567",
        mode: "hosted",
        lifecycle: "ephemeral",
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
      hosted: string;
      tunnel: string;
      livePreview: {
        provider: string;
        url: string;
        sha: string;
        lifecycle: string;
        trusted: boolean;
      } | null;
    };
    renderLivePreviewCard: (preview: {
      provider: string;
      url: string;
      sha: string;
      lifecycle?: string;
      trusted: boolean;
    }) => {
      children: Array<{ children: Array<{ textContent: string }> }>;
    };
  };

  const workersMarkers = parseAutomationPreviewMarkers([
    {
      kind: "comment",
      author: "github-actions[bot]",
      createdAt: "2026-12-26T02:00:00Z",
      body: "<!-- automation-preview:v1 provider=cloudflare-workers-assets url=https://pr-201-melodic-previews-public.ksexton.workers.dev/?from=x.trycloudflare.com sha=abcdef1 lifecycle=persistent -->",
    },
  ]);
  const workersPreview = previewClient.detectPreviewState({
    repository: "acme/demo",
    number: 201,
    previews: workersMarkers,
  });
  assert.equal(workersPreview.detectedLive, true);
  assert.equal(workersPreview.detectedMode, "hosted");
  assert.equal(
    workersPreview.hosted,
    "https://pr-201-melodic-previews-public.ksexton.workers.dev/?from=x.trycloudflare.com",
  );
  assert.equal(workersPreview.livePreview?.provider, "cloudflare-workers-assets");
  assert.equal(workersPreview.livePreview?.lifecycle, "persistent");

  const rejectedBody =
    "https://ksexton.workers.dev https://workers.dev https://melodicsoftware.com https://www.melodicsoftware.com/blog http://a-b.ksexton.workers.dev https://user:pass@a-b.ksexton.workers.dev https://evil.example/?q=a.b.workers.dev";
  assert.equal(extractFallbackPreviewUrls({ body: rejectedBody }, []), undefined);

  const fallbackUrls = extractFallbackPreviewUrls(
    {
      body: "Live preview: https://issue-203-melodic-previews-private.ksexton.workers.dev/index.html",
    },
    [],
  );
  const fallbackWorkers = previewClient.detectPreviewState({
    repository: "acme/demo",
    number: 203,
    previews: [],
    previewUrls: fallbackUrls,
  });
  assert.equal(fallbackWorkers.detectedLive, true);
  assert.equal(fallbackWorkers.detectedMode, "hosted");
  assert.equal(
    fallbackWorkers.hosted,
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
      lifecycle: "persistent",
      trusted: true,
    });
    assert.equal(card.children[0]?.children[0]?.textContent, "Hosted preview");
    assert.equal(card.children[0]?.children[1]?.textContent, "cloudflare-workers-assets");
    assert.equal(card.children[0]?.children[2]?.textContent, "Persistent");
  } finally {
    g.document = prevDoc;
  }
});

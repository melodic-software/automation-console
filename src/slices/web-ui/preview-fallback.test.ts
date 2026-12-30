import assert from "node:assert/strict";
import test from "node:test";

import { fetchGitHubEntityViaGh } from "./github/entity-fetch.ts";
import { extractFallbackPreviewUrls } from "./github/preview-fallback.ts";
import { parseAutomationPreviewMarkers } from "./github/preview-markers.ts";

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
    hosted: "https://evil.demo.pages.dev/",
    hostedTrusted: false,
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
      local: "http://127.0.0.1:4173/ok",
      localTrusted: false,
    },
  );
});

test("fetchGitHubEntityViaGh hydrates GraphQL trust for unmarked fallback URLs and client artifacts flag untrusted links", async () => {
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
    local: "http://127.0.0.1:9999/x",
    localTrusted: false,
  });

  const previewClient = (await import(
    new URL("./client/prototype-preview-live.js", import.meta.url).href
  )) as {
    detectPreviewState: (e: unknown) => {
      artifacts: Array<{ url: string; trusted: boolean; label: string }>;
      trustedSlots: Record<"local" | "tunnel" | "hosted", boolean>;
    };
  };

  const state = previewClient.detectPreviewState(entity);
  assert.deepEqual(state.trustedSlots, { local: false, tunnel: false, hosted: true });
  assert.equal(state.artifacts[0]?.trusted, true);
  assert.equal(state.artifacts[1]?.trusted, false);
  assert.equal(state.artifacts[1]?.label, "Unverified preview");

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
  });
});

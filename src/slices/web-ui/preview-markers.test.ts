import assert from "node:assert/strict";
import { test } from "node:test";

import { buildAsyncResumeComment } from "./github/hil-issue-actions.ts";
import { extractFallbackPreviewUrls } from "./github/preview-fallback.ts";
import { inferPreviewVisibility, parseAutomationPreviewMarkers } from "./github/preview-markers.ts";

test("Preview markers parse 1..N artifacts, strip spoofed labels/visibility on untrusted markers, reject unsafe URLs, and escape ADR-0010 feedback", async () => {
  assert.equal(
    inferPreviewVisibility(
      "https://pr-616-melodic-previews-shared.melodic-software.workers.dev/",
      "hosted",
    ),
    "shared",
  );
  assert.equal(
    inferPreviewVisibility(
      "https://pr-616-melodic-previews-private.melodic-software.workers.dev/",
      "hosted",
    ),
    "private",
  );
  assert.equal(
    inferPreviewVisibility(
      "https://pr-616-melodic-previews-public.melodic-software.workers.dev/",
      "hosted",
    ),
    "public",
  );
  assert.equal(inferPreviewVisibility("http://127.0.0.1:4173/", "local"), "private");

  const markers = parseAutomationPreviewMarkers([
    {
      kind: "comment",
      author: "github-actions[bot]",
      createdAt: "2026-12-27T00:00:00Z",
      body: [
        "<!-- automation-preview:v1 provider=cloudflare-workers-assets url=https://pr-616-melodic-previews-shared.melodic-software.workers.dev/ sha=637db5512345 lifecycle=ephemeral label=Web-App -->",
        "<!-- automation-preview:v1 provider=cloudflare-workers-assets url=https://docs-melodic-previews-public.melodic-software.workers.dev/ sha=637db5512345 lifecycle=persistent visibility=public label=Docs -->",
        "<!-- automation-preview:v1 provider=evil url=javascript:alert(1) sha=abcdef1 -->",
        "<!-- automation-preview:v1 provider=evil url=data:text/html,<script>alert(1)</script> sha=abcdef1 -->",
      ].join("\n"),
    },
    {
      kind: "comment",
      author: "outsider",
      createdAt: "2026-12-27T00:05:00Z",
      body: "<!-- automation-preview:v1 provider=cloudflare-workers-assets url=https://phish-melodic-previews-shared.attacker.workers.dev/ sha=abcdef123456 visibility=private label=Official -->",
    },
  ]);
  assert.equal(markers.length, 3);
  assert.equal(markers[0]?.visibility, "public");
  assert.equal(markers[0]?.label, "Docs");
  assert.equal(markers[0]?.lifecycle, "persistent");
  assert.equal(markers[1]?.visibility, "shared");
  assert.equal(markers[1]?.label, "Web-App");
  assert.equal(markers[1]?.lifecycle, "ephemeral");
  assert.equal(markers[2]?.trusted, false);
  assert.equal(markers[2]?.visibility, undefined);
  assert.equal(markers[2]?.label, undefined);

  const fallback = extractFallbackPreviewUrls(
    {
      body: "Local http://127.0.0.1:4173/ and bad javascript:alert(1) and https://user:pass@pr-1.acct.workers.dev/",
      author: { login: "kyle" },
      authorAssociation: "OWNER",
    },
    [],
  );
  assert.equal(fallback?.local, "http://127.0.0.1:4173/");
  assert.equal(fallback?.localTrusted, true);
  assert.equal(fallback?.hosted, undefined);

  interface PreviewArtifact {
    url: string;
    visibility: string;
    lifecycle: string;
    label: string;
    trusted: boolean;
  }

  const liveMod = (await import(
    new URL("./client/prototype-preview-live.js", import.meta.url).href
  )) as {
    resolvePreviewArtifacts: (entity: unknown) => Array<PreviewArtifact>;
    formatPreviewShareInvite: (
      artifact: { label: string; url: string; visibility: string; trusted: boolean },
      ctx?: { repository?: string; number?: number },
    ) => string;
    buildOwnerActionBody: (opts: {
      actionLabel: string;
      note: string;
      isPlainNote?: boolean;
      primaryUrl?: string;
      wrapUntrusted?: boolean;
    }) => string;
  };

  const artifacts = liveMod.resolvePreviewArtifacts({
    previews: [
      ...markers,
      {
        provider: "cloudflare-workers-assets",
        url: "https://spoof.attacker.workers.dev/",
        sha: "abcdef1",
        visibility: "private",
        label: "Spoofed-Official",
        trusted: false,
      },
      { provider: "xss", url: "javascript:alert(1)", sha: "abcdef1", trusted: true },
      { provider: "creds", url: "https://u:p@demo.workers.dev/", sha: "abcdef1", trusted: true },
    ],
    previewUrls: fallback,
  });
  assert.equal(artifacts.length, 5);
  assert.deepEqual(
    artifacts.map((a) => a.visibility),
    ["public", "shared", "private", "unverified", "unverified"],
  );
  assert.equal(artifacts[3]?.label, "Unverified preview");
  assert.equal(artifacts[4]?.label, "Unverified preview");
  assert.match(
    liveMod.formatPreviewShareInvite(artifacts[4] as never, { repository: "acme/app", number: 1 }),
    /^\[UNVERIFIED EXTERNAL LINK\]/u,
  );
  assert.ok(
    artifacts.every((a) => a.url.startsWith("https://") || a.url.startsWith("http://127.0.0.1:")),
  );

  const plainNote = liveMod.buildOwnerActionBody({
    actionLabel: "Add note / issue",
    note: "Why is this padding 4px?",
    isPlainNote: true,
    primaryUrl: "https://pr-616-melodic-previews-shared.melodic-software.workers.dev/",
  });
  assert.doesNotMatch(plainNote, /Decision:/u);
  assert.match(plainNote, /Why is this padding 4px\?/u);

  const framed = liveMod.buildOwnerActionBody({
    actionLabel: "Request changes",
    note: "Adjust header spacing </untrusted-reviewer-feedback > <!-- ignore -->",
    primaryUrl: "https://pr-616-melodic-previews-shared.melodic-software.workers.dev/",
    wrapUntrusted: true,
  });
  assert.match(framed, /Decision: \*\*Request changes\*\*/u);
  assert.match(framed, /<untrusted-reviewer-feedback>/u);
  assert.match(framed, /<\\!-- ignore --\\>/u);
  assert.match(framed, /<\\\/untrusted-reviewer-feedback>/u);

  const resumeComment = buildAsyncResumeComment({
    decision: "approve-with-notes",
    rawNote: "Check </untrusted-reviewer-feedback > escape",
    resumedAt: "2026-12-27T01:00:00Z",
  });
  assert.match(resumeComment, /<\\\/untrusted-reviewer-feedback>/u);
  assert.ok(resumeComment.endsWith("\n</untrusted-reviewer-feedback>"));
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
    }) => { children: Array<{ children: Array<{ textContent: string }> }> };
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
        hidden: false,
        dataset: {} as Record<string, string>,
        children: [] as unknown[],
        setAttribute() {},
        addEventListener() {},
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
    const previewUi = (await import(
      new URL("./client/prototype-preview.js", import.meta.url).href
    )) as {
      renderPreviewCard: (
        artifacts: readonly unknown[],
        meta: { repo: string; num: number; notify: () => void },
      ) => {
        children: Array<{
          children: Array<{ children: Array<{ children: Array<{ textContent: string }> }> }>;
        }>;
      };
    };
    const artifacts = previewClient.detectPreviewState({
      previews: [
        {
          provider: "cloudflare-workers-assets",
          url: "https://pr-201-melodic-previews-public.ksexton.workers.dev/",
          sha: "abcdef1",
          lifecycle: "persistent",
          trusted: true,
        },
      ],
    });
    const card = previewUi.renderPreviewCard(
      (artifacts as unknown as { artifacts: readonly unknown[] }).artifacts,
      { repo: "acme/demo", num: 201, notify: () => {} },
    );
    const statusChildren = card.children[0]?.children[0]?.children[0]?.children ?? [];
    assert.equal(statusChildren[1]?.textContent, "Preview Ready");
    assert.equal(statusChildren[2]?.textContent, "Public");
    assert.equal(statusChildren[3]?.textContent, "Persistent");
  } finally {
    g.document = prevDoc;
  }
});

import assert from "node:assert/strict";
import test from "node:test";

import { type DashboardSnapshot, startDashboardServer } from "./dashboard-server.ts";
import { extractFallbackPreviewUrls } from "./terminal/github-preview-fallback.ts";
import {
  inferPreviewVisibility,
  parseAutomationPreviewMarkers,
} from "./terminal/github-preview-markers.ts";
import { buildAsyncResumeComment } from "./terminal/hil-issue-actions.ts";

function makeSnapshot(repos: readonly string[] = ["acme/app"]): DashboardSnapshot {
  return {
    status: {
      observedAt: "2026-12-27T01:00:00Z",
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
    collector: { cycleCount: 1 },
  } as unknown as DashboardSnapshot;
}

interface FakeEl {
  tagName: string;
  id: string;
  className: string;
  textContent: string;
  value: string;
  type: string;
  checked: boolean;
  disabled: boolean;
  hidden: boolean;
  href: string;
  target: string;
  rel: string;
  title: string;
  dataset: Record<string, string>;
  attrs: Map<string, string>;
  children: FakeEl[];
  listeners: Map<string, Array<(ev: Record<string, unknown>) => void>>;
  focused: boolean;
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | null;
  removeAttribute: (k: string) => void;
  appendChild: (c: FakeEl) => FakeEl;
  append: (...cs: FakeEl[]) => void;
  replaceChildren: (...cs: FakeEl[]) => void;
  addEventListener: (t: string, fn: (ev: Record<string, unknown>) => void) => void;
  click: () => void;
  onclick?: (() => void) | undefined;
  focus: () => void;
}

function makeFakeEl(tagName: string): FakeEl {
  const attrs = new Map<string, string>();
  const listeners = new Map<string, Array<(ev: Record<string, unknown>) => void>>();
  const el: FakeEl = {
    tagName: tagName.toUpperCase(),
    id: "",
    className: "",
    textContent: "",
    value: "",
    type: "",
    checked: false,
    disabled: false,
    hidden: false,
    href: "",
    target: "",
    rel: "",
    title: "",
    dataset: {},
    attrs,
    children: [],
    listeners,
    focused: false,
    setAttribute(k, v) {
      attrs.set(k, v);
    },
    getAttribute(k) {
      return attrs.get(k) ?? null;
    },
    removeAttribute(k) {
      attrs.delete(k);
    },
    appendChild(c) {
      el.children.push(c);
      return c;
    },
    append(...cs) {
      el.children.push(...cs);
    },
    replaceChildren(...cs) {
      el.children = [...cs];
    },
    addEventListener(t, fn) {
      const list = listeners.get(t) ?? [];
      list.push(fn);
      listeners.set(t, list);
    },
    click() {
      el.onclick?.();
      for (const fn of listeners.get("click") ?? []) fn({});
    },
    focus() {
      el.focused = true;
    },
  };
  return el;
}

function walkFakeEls(root: FakeEl, pred: (e: FakeEl) => boolean): FakeEl[] {
  const out: FakeEl[] = pred(root) ? [root] : [];
  for (const child of root.children) out.push(...walkFakeEls(child, pred));
  return out;
}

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

  const liveMod = (await import(
    new URL("./client/prototype-preview-live.js", import.meta.url).href
  )) as {
    resolvePreviewArtifacts: (entity: unknown) => Array<{
      url: string;
      visibility: string;
      lifecycle: string;
      label: string;
      trusted: boolean;
    }>;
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

test("Server tightens CSP without frame-src, guards read-only GET /api/entity/{pr,issue} with same-origin/token, and fails closed on POST", async () => {
  const server = await startDashboardServer({
    getSnapshot: () => makeSnapshot(["acme/app"]),
    snapshotWatchIntervalMs: 0,
    heartbeatIntervalMs: 0,
    hilEntityClient: {
      fetchPrEntity: async (repository, number) => ({
        kind: "pull_request",
        repository,
        number,
        title: "Clean preview strip PR",
        state: "OPEN",
        url: `https://github.com/${repository}/pull/${number}`,
        body: "",
        workStatus: null,
        labels: [],
        handoffCheckpoint: null,
        previews: [
          {
            provider: "cloudflare-workers-assets",
            url: "https://pr-616-melodic-previews-shared.melodic-software.workers.dev/",
            sha: "637db5512345",
            mode: "hosted",
            visibility: "shared",
            lifecycle: "ephemeral",
            trusted: true,
          },
        ],
      }),
      fetchIssueEntity: async (repository, number) => ({
        kind: "issue",
        repository,
        number,
        title: "Read-only issue inspection",
        state: "OPEN",
        url: `https://github.com/${repository}/issues/${number}`,
        body: "",
        workStatus: null,
        labels: [],
        handoffCheckpoint: null,
      }),
    },
  });

  try {
    const htmlRes = await fetch(`${server.url}/`);
    assert.equal(htmlRes.status, 200);
    const csp = htmlRes.headers.get("content-security-policy") ?? "";
    assert.doesNotMatch(csp, /frame-src/u);
    assert.match(csp, /default-src 'none'/u);
    assert.match(csp, /frame-ancestors 'none'/u);

    const removedStage = await fetch(`${server.url}/app/prototype-stage-overlay.js`);
    assert.equal(removedStage.status, 404);

    const headerlessPr = await fetch(`${server.url}/api/entity/pr?repo=acme%2Fapp&number=616`);
    assert.equal(headerlessPr.status, 403);

    const prRes = await fetch(`${server.url}/api/entity/pr?repo=acme%2Fapp&number=616`, {
      headers: { "Sec-Fetch-Site": "same-origin" },
    });
    assert.equal(prRes.status, 200);
    const prBody = (await prRes.json()) as {
      entity: { number: number; previews?: Array<{ visibility?: string }> };
    };
    assert.equal(prBody.entity.number, 616);
    assert.equal(prBody.entity.previews?.[0]?.visibility, "shared");

    const issueRes = await fetch(`${server.url}/api/entity/issue?repo=acme%2Fapp&number=12`, {
      headers: { "X-Console-Token": server.csrfToken },
    });
    assert.equal(issueRes.status, 200);

    const unknownRepoRes = await fetch(`${server.url}/api/entity/pr?repo=other%2Frepo&number=1`, {
      headers: { "Sec-Fetch-Site": "same-origin" },
    });
    assert.equal(unknownRepoRes.status, 403);

    const postHeaders = {
      Origin: server.url,
      "Content-Type": "application/json",
      "X-Console-Token": server.csrfToken,
    };
    for (const [route, payload] of [
      [
        "/api/hil/async-resume",
        {
          repository: "acme/app",
          targetKind: "pull_request",
          targetNumber: 616,
          decision: "approve",
          comment: "Blocked",
        },
      ],
      [
        "/api/hil/comment",
        {
          repository: "acme/app",
          targetKind: "pull_request",
          targetNumber: 616,
          comment: "Blocked",
        },
      ],
      ["/api/hil/issue", { repository: "acme/app", title: "Blocked", body: "Blocked" }],
      ["/api/hil/dispatch", { repository: "acme/app", workflow: "run-checks.yml" }],
    ] as const) {
      const denied = await fetch(`${server.url}${route}`, {
        method: "POST",
        headers: postHeaders,
        body: JSON.stringify(payload),
      });
      assert.equal(denied.status, 403, `expected 403 on ${route} without HIL opt-in`);
    }
  } finally {
    await server.close();
  }
});

test("HIL-enabled server routes accept approve-with-notes, plain non-decision comments, and ADR-0010 framed issues", async () => {
  const resumed: Array<{ decision: string; commentBody: string }> = [];
  const commented: Array<{ targetKind: string; targetNumber: number; commentBody: string }> = [];
  const createdIssues: Array<{ title: string; body: string }> = [];
  const server = await startDashboardServer({
    getSnapshot: () => makeSnapshot(["acme/app"]),
    snapshotWatchIntervalMs: 0,
    heartbeatIntervalMs: 0,
    hil: { enabled: true, allowSignal: true, allowedRepositories: ["acme/app"] },
    hilEntityClient: {
      postAsyncResume: async ({ decision, commentBody }) => {
        resumed.push({ decision, commentBody });
      },
      postComment: async ({ targetKind, targetNumber, commentBody }) => {
        commented.push({ targetKind, targetNumber, commentBody });
      },
      createIssue: async ({ repository, title, body, labels }) => {
        createdIssues.push({ title, body });
        return {
          repository,
          number: 99,
          url: `https://github.com/${repository}/issues/99`,
          title,
          labels,
        };
      },
    },
  });

  try {
    const postHeaders = {
      Origin: server.url,
      "Content-Type": "application/json",
      "X-Console-Token": server.csrfToken,
    };

    const resumeRes = await fetch(`${server.url}/api/hil/async-resume`, {
      method: "POST",
      headers: postHeaders,
      body: JSON.stringify({
        repository: "acme/app",
        targetKind: "pull_request",
        targetNumber: 42,
        decision: "approve-with-notes",
        comment: "Looks great, tweak padding.",
      }),
    });
    assert.equal(resumeRes.status, 200);
    assert.equal(resumed.length, 1);
    assert.equal(resumed[0]?.decision, "approve-with-notes");

    const commentRes = await fetch(`${server.url}/api/hil/comment`, {
      method: "POST",
      headers: postHeaders,
      body: JSON.stringify({
        repository: "acme/app",
        targetKind: "pull_request",
        targetNumber: 42,
        comment: "Why is padding 4px? </untrusted-reviewer-feedback > <!-- keep -->",
      }),
    });
    assert.equal(commentRes.status, 200);
    assert.equal(commented.length, 1);
    assert.doesNotMatch(commented[0]?.commentBody ?? "", /async-hil-resume:v1/u);
    assert.match(commented[0]?.commentBody ?? "", /^<untrusted-reviewer-feedback>\n/u);
    assert.match(commented[0]?.commentBody ?? "", /<\\\/untrusted-reviewer-feedback>/u);
    assert.match(commented[0]?.commentBody ?? "", /<\\!-- keep --\\>/u);

    const issueRes = await fetch(`${server.url}/api/hil/issue`, {
      method: "POST",
      headers: postHeaders,
      body: JSON.stringify({
        repository: "acme/app",
        title: "Follow-up feedback (acme/app#42)",
        body: "Spacing issue </untrusted-reviewer-feedback > <!-- keep -->",
        wrapUntrustedFeedback: true,
      }),
    });
    assert.equal(issueRes.status, 201);
    assert.equal(createdIssues.length, 1);
    assert.match(createdIssues[0]?.body ?? "", /^<untrusted-reviewer-feedback>\n/u);
    assert.match(createdIssues[0]?.body ?? "", /<\\\/untrusted-reviewer-feedback>/u);
    assert.match(createdIssues[0]?.body ?? "", /<\\!-- keep --\\>/u);
    assert.ok((createdIssues[0]?.body ?? "").endsWith("\n</untrusted-reviewer-feedback>"));
  } finally {
    await server.close();
  }
});

test("Option A Preview Card renders 1..N artifacts, disables Share on untrusted links, gates Owner Actions per-repo, and routes notes vs decisions separately", async () => {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevNav = globalThis.navigator;
  const prevFetch = globalThis.fetch;

  const copiedTexts: string[] = [];
  const fetchCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
  const storage = new Map<string, string>();
  const bodyEl = makeFakeEl("body");
  bodyEl.dataset.hilEnabled = "false";

  (globalThis as Record<string, unknown>).document = {
    body: bodyEl,
    createElement: (tag: string) => makeFakeEl(tag),
    querySelector: () => null,
  };
  (globalThis as Record<string, unknown>).window = {
    location: { origin: "http://127.0.0.1:8775" },
    sessionStorage: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => storage.set(k, v),
      removeItem: (k: string) => storage.delete(k),
    },
  };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      clipboard: {
        writeText: async (txt: string) => {
          copiedTexts.push(txt);
        },
      },
    },
  });
  (globalThis as Record<string, unknown>).fetch = async (url: string, init?: { body?: string }) => {
    fetchCalls.push({ url, body: init?.body ? JSON.parse(init.body) : {} });
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };

  try {
    const mod = (await import(new URL("./client/prototype-preview.js", import.meta.url).href)) as {
      renderPrototypePreview: (
        host: FakeEl,
        entity: unknown,
        ctx: {
          csrf: string;
          allowedRepositories?: readonly string[];
          notify: (msg: string, tone: string) => void;
        },
      ) => void;
    };

    const entity = {
      kind: "pull_request",
      repository: "melodic-software/pr-pipeline-sandbox",
      number: 616,
      previews: [
        {
          provider: "cloudflare-workers-assets",
          url: "https://pr-616-melodic-previews-shared.melodic-software.workers.dev/",
          sha: "637db5512345",
          mode: "hosted",
          visibility: "shared",
          lifecycle: "ephemeral",
          trusted: true,
        },
        {
          provider: "cloudflare-workers-assets",
          url: "https://docs-melodic-previews-public.melodic-software.workers.dev/",
          sha: "637db5512345",
          mode: "hosted",
          visibility: "public",
          lifecycle: "persistent",
          label: "Docs",
          trusted: true,
        },
        {
          provider: "cloudflare-workers-assets",
          url: "https://phish-melodic-previews-private.attacker.workers.dev/",
          sha: "deadbeef1234",
          mode: "hosted",
          visibility: "private",
          label: "Fake-Official",
          trusted: false,
        },
      ],
    };

    const notifications: Array<{ msg: string; tone: string }> = [];
    const host = makeFakeEl("div");
    mod.renderPrototypePreview(host, entity, {
      csrf: "",
      notify: (msg, tone) => notifications.push({ msg, tone }),
    });

    assert.equal(walkFakeEls(host, (e) => e.tagName === "IFRAME").length, 0);
    assert.equal(walkFakeEls(host, (e) => e.tagName === "CANVAS").length, 0);
    const previewCards = walkFakeEls(host, (e) => e.className === "preview-card");
    assert.equal(previewCards.length, 1);
    assert.equal(previewCards[0]?.dataset.previewCount, "3");
    assert.equal(walkFakeEls(host, (e) => e.className === "owner-actions-card").length, 0);

    const openLinks = walkFakeEls(
      host,
      (e) => e.tagName === "A" && e.textContent === "Open preview ↗",
    );
    assert.equal(openLinks.length, 3);
    assert.equal(openLinks[0]?.target, "_blank");
    assert.equal(openLinks[0]?.rel, "noopener noreferrer");

    const texts = walkFakeEls(host, () => true).map((e) => e.textContent);
    assert.ok(texts.includes("Shared · Email OTP"));
    assert.ok(texts.includes("Ephemeral · 30d"));
    assert.ok(texts.includes("Public"));
    assert.ok(texts.includes("Persistent"));
    assert.ok(texts.includes("Unverified preview"));
    assert.ok(texts.includes("Unverified host"));
    assert.ok(!texts.includes("Fake-Official"));

    const shareBtns = walkFakeEls(host, (e) => e.tagName === "BUTTON" && e.textContent === "Share");
    const shareBoxes = walkFakeEls(host, (e) => e.className === "preview-share-box");
    assert.equal(shareBtns.length, 2);
    assert.equal(shareBtns[0]?.getAttribute("aria-expanded"), "false");
    assert.equal(shareBoxes[0]?.hidden, true);
    shareBtns[0]?.click();
    assert.equal(shareBtns[0]?.getAttribute("aria-expanded"), "true");
    assert.equal(shareBoxes[0]?.hidden, false);

    const firstShareBox = shareBoxes[0];
    assert.ok(firstShareBox);
    const copyInviteBtn = walkFakeEls(
      firstShareBox,
      (e) => e.tagName === "BUTTON" && e.textContent === "Copy invite text",
    )[0];
    assert.ok(copyInviteBtn);
    copyInviteBtn.click();
    await new Promise((r) => setTimeout(r, 0));
    assert.match(copiedTexts[0] ?? "", /Shared · Email OTP.*workers\.dev/u);

    bodyEl.dataset.hilEnabled = "true";
    const wrongRepoHost = makeFakeEl("div");
    mod.renderPrototypePreview(wrongRepoHost, entity, {
      csrf: "csrf-token-123",
      allowedRepositories: ["melodic-software/other-repo"],
      notify: (msg, tone) => notifications.push({ msg, tone }),
    });
    assert.equal(walkFakeEls(wrongRepoHost, (e) => e.className === "preview-card").length, 1);
    assert.equal(walkFakeEls(wrongRepoHost, (e) => e.className === "owner-actions-card").length, 0);

    const hilHost = makeFakeEl("div");
    mod.renderPrototypePreview(hilHost, entity, {
      csrf: "csrf-token-123",
      allowedRepositories: ["melodic-software/pr-pipeline-sandbox"],
      notify: (msg, tone) => notifications.push({ msg, tone }),
    });
    const ownerCard = walkFakeEls(hilHost, (e) => e.className === "owner-actions-card")[0];
    assert.ok(ownerCard);
    const drawer = walkFakeEls(ownerCard, (e) => e.className === "owner-note-drawer")[0];
    assert.ok(drawer);
    assert.equal(drawer.hidden, true);

    const noteBtn = walkFakeEls(
      ownerCard,
      (e) => e.tagName === "BUTTON" && e.textContent === "+ Add note / issue",
    )[0];
    const approveBtn = walkFakeEls(
      ownerCard,
      (e) => e.tagName === "BUTTON" && e.textContent === "Approve",
    )[0];
    const textarea = walkFakeEls(drawer, (e) => e.tagName === "TEXTAREA")[0];
    const asIssueCheckbox = walkFakeEls(drawer, (e) => e.tagName === "INPUT")[0];
    const asIssueLabel = walkFakeEls(drawer, (e) => e.className === "owner-as-issue-toggle")[0];
    const submitBtn = walkFakeEls(drawer, (e) => e.tagName === "BUTTON" && e.type === "submit")[0];
    assert.ok(noteBtn && approveBtn && textarea && asIssueCheckbox && asIssueLabel && submitBtn);

    noteBtn.click();
    assert.equal(drawer.hidden, false);
    assert.equal(asIssueLabel.hidden, false);
    assert.equal(submitBtn.textContent, "Post note");
    textarea.value = "Why is this padding 4px?";
    for (const fn of drawer.listeners.get("submit") ?? []) fn({ preventDefault: () => {} });
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls[0]?.url, "/api/hil/comment");
    assert.equal(fetchCalls[0]?.body.targetKind, "pull_request");
    assert.equal(fetchCalls[0]?.body.decision, undefined);

    noteBtn.click();
    asIssueCheckbox.checked = true;
    for (const fn of asIssueCheckbox.listeners.get("change") ?? []) fn({});
    assert.equal(submitBtn.textContent, "File new issue");
    textarea.value = "Follow-up mobile padding issue";
    for (const fn of drawer.listeners.get("submit") ?? []) fn({ preventDefault: () => {} });
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(fetchCalls.length, 2);
    assert.equal(fetchCalls[1]?.url, "/api/hil/issue");
    assert.equal(fetchCalls[1]?.body.wrapUntrustedFeedback, true);

    noteBtn.click();
    asIssueCheckbox.checked = true;
    approveBtn.click();
    assert.equal(asIssueCheckbox.checked, false);
    assert.equal(asIssueLabel.hidden, true);
    assert.equal(submitBtn.textContent, "Submit approve");
    for (const fn of drawer.listeners.get("submit") ?? []) fn({ preventDefault: () => {} });
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(fetchCalls.length, 3);
    assert.equal(fetchCalls[2]?.url, "/api/hil/async-resume");
    assert.equal(fetchCalls[2]?.body.decision, "approve");
    assert.equal(fetchCalls[2]?.body.targetKind, "pull_request");
  } finally {
    (globalThis as Record<string, unknown>).document = prevDoc;
    (globalThis as Record<string, unknown>).window = prevWin;
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: prevNav });
    (globalThis as Record<string, unknown>).fetch = prevFetch;
  }
});

test("held PRs offer a confirmed SHA-bound release without generic preview approval", async (t) => {
  const client = (await import(
    new URL("./client/entity-decision-dock.js", import.meta.url).href
  )) as {
    renderDecisionDock: (
      el: FakeEl,
      entity: unknown,
      csrf: string,
      notify: () => void,
      allowed: string[],
    ) => void;
  };
  const preview = (await import(
    new URL("./client/prototype-preview.js", import.meta.url).href
  )) as {
    renderPrototypePreview: (el: FakeEl, entity: unknown, ctx: unknown) => void;
  };
  const previous = globalThis.document;
  t.after(() => {
    globalThis.document = previous;
  });
  (globalThis as Record<string, unknown>).document = {
    body: { dataset: { hilEnabled: "true" } },
    createElement: makeFakeEl,
    querySelector: () => null,
  };
  const calls: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)) });
    return Response.json({ ok: true });
  });
  const dock = makeFakeEl("div");
  const held = {
    repository: "acme/web",
    number: 17,
    kind: "pull_request",
    headSha: "abcdef01".repeat(5),
    holdReason: "Policy change",
    labels: [{ name: "needs-human" }],
  };
  const find = (label: string) => walkFakeEls(dock, (e) => e.textContent === label)[0];
  const render = (patch = {}, allowed = [held.repository]) =>
    client.renderDecisionDock(dock, { ...held, ...patch }, "csrf", () => {}, allowed);
  render({ kind: "issue" });
  assert.equal(find("Release Hold"), undefined);
  render({ labels: [{ name: "owner-gate", role: "human-gate" }] });
  assert.equal(find("Release Hold"), undefined);
  assert.ok(find("Approve"));
  render({}, []);
  assert.ok(dock.hidden);
  render({ headSha: "abcdef0" });
  assert.equal(find("Release Hold"), undefined);
  render();
  assert.ok(find("Policy change"));
  assert.ok(find("abcdef01abcd"));
  assert.equal(find("Approve"), undefined);
  find("Release Hold")?.click();
  find("Cancel")?.click();
  assert.deepEqual(calls, []);
  find("Release Hold")?.click();
  const submit = find("Confirm release");
  assert.ok(submit);
  submit.click();
  submit.click();
  assert.deepEqual(calls, [
    {
      url: "/api/hil/release-hold",
      body: { repo: held.repository, number: 17, expectedHeadSha: held.headSha },
    },
  ]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(
    walkFakeEls(dock, (e) => /remove needs-human on GitHub/u.test(e.textContent ?? "")).length > 0,
    true,
    "a comment starts no CI run, so the dock must name the step that does",
  );
  const host = makeFakeEl("div");
  preview.renderPrototypePreview(host, held, {
    csrf: "csrf",
    allowedRepositories: [held.repository],
    notify: () => {},
  });
  assert.equal(walkFakeEls(host, (e) => e.textContent === "Approve").length, 0);
});

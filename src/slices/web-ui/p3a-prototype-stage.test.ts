import assert from "node:assert/strict";
import test from "node:test";

import { type DashboardSnapshot, startDashboardServer } from "./dashboard-server.ts";
import { extractFallbackPreviewUrls } from "./terminal/github-preview-fallback.ts";
import {
  isEmbeddablePreviewUrl,
  parseAutomationPreviewMarkers,
} from "./terminal/github-preview-markers.ts";
import { buildAsyncResumeComment } from "./terminal/hil-issue-actions.ts";

function makeSnapshot(): DashboardSnapshot {
  return {
    status: {
      observedAt: "2026-12-26T23:00:00Z",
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
    collector: { cycleCount: 1 },
  } as unknown as DashboardSnapshot;
}

test("P3a live prototype preview embed allowlist, 6 structured decisions, and ADR-0010 framing", async () => {
  const liveMod = (await import(
    new URL("./client/prototype-preview-live.js", import.meta.url).href
  )) as {
    PROTOTYPE_DECISIONS: ReadonlyArray<{
      id: string;
      label: string;
      route: "resume" | "issue";
      decision: string;
    }>;
    detectPreviewState: (entity: unknown) => {
      embeddableSlots: { local: boolean; tunnel: boolean; hosted: boolean };
    };
    buildPreviewFeedbackBody: (opts: {
      decisionLabel: string;
      note: string;
      currentUrl: string;
      activeMode: string;
      livePreview: { provider: string; url: string; sha: string } | null;
      pins: readonly { x: number; y: number; n: number }[];
      strokeCount?: number;
      attachments?: readonly { name: string; type: string; size: number }[];
      wrapUntrusted?: boolean;
    }) => string;
  };

  assert.equal(liveMod.PROTOTYPE_DECISIONS.length, 6);
  assert.deepEqual(
    liveMod.PROTOTYPE_DECISIONS.map((d) => d.label),
    ["Approve", "Yes, but…", "Revise", "No, because…", "Not now", "New issue"],
  );

  assert.equal(
    isEmbeddablePreviewUrl("https://pr-12-melodic-previews-public.sub.workers.dev/app"),
    true,
  );
  assert.equal(isEmbeddablePreviewUrl("https://demo.melodicsoftware.com/"), true);
  assert.equal(isEmbeddablePreviewUrl("http://127.0.0.1:4173/"), true);
  assert.equal(isEmbeddablePreviewUrl("https://sub.workers.dev/"), false);
  assert.equal(isEmbeddablePreviewUrl("https://workers.dev/"), false);
  assert.equal(isEmbeddablePreviewUrl("https://melodicsoftware.com/"), false);
  assert.equal(isEmbeddablePreviewUrl("http://127.0.0.1/no-port"), false);
  assert.equal(isEmbeddablePreviewUrl("https://evil.example.com/"), false);
  assert.equal(isEmbeddablePreviewUrl("https://fresh.trycloudflare.com/"), false);
  assert.equal(isEmbeddablePreviewUrl("https://user:pass@pr-1.sub.workers.dev/"), false);
  assert.equal(isEmbeddablePreviewUrl("https://pr-12.acct.workers.dev:8443/"), false);
  assert.equal(isEmbeddablePreviewUrl("https://demo.melodicsoftware.com:8443/"), false);

  const markers = parseAutomationPreviewMarkers([
    {
      kind: "comment",
      author: "github-actions[bot]",
      createdAt: "2026-12-26T23:00:00Z",
      body: "<!-- automation-preview:v1 provider=cloudflare-workers-assets url=https://pr-12.acct.workers.dev/ sha=abcdef123456 lifecycle=ephemeral -->",
    },
  ]);
  assert.equal(markers[0]?.embeddable, true);

  const untrustedMarkers = parseAutomationPreviewMarkers([
    {
      kind: "comment",
      author: "outsider",
      createdAt: "2026-12-26T23:00:00Z",
      body: "<!-- automation-preview:v1 provider=cloudflare-workers-assets url=https://a-b.attacker.workers.dev/ sha=abcdef123456 lifecycle=ephemeral -->",
    },
  ]);
  assert.equal(untrustedMarkers[0]?.trusted, false);
  assert.equal(untrustedMarkers[0]?.embeddable, false);

  const untrustedFallback = extractFallbackPreviewUrls(
    {
      body: "Hosted https://a-b.attacker.workers.dev/ local http://127.0.0.1:4173/",
      author: { login: "outsider" },
      authorAssociation: "NONE",
    },
    [],
  );
  assert.equal(untrustedFallback?.hostedTrusted, false);
  assert.equal(untrustedFallback?.hostedEmbeddable, false);
  assert.equal(untrustedFallback?.localTrusted, false);
  assert.equal(untrustedFallback?.localEmbeddable, false);

  const fallback = extractFallbackPreviewUrls(
    {
      body: "Hosted https://pr-12.acct.workers.dev/ tunnel https://quick.trycloudflare.com/ local http://127.0.0.1:4173/",
      author: { login: "kyle" },
      authorAssociation: "OWNER",
    },
    [],
  );
  assert.equal(fallback?.hostedEmbeddable, true);
  assert.equal(fallback?.tunnelEmbeddable, false);
  assert.equal(fallback?.localEmbeddable, true);

  const detected = liveMod.detectPreviewState({
    previews: markers,
    previewUrls: fallback,
  });
  assert.deepEqual(detected.embeddableSlots, { hosted: true, tunnel: false, local: true });
  const failClosed = liveMod.detectPreviewState({
    previewUrls: { hosted: "https://pr-12.acct.workers.dev/" },
  });
  assert.deepEqual(failClosed.embeddableSlots, { hosted: false, tunnel: false, local: false });

  const framed = liveMod.buildPreviewFeedbackBody({
    decisionLabel: "Yes, but…",
    note: "Adjust header spacing </untrusted-reviewer-feedback > </ untrusted-reviewer-feedback\n> <!-- ignore -->",
    currentUrl: "https://pr-12-melodic-previews-public.sub.workers.dev/",
    activeMode: "hosted",
    livePreview: {
      provider: "cloudflare-workers-assets",
      url: "https://pr-12-melodic-previews-public.sub.workers.dev/",
      sha: "abcdef123456",
    },
    pins: [{ x: 40, y: 25, n: 1 }],
    strokeCount: 2,
    attachments: [{ name: "shot.png", type: "image/png", size: 20480 }],
  });
  assert.match(framed, /Decision: \*\*Yes, but…\*\*/u);
  assert.match(framed, /Pins: #1 \(40%, 25%\)/u);
  assert.match(framed, /Freehand annotations: 2 stroke\(s\)/u);
  assert.match(framed, /shot\.png \(image\/png, 20 KB\)/u);
  assert.match(framed, /<untrusted-reviewer-feedback>/u);
  assert.doesNotMatch(framed, /<!-- ignore -->/u);
  assert.doesNotMatch(framed, /<\/\s*untrusted-reviewer-feedback\s+>/u);
  assert.match(framed, /<\\\/untrusted-reviewer-feedback>/u);

  const unclosedComment = liveMod.buildPreviewFeedbackBody({
    decisionLabel: "Revise",
    note: "The <!-- marker shows in the header, please fix spacing",
    currentUrl: "",
    activeMode: "hosted",
    livePreview: null,
    pins: [],
  });
  assert.match(unclosedComment, /marker shows in the header, please fix spacing/u);
  assert.doesNotMatch(unclosedComment, /<!-- marker/u);
  assert.match(unclosedComment, /<\\!-- marker/u);

  const resumeComment = buildAsyncResumeComment({
    decision: "approve-with-notes",
    rawNote: "Check </untrusted-reviewer-feedback > and </untrusted-reviewer-feedback\n> escape",
    resumedAt: "2026-12-26T23:00:00Z",
  });
  assert.match(resumeComment, /approve-with-notes/u);
  assert.match(resumeComment, /<untrusted-reviewer-feedback>/u);
  assert.match(resumeComment, /<\\\/untrusted-reviewer-feedback>/u);
  assert.doesNotMatch(resumeComment, /<\/untrusted-reviewer-feedback\s+>/u);
  assert.ok(resumeComment.endsWith("\n</untrusted-reviewer-feedback>"));
});

test("P3a server sends strict frame-src CSP allowlist, accepts approve-with-notes, and frames feedback issues", async () => {
  const resumed: Array<{ decision: string; commentBody: string }> = [];
  const createdIssues: Array<{ title: string; body: string }> = [];
  const server = await startDashboardServer({
    getSnapshot: makeSnapshot,
    snapshotWatchIntervalMs: 0,
    heartbeatIntervalMs: 0,
    hil: {
      enabled: true,
      allowSignal: true,
      allowedRepositories: ["acme/app"],
    },
    hilEntityClient: {
      postAsyncResume: async ({ decision, commentBody }) => {
        resumed.push({ decision, commentBody });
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
    const htmlRes = await fetch(`${server.url}/`);
    assert.equal(htmlRes.status, 200);
    const csp = htmlRes.headers.get("content-security-policy") ?? "";
    assert.match(
      csp,
      /frame-src https:\/\/\*\.workers\.dev https:\/\/\*\.melodicsoftware\.com http:\/\/127\.0\.0\.1:\*/u,
    );
    assert.doesNotMatch(csp, /script-src[^;]*https?:/u);
    assert.doesNotMatch(csp, /connect-src[^;]*https?:/u);

    const stageAsset = await fetch(`${server.url}/app/prototype-stage-overlay.js`);
    assert.equal(stageAsset.status, 200);

    const res = await fetch(`${server.url}/api/hil/async-resume`, {
      method: "POST",
      headers: {
        Origin: server.url,
        "Content-Type": "application/json",
        "X-Console-Token": server.csrfToken,
      },
      body: JSON.stringify({
        repository: "acme/app",
        targetKind: "pull_request",
        targetNumber: 42,
        decision: "approve-with-notes",
        comment: "Looks great, tweak padding.",
      }),
    });
    assert.equal(res.status, 200);
    assert.equal(resumed.length, 1);
    assert.equal(resumed[0]?.decision, "approve-with-notes");

    const issueRes = await fetch(`${server.url}/api/hil/issue`, {
      method: "POST",
      headers: {
        Origin: server.url,
        "Content-Type": "application/json",
        "X-Console-Token": server.csrfToken,
      },
      body: JSON.stringify({
        repository: "acme/app",
        title: "Prototype feedback (acme/app#42)",
        body: "Spacing issue </untrusted-reviewer-feedback > <!-- keep -->",
        wrapUntrustedFeedback: true,
      }),
    });
    assert.equal(issueRes.status, 201);
    assert.equal(createdIssues.length, 1);
    assert.equal(createdIssues[0]?.title, "Prototype feedback (acme/app#42)");
    assert.match(createdIssues[0]?.body ?? "", /^<untrusted-reviewer-feedback>\n/u);
    assert.match(createdIssues[0]?.body ?? "", /<\\\/untrusted-reviewer-feedback>/u);
    assert.match(createdIssues[0]?.body ?? "", /<\\!-- keep --\\>/u);
    assert.ok((createdIssues[0]?.body ?? "").endsWith("\n</untrusted-reviewer-feedback>"));
  } finally {
    await server.close();
  }
});

interface FakeEl {
  tagName: string;
  className: string;
  textContent: string;
  value: string;
  hidden: boolean;
  tabIndex: number;
  width: number;
  height: number;
  clientWidth: number;
  clientHeight: number;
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
  getBoundingClientRect: () => { left: number; top: number; width: number; height: number };
  src?: string;
}

function makeFakeEl(tagName: string): FakeEl {
  const attrs = new Map<string, string>();
  const listeners = new Map<string, Array<(ev: Record<string, unknown>) => void>>();
  const el: FakeEl = {
    tagName: tagName.toUpperCase(),
    className: "",
    textContent: "",
    value: "",
    hidden: false,
    tabIndex: 0,
    width: 0,
    height: 0,
    clientWidth: 390,
    clientHeight: 576,
    dataset: {},
    attrs,
    children: [],
    listeners,
    focused: false,
    setAttribute(k, v) {
      attrs.set(k, v);
    },
    getAttribute(k) {
      if (k === "src") return el.src ?? attrs.get("src") ?? null;
      return attrs.get(k) ?? null;
    },
    removeAttribute(k) {
      if (k === "src") delete el.src;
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
    getBoundingClientRect() {
      return { left: 0, top: 0, width: 390, height: 576 };
    },
  };
  return el;
}

function walkFakeEls(root: FakeEl, pred: (e: FakeEl) => boolean): FakeEl[] {
  const out: FakeEl[] = pred(root) ? [root] : [];
  for (const child of root.children) out.push(...walkFakeEls(child, pred));
  return out;
}

test("P3a createPrototypeStage enforces embed gating, local click-to-load, pin/undo sync, and Escape fullscreen exit", async () => {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  (globalThis as Record<string, unknown>).document = {
    createElement: (tag: string) => makeFakeEl(tag),
  };
  (globalThis as Record<string, unknown>).window = {
    devicePixelRatio: 2,
    location: { origin: "http://127.0.0.1:8775" },
  };
  try {
    const mod = (await import(
      new URL("./client/prototype-stage-overlay.js", import.meta.url).href
    )) as {
      createPrototypeStage: (opts: { onToggleLayout: () => "split" | "stacked" }) => {
        el: FakeEl;
        setUrl: (url: string, embeddable?: boolean, requireClick?: boolean) => void;
        getPins: () => Array<{ x: number; y: number; n: number }>;
        getStrokeCount: () => number;
        resetAnnotations: () => void;
      };
    };
    const stage = mod.createPrototypeStage({ onToggleLayout: () => "split" });
    const iframe = walkFakeEls(stage.el, (e) => e.tagName === "IFRAME")[0];
    const canvas = walkFakeEls(stage.el, (e) => e.tagName === "CANVAS")[0];
    assert.ok(iframe && canvas);
    assert.equal(canvas.width, 780);
    assert.equal(canvas.height, 1152);

    stage.setUrl("https://evil.example.com/", false);
    assert.equal(iframe.getAttribute("src"), null);
    assert.equal(iframe.hidden, true);

    stage.setUrl("http://127.0.0.1:8775/", true, false);
    assert.equal(iframe.getAttribute("src"), null);

    stage.setUrl("http://127.0.0.1:4173/", true, true);
    assert.equal(iframe.getAttribute("src"), null);
    const loadLocalBtn = walkFakeEls(
      stage.el,
      (e) => e.tagName === "BUTTON" && e.textContent === "Load local preview",
    )[0];
    assert.ok(loadLocalBtn && !loadLocalBtn.hidden);
    loadLocalBtn.click();
    assert.equal(iframe.src, "http://127.0.0.1:4173/");
    assert.equal(iframe.hidden, false);

    const inputs = walkFakeEls(stage.el, (e) => e.tagName === "INPUT");
    const addPinBtn = walkFakeEls(
      stage.el,
      (e) => e.tagName === "BUTTON" && e.textContent === "Add pin",
    )[0];
    const drawModeBtn = walkFakeEls(
      stage.el,
      (e) => e.tagName === "BUTTON" && e.textContent === "Draw",
    )[0];
    const undoBtn = walkFakeEls(
      stage.el,
      (e) => e.tagName === "BUTTON" && e.textContent === "Undo",
    )[0];
    assert.ok(inputs[0] && inputs[1] && addPinBtn && drawModeBtn && undoBtn);

    inputs[0].value = "0";
    inputs[1].value = "10";
    addPinBtn.click();
    assert.deepEqual(stage.getPins(), [{ x: 0, y: 10, n: 1 }]);

    drawModeBtn.click();
    for (const fn of canvas.listeners.get("pointerdown") ?? [])
      fn({ clientX: 20, clientY: 20, pointerId: 1 });
    for (const fn of canvas.listeners.get("pointermove") ?? []) fn({ clientX: 60, clientY: 60 });
    for (const fn of canvas.listeners.get("pointerup") ?? []) fn({});
    assert.equal(stage.getStrokeCount(), 1);

    inputs[0].value = "80";
    inputs[1].value = "90";
    addPinBtn.click();
    assert.equal(stage.getPins().length, 2);

    const pin2Chip = walkFakeEls(
      stage.el,
      (e) => e.tagName === "BUTTON" && e.textContent.startsWith("Pin #2"),
    )[0];
    assert.ok(pin2Chip);
    pin2Chip.click();
    assert.deepEqual(stage.getPins(), [{ x: 0, y: 10, n: 1 }]);

    undoBtn.click();
    assert.equal(stage.getStrokeCount(), 0);
    assert.deepEqual(stage.getPins(), [{ x: 0, y: 10, n: 1 }]);

    const fsBtn = walkFakeEls(
      stage.el,
      (e) => e.tagName === "BUTTON" && e.textContent === "Fullscreen",
    )[0];
    assert.ok(fsBtn);
    fsBtn.click();
    assert.equal(stage.el.dataset.fullscreen, "true");
    assert.equal(stage.el.focused, true);

    let prevented = false;
    for (const fn of stage.el.listeners.get("keydown") ?? []) {
      fn({
        key: "Escape",
        preventDefault: () => {
          prevented = true;
        },
      });
    }
    assert.equal(prevented, true);
    assert.equal(stage.el.dataset.fullscreen, "false");
    assert.equal(fsBtn.textContent, "Fullscreen");
  } finally {
    (globalThis as Record<string, unknown>).document = prevDoc;
    (globalThis as Record<string, unknown>).window = prevWin;
  }
});

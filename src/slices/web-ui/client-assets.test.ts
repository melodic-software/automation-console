import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import { analyzeBottlenecks } from "../bottlenecks/index.ts";
import { computeFleetStatus } from "../status/index.ts";
import { queryTraces } from "../trace/index.ts";
import { sortChecksBySeverity } from "./client/entity-sections.js";
import { createClientAssetRouter } from "./client-assets.ts";
import { startDashboardServer } from "./dashboard-server.ts";
import { handleRunArtifactsRoute } from "./run-artifacts-route.ts";
import { handleSettingsPost } from "./settings-route.ts";
import { createSseEventHub } from "./sse-events.ts";
import { readChunksUntil } from "./test-server.ts";

const OBSERVED_AT = "2026-12-21T01:00:00Z";

const emptySnapshot = () => ({
  status: computeFleetStatus([], { observedAt: OBSERVED_AT }),
  bottlenecks: analyzeBottlenecks({ observedAt: OBSERVED_AT }),
  traces: queryTraces([], { observedAt: OBSERVED_AT }),
});

async function listenLoopback(
  server: http.Server,
): Promise<{ readonly url: string; readonly close: () => void }> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  return {
    url: `http://127.0.0.1:${addr.port}`,
    close: () => {
      server.close();
      server.closeAllConnections();
    },
  };
}

async function withGlobals(
  fakes: Readonly<Record<string, unknown>>,
  run: () => Promise<void>,
): Promise<void> {
  const g = globalThis as Record<string, unknown>;
  const saved = Object.keys(fakes).map((key) => [key, Object.hasOwn(g, key), g[key]] as const);
  Object.assign(g, fakes);
  try {
    await run();
  } finally {
    for (const [key, existed, value] of saved) {
      if (existed) g[key] = value;
      else delete g[key];
    }
  }
}

test("client-assets serves /styles.css, /report.css, /favicon.svg, /noise.svg, /app.js, and allowlisted /app/*.js modules and blocks traversal", () => {
  const router = createClientAssetRouter({
    getStylesheet: () => ":root { color-scheme: dark light; }",
    getReportStylesheet: () => "@layer report { .report-doc { margin: 0; } }",
  });

  const css = router.resolveAsset("/styles.css");
  assert.ok(css);
  assert.equal(css.status, 200);
  assert.equal(css.contentType, "text/css; charset=utf-8");
  assert.match(css.body, /color-scheme/u);

  const reportCss = router.resolveAsset("/report.css");
  assert.ok(reportCss);
  assert.equal(reportCss.status, 200);
  assert.equal(reportCss.contentType, "text/css; charset=utf-8");
  assert.match(reportCss.body, /@layer report/u);

  const favicon = router.resolveAsset("/favicon.svg");
  assert.ok(favicon);
  assert.equal(favicon.status, 200);
  assert.equal(favicon.contentType, "image/svg+xml; charset=utf-8");
  assert.match(favicon.body, /^<svg\b[^>]*xmlns="http:\/\/www\.w3\.org\/2000\/svg"/u);
  assert.match(favicon.body, /#5eead4/u);
  assert.doesNotMatch(favicon.body, /<script\b|javascript:|style=|xlink:href|href="https?:/iu);

  const faviconIco = router.resolveAsset("/favicon.ico");
  assert.deepEqual(faviconIco, { status: 204, contentType: "", body: "" });

  const noise = router.resolveAsset("/noise.svg");
  assert.ok(noise);
  assert.equal(noise.status, 200);
  assert.equal(noise.contentType, "image/svg+xml; charset=utf-8");
  assert.match(noise.body, /^<svg\b[^>]*viewBox="0 0 128 128"/u);
  assert.match(
    noise.body,
    /<feTurbulence\b[^>]*type="fractalNoise"[^>]*baseFrequency="0\.8"[^>]*numOctaves="2"[^>]*stitchTiles="stitch"/u,
  );
  assert.doesNotMatch(noise.body, /<script\b|javascript:|style=|xlink:href|href="https?:/iu);

  const entry = router.resolveAsset("/app.js");
  assert.ok(entry);
  assert.equal(entry.status, 200);
  assert.equal(entry.contentType, "application/javascript; charset=utf-8");
  assert.match(entry.body, /bootConsole/u);

  const expectedModules = [
    "main.js",
    "prefs.js",
    "navigation.js",
    "live-sse.js",
    "live-cards.js",
    "inspector.js",
    "hil.js",
    "command-palette.js",
    "overlays.js",
    "hil-validation.js",
    "sparkline-tooltip.js",
    "shortcuts.js",
  ];
  for (const name of expectedModules) {
    const res = router.resolveAsset(`/app/${name}`);
    assert.ok(res, `expected response for /app/${name}`);
    assert.equal(res.status, 200, `expected 200 for /app/${name}`);
    assert.equal(res.contentType, "application/javascript; charset=utf-8");
    assert.ok(res.body.length > 50);
  }

  for (const badPath of [
    "/app/../index.ts",
    "/app/%2e%2e/index.ts",
    "/app/unknown.js",
    "/app/sub/main.js",
  ]) {
    const res = router.resolveAsset(badPath);
    assert.ok(res);
    assert.equal(res.status, 404, `expected 404 for ${badPath}`);
  }

  assert.equal(router.resolveAsset("/api/state"), null);
});

test("every client ESM module passes node --check with zero innerHTML and zero em-dashes", () => {
  const router = createClientAssetRouter();
  const files = router.listClientModulePaths();
  assert.ok(files.length >= 26, `expected all client JS modules, got ${files.length}`);

  for (const filePath of files) {
    execFileSync(process.execPath, ["--check", filePath], { stdio: "pipe" });
    const src = readFileSync(filePath, "utf8");
    assert.doesNotMatch(src, /\.innerHTML\b/u, `${filePath} must not use innerHTML`);
    assert.doesNotMatch(src, /\u2014/u, `${filePath} must not contain em-dash characters`);
  }
});

test("SSE hub replays buffered events on ?replay=N and broadcasts snapshot.updated without polluting ring buffer", async () => {
  const hub = createSseEventHub({ heartbeatIntervalMs: 0 });
  hub.publishEvent({ eventId: "ev-1", eventType: "stage.started", status: "running" });
  hub.publishEvent({ eventId: "ev-2", eventType: "stage.completed", status: "completed" });
  hub.publishEvent({ eventId: "ev-3", eventType: "stage.completed", status: "completed" });
  const beforeCount = hub.getBufferedEvents().length;
  assert.equal(beforeCount, 3);

  const server = http.createServer((req, res) => {
    hub.handleRequest(req, res);
  });
  const { url, close } = await listenLoopback(server);

  const ctrl = new AbortController();
  try {
    const res = await fetch(`${url}/api/events?replay=2`, { signal: ctrl.signal });
    assert.equal(res.status, 200);
    const reader = res.body?.getReader();
    assert.ok(reader);
    const text = await readChunksUntil(reader, (buf) => buf.includes("id: ev-3\n"));
    assert.doesNotMatch(text, /id: ev-1\n/u);
    assert.match(text, /id: ev-2\n/u);
    assert.match(text, /id: ev-3\n/u);

    const snapEnv = hub.publishSnapshotUpdated("2026-12-20T19:00:00Z", 3);
    assert.equal(snapEnv?.eventName, "snapshot.updated");
    assert.equal(hub.getBufferedEvents().length, beforeCount);
    assert.equal(
      hub.getBufferedEvents().some((e) => e.eventName === "snapshot.updated"),
      false,
    );

    const update = await readChunksUntil(reader, (buf) => buf.includes("event: snapshot.updated"));
    assert.match(update, /event: snapshot\.updated\n/u);
    assert.match(update, /"cycleCount":3/u);
  } finally {
    ctrl.abort();
    hub.close();
    close();
  }
});

test("run-artifacts transcript supports ?tail=1 returning latest lines and truncation metadata", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "ac-tx-tail-"));
  try {
    const runDir = path.join(root, "run-tail-1");
    mkdirSync(runDir, { recursive: true });
    const lines = Array.from({ length: 10 }, (_, idx) =>
      JSON.stringify({
        sequence: idx + 1,
        kind: idx === 9 ? "error" : "message",
        text: `line-${idx + 1}`,
      }),
    );
    writeFileSync(path.join(runDir, "canonical-transcript.v1.jsonl"), `${lines.join("\n")}\n`);

    const headResp = handleRunArtifactsRoute("/api/runs/run-tail-1/transcript", {
      runArtifactsDir: root,
      maxTranscriptLines: 3,
    });
    assert.ok(headResp);
    assert.equal(headResp.status, 200);
    assert.equal(headResp.body.truncated, true);
    assert.equal(headResp.body.truncatedDirection, "tail");
    assert.equal(headResp.body.returnedLines, 3);
    assert.equal("totalLines" in headResp.body, false);
    const headSeqs = (headResp.body.transcript as { sequence: number }[]).map((r) => r.sequence);
    assert.deepEqual(headSeqs, [1, 2, 3]);

    const tailResp = handleRunArtifactsRoute(
      "/api/runs/run-tail-1/transcript",
      { runArtifactsDir: root, maxTranscriptLines: 3 },
      new URLSearchParams("tail=1"),
    );
    assert.ok(tailResp);
    assert.equal(tailResp.status, 200);
    assert.equal(tailResp.body.truncated, true);
    assert.equal(tailResp.body.truncatedDirection, "head");
    assert.equal(tailResp.body.returnedLines, 3);
    assert.ok(Number(tailResp.body.totalBytes) > 0);
    const tailSeqs = (tailResp.body.transcript as { sequence: number }[]).map((r) => r.sequence);
    assert.deepEqual(tailSeqs, [8, 9, 10]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("POST /settings redirects with flash query param for browser HTML accepts on save and errors", async () => {
  const csrfToken = "valid-test-csrf-token-123456";
  const server = http.createServer((req, res) => {
    const addr = server.address();
    const port = addr && typeof addr === "object" ? addr.port : 0;
    handleSettingsPost(req, {
      port,
      csrfToken,
      apply: (change) => {
        if (change.kind === "patch" && change.pollIntervalMs === 5000) {
          throw new RangeError("too fast");
        }
      },
      sendError: (status, code, error) => {
        res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ code, error }));
      },
      redirect: (location) => {
        res.writeHead(303, { location });
        res.end();
      },
    });
  });
  const { url: baseUrl, close } = await listenLoopback(server);
  const postSettings = (accept: string, body: string) =>
    fetch(`${baseUrl}/settings`, {
      method: "POST",
      redirect: "manual",
      headers: { accept, "content-type": "application/x-www-form-urlencoded", origin: baseUrl },
      body,
    });

  try {
    const expiredHtml = await postSettings(
      "text/html,application/xhtml+xml",
      "enabled=off&return=%2F%3Fview%3Dpulls&_csrf=stale",
    );
    assert.equal(expiredHtml.status, 303);
    assert.equal(expiredHtml.headers.get("location"), "/?view=pulls&flash=csrf-expired");

    const invalidHtml = await postSettings(
      "text/html",
      `interval=5&return=%2F&_csrf=${encodeURIComponent(csrfToken)}`,
    );
    assert.equal(invalidHtml.status, 303);
    assert.equal(invalidHtml.headers.get("location"), "/?flash=settings-error");

    const savedHtml = await postSettings(
      "text/html",
      `enabled=on&return=%2F%3Frepo%3Dacme%252Fapp&_csrf=${encodeURIComponent(csrfToken)}`,
    );
    assert.equal(savedHtml.status, 303);
    assert.equal(savedHtml.headers.get("location"), "/?repo=acme%2Fapp&flash=settings-saved");

    const jsonBadCsrf = await postSettings("application/json", "enabled=off&_csrf=stale");
    assert.equal(jsonBadCsrf.status, 403);
  } finally {
    close();
  }
});

test("navigation.js, prefs.js, hil.js, and live-sse.js enforce URL guards, prefill persistence, and dead-code hygiene", () => {
  const router = createClientAssetRouter();
  const nav = router.resolveAsset("/app/navigation.js");
  const prefs = router.resolveAsset("/app/prefs.js");
  const hil = router.resolveAsset("/app/hil.js");
  const live = router.resolveAsset("/app/live-sse.js");
  assert.ok(nav && prefs && hil && live);

  assert.match(nav.body, /#topics a\[href\].*\.brand.*footer a\[href\]/u);
  assert.match(nav.body, /addEventListener\("ac:navigate"/u);
  assert.match(nav.body, /resolveSafeSameOriginUrl/u);
  assert.doesNotMatch(nav.body, /window\.location\.assign\(rawHref\)/u);

  assert.match(
    nav.body,
    /href === "\/trends\.html" \|\|\s*href\.startsWith\("\/trends\.html\?"\)/u,
  );
  assert.match(prefs.body, /SAFE_RELATIVE_HREF_RE/u);

  assert.match(hil.body, /pendingPrefill/u);
  assert.match(hil.body, /PENDING_PREFILL_KEY/u);
  assert.match(hil.body, /sessionStorage\.setItem/u);
  assert.match(hil.body, /new URL\("\/\?view=runs"/u);
  assert.match(hil.body, /new CustomEvent\("ac:navigate"/u);

  assert.doesNotMatch(live.body, /LAST_EVENT_KEY|sessionStorage/u);
});

test("navigation.js and prefs.js reject javascript: and protocol-relative //evil.test hrefs at runtime", async () => {
  const clientDir = path.resolve(import.meta.dirname, "client");
  const navMod = (await import(pathToFileURL(path.join(clientDir, "navigation.js")).href)) as {
    readonly navigateTo: (rawHref: string) => Promise<void>;
  };
  const prefsMod = (await import(pathToFileURL(path.join(clientDir, "prefs.js")).href)) as {
    readonly initPrefs: () => void;
  };
  const assigned: string[] = [];
  const renderedHrefs: string[] = [];
  const storedMap = new Map<string, string>();
  storedMap.set(
    "automation-console.prefs",
    JSON.stringify({
      savedPresets: [
        { label: "XSS", href: "javascript:alert(1)" },
        { label: "Evil", href: "//evil.test/phish" },
        { label: "Backslash", href: "/\\evil.example" },
        { label: "TabCtrl", href: "/\t/evil.example" },
        { label: "Safe", href: "/?view=pulls&filter=Blocked" },
      ],
    }),
  );
  interface FakeDomNode {
    href?: string;
    className: string;
    textContent: string;
    type?: string;
    setAttribute: () => void;
    addEventListener: () => void;
    append: (...children: FakeDomNode[]) => void;
    appendChild: (child: FakeDomNode) => void;
    replaceChildren: () => void;
  }
  const makeNode = (tag: string): FakeDomNode => {
    const node: FakeDomNode = {
      className: "",
      textContent: "",
      setAttribute: () => void 0,
      addEventListener: () => void 0,
      append: (...children) => {
        for (const child of children) {
          if (child.href) renderedHrefs.push(child.href);
        }
      },
      appendChild: (child) => {
        if (child.href) renderedHrefs.push(child.href);
      },
      replaceChildren: () => void 0,
    };
    if (tag === "a") node.href = "";
    return node;
  };
  const presetListNode = makeNode("div");
  const fakes = {
    window: {
      location: {
        origin: "http://127.0.0.1:8775",
        search: "",
        href: "http://127.0.0.1:8775/",
        assign: (u: string) => assigned.push(u),
      },
      localStorage: {
        getItem: (k: string) => storedMap.get(k) ?? null,
        setItem: (k: string, v: string) => storedMap.set(k, v),
      },
      addEventListener: () => void 0,
    },
    document: {
      documentElement: { dataset: {} },
      createElement: (tag: string) => makeNode(tag),
      querySelectorAll: (sel: string) => (sel === "[data-preset-list]" ? [presetListNode] : []),
      querySelector: () => null,
      addEventListener: () => void 0,
    },
  };
  await withGlobals(fakes, async () => {
    prefsMod.initPrefs();
    assert.deepEqual(renderedHrefs, ["/?view=pulls&filter=Blocked"]);

    await navMod.navigateTo("javascript:alert(1)");
    await navMod.navigateTo("//evil.test/phish");
    await navMod.navigateTo("https://evil.test/other");
    assert.deepEqual(assigned, []);
  });
});

test("navigation.js intercepts repo-scoped /trends.html?repo=foo/bar clicks via SPA fragment fetch", async () => {
  const clientDir = path.resolve(import.meta.dirname, "client");
  const navMod = (await import(pathToFileURL(path.join(clientDir, "navigation.js")).href)) as {
    readonly initNavigation: () => void;
  };
  const listeners = new Map<string, (ev: unknown) => void>();
  const fetchedUrls: string[] = [];

  class FakeElement {
    private readonly attrs: Readonly<Record<string, string>>;
    readonly href: string;
    readonly target = "";
    constructor(attrs: Readonly<Record<string, string>>) {
      this.attrs = attrs;
      this.href = `http://127.0.0.1:8775${attrs.href ?? "/"}`;
    }
    hasAttribute(name: string): boolean {
      return Object.hasOwn(this.attrs, name);
    }
    getAttribute(name: string): string | null {
      return Object.hasOwn(this.attrs, name) ? (this.attrs[name] ?? null) : null;
    }
    closest(selector: string): FakeElement | null {
      return selector === "a[href]" ? this : null;
    }
  }

  const fakes = {
    Element: FakeElement,
    HTMLElement: FakeElement,
    HTMLAnchorElement: FakeElement,
    window: {
      location: {
        origin: "http://127.0.0.1:8775",
        search: "",
        href: "http://127.0.0.1:8775/",
        assign: () => void 0,
      },
      setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
      clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
      addEventListener: () => void 0,
    },
    document: {
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: (type: string, fn: (ev: unknown) => void) => listeners.set(type, fn),
    },
    fetch: (url: string) => {
      fetchedUrls.push(url);
      return Promise.resolve({
        ok: true,
        headers: { get: () => "application/json" },
        json: () => Promise.resolve({ html: "" }),
      });
    },
  };
  await withGlobals(fakes, async () => {
    navMod.initNavigation();
    const onClick = listeners.get("click");
    assert.ok(onClick);
    let prevented = false;
    onClick({
      target: new FakeElement({ href: "/trends.html?repo=foo/bar" }),
      defaultPrevented: false,
      button: 0,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      preventDefault: () => {
        prevented = true;
      },
    });
    assert.equal(prevented, true);
    assert.equal(fetchedUrls.length, 1);
    assert.equal(fetchedUrls[0], "http://127.0.0.1:8775/api/fragment?repo=foo%2Fbar&view=delivery");
    await new Promise((r) => setTimeout(r, 10));
  });
});

test("dashboard server serves /report.css, /favicon.svg, and /noise.svg with HTTP 200 and strict CSP", async () => {
  const server = await startDashboardServer({ getSnapshot: emptySnapshot });
  try {
    const expectedCsp =
      "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; media-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

    const rootRes = await fetch(`${server.url}/`);
    assert.equal(rootRes.status, 200);
    const rootCsp = rootRes.headers.get("content-security-policy") ?? "";
    assert.equal(rootCsp, expectedCsp);
    assert.doesNotMatch(rootCsp, /'unsafe-inline'/u);
    assert.match(rootCsp, /style-src 'self';/u);
    assert.match(rootCsp, /img-src 'self';/u);

    const reportCssRes = await fetch(`${server.url}/report.css`);
    assert.equal(reportCssRes.status, 200);
    assert.equal(reportCssRes.headers.get("content-type"), "text/css; charset=utf-8");
    assert.equal(reportCssRes.headers.get("content-security-policy"), expectedCsp);
    const reportCssBody = await reportCssRes.text();
    assert.ok(reportCssBody.length > 100);
    assert.match(reportCssBody, /@layer/u);
    assert.match(reportCssBody, /\.report-doc\b/u);

    const faviconRes = await fetch(`${server.url}/favicon.svg`);
    assert.equal(faviconRes.status, 200);
    assert.equal(faviconRes.headers.get("content-type"), "image/svg+xml; charset=utf-8");
    assert.equal(faviconRes.headers.get("content-security-policy"), expectedCsp);
    const faviconBody = await faviconRes.text();
    assert.match(faviconBody, /<svg\b/u);
    assert.doesNotMatch(faviconBody, /<script\b|javascript:|style=/iu);

    const faviconIcoRes = await fetch(`${server.url}/favicon.ico`);
    assert.equal(faviconIcoRes.status, 204);
    assert.equal(faviconIcoRes.headers.get("content-security-policy"), expectedCsp);
    assert.equal(faviconIcoRes.headers.get("x-frame-options"), "DENY");
    assert.equal(faviconIcoRes.headers.get("x-content-type-options"), "nosniff");
    assert.equal(await faviconIcoRes.text(), "");

    const faviconIcoHead = await fetch(`${server.url}/favicon.ico`, { method: "HEAD" });
    assert.equal(faviconIcoHead.status, 204);

    const noiseRes = await fetch(`${server.url}/noise.svg`);
    assert.equal(noiseRes.status, 200);
    assert.equal(noiseRes.headers.get("content-type"), "image/svg+xml; charset=utf-8");
    assert.equal(noiseRes.headers.get("content-security-policy"), expectedCsp);
    const noiseBody = await noiseRes.text();
    assert.match(noiseBody, /<feTurbulence\b/u);
    assert.doesNotMatch(noiseBody, /<script\b|javascript:|style=/iu);
  } finally {
    await server.close();
  }
});

test("HEAD /api/events answers with the same status and headers as GET", async () => {
  const server = await startDashboardServer({ maxSseSubscribers: 1, getSnapshot: emptySnapshot });
  const ctrl = new AbortController();
  const request = async (method: string) => {
    const res = await fetch(`${server.url}/api/events`, { method, signal: ctrl.signal });
    const transport = /^(?:connection|content-length|date|keep-alive|transfer-encoding)$/u;
    return { status: res.status, headers: [...res.headers].filter(([k]) => !transport.test(k)) };
  };
  try {
    const openHead = await request("HEAD");
    const openGet = await request("GET");
    assert.equal(openGet.status, 200);
    assert.deepEqual(openHead, openGet);
    const fullHead = await request("HEAD");
    const fullGet = await request("GET");
    assert.equal(fullGet.status, 503);
    assert.deepEqual(fullHead, fullGet);
  } finally {
    ctrl.abort();
    await server.close();
  }
});

test("bundled demo run artifacts expose rich multi-turn transcripts and run results for demo-run-101, demo-run-105, and demo-run-114", () => {
  const artifactsDir = path.resolve(
    import.meta.dirname,
    "..",
    "..",
    "..",
    "fixtures",
    "demo-artifacts",
  );
  for (const [runId, expectedStatus] of [
    ["demo-run-101", "fail"],
    ["demo-run-105", "hold"],
    ["demo-run-114", "pass"],
  ] as const) {
    const txResp = handleRunArtifactsRoute(`/api/runs/${runId}/transcript`, {
      runArtifactsDir: artifactsDir,
    });
    assert.ok(txResp, `expected transcript response for ${runId}`);
    assert.equal(txResp.status, 200);
    const lines = txResp.body.transcript as readonly { readonly kind: string }[];
    assert.ok(lines.length >= 8, `expected multi-turn transcript for ${runId}`);
    assert.ok(lines.some((line) => line.kind === "turn.assistant"));
    assert.ok(lines.some((line) => line.kind === "tool.call"));
    assert.ok(lines.some((line) => line.kind === "tool.result"));

    const resResp = handleRunArtifactsRoute(`/api/runs/${runId}/result`, {
      runArtifactsDir: artifactsDir,
    });
    assert.ok(resResp, `expected result response for ${runId}`);
    assert.equal(resResp.status, 200);
    const result = resResp.body.result as { readonly runId: string; readonly status: string };
    assert.equal(result.runId, runId);
    assert.equal(result.status, expectedStatus);
  }
});

test("client modules are served with an ETag and within the strict CSP", () => {
  const router = createClientAssetRouter();
  for (const mod of [
    "entity-evidence.js",
    "entity-decision-dock.js",
    "entity-sections.js",
    "entity-inspector.js",
    "ad-hoc-modal.js",
    "ad-hoc-modal-sections.js",
    "run-tracker.js",
    "delegation-tree.js",
    "prototype-preview.js",
    "prototype-preview-live.js",
  ]) {
    const asset = router.resolveAsset(`/app/${mod}`);
    assert.ok(asset && asset.status === 200, `expected 200 for /app/${mod}`);
    assert.ok(asset.etag?.startsWith('"sha256-'), `expected ETag for /app/${mod}`);
    assert.doesNotMatch(
      asset.body,
      /\.style\./u,
      `${mod} must not mutate .style.* under strict CSP`,
    );
    assert.doesNotMatch(asset.body, /innerHTML/u, `${mod} must not use innerHTML`);
  }

  const sections = router.resolveAsset("/app/entity-sections.js");
  assert.match(sections?.body ?? "", /Locked: protected deploy\/release check/u);
  const preview = router.resolveAsset("/app/prototype-preview.js");
  assert.doesNotMatch(preview?.body ?? "", /<iframe/u, "a preview must not embed a frame");
});

test("client behavioral contracts: check severity sorting and terminal-session-modal asset", async () => {
  const sorted = sortChecksBySeverity([
    { name: "skip-1", conclusion: "SKIPPED" },
    { name: "pass-1", conclusion: "SUCCESS" },
    { name: "pend-1", status: "IN_PROGRESS", conclusion: null },
    { name: "fail-1", conclusion: "FAILURE" },
    { name: "cancel-1", conclusion: "CANCELLED" },
    { name: "stale-1", conclusion: "STALE" },
    { name: "unknown-1", conclusion: "UNEXPECTED_TERMINAL" },
    { name: "skip-2", conclusion: "NEUTRAL" },
    { name: "err-1", conclusion: "TIMED_OUT" },
  ]);
  assert.deepEqual(
    sorted.map((c) => c.name),
    ["fail-1", "cancel-1", "stale-1", "unknown-1", "err-1", "pend-1", "pass-1", "skip-1", "skip-2"],
  );

  const server = await startDashboardServer({
    host: "127.0.0.1",
    port: 0,
    getSnapshot: () => emptySnapshot(),
  });
  try {
    const res = await fetch(`${server.url}/app/terminal-session-modal.js`);
    assert.equal(res.status, 200);
    const body = await res.text();
    assert.match(body, /export function openNewSessionModal/u);
    assert.match(body, /ac-modal-actions/u);

    const helpersRes = await fetch(`${server.url}/app/terminal-workspace-helpers.js`);
    assert.equal(helpersRes.status, 200);
    const helpersBody = await helpersRes.text();
    assert.match(helpersBody, /ac:overlay-open/u);
    assert.match(helpersBody, /ac:overlay-close/u);

    const sectionsRes = await fetch(`${server.url}/app/entity-sections.js`);
    assert.equal(sectionsRes.status, 200);
    assert.match(await sectionsRes.text(), /export function sortChecksBySeverity/u);

    const issueModalsRes = await fetch(`${server.url}/app/entity-issue-modals.js`);
    assert.equal(issueModalsRes.status, 200);
    const issueModalsBody = await issueModalsRes.text();
    assert.match(issueModalsBody, /iss\.commentCount === 1 \? "comment" : "comments"/u);
  } finally {
    await server.close();
  }
});

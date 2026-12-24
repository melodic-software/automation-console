import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { test } from "node:test";

import { analyzeBottlenecks } from "../bottlenecks/index.ts";
import { computeFleetStatus } from "../status/index.ts";
import { queryTraces } from "../trace/index.ts";
import { createClientAssetRouter } from "./client-assets.ts";
import { startDashboardServer } from "./dashboard-server.ts";
import { REDACTED_VALUE, scrubSecrets, scrubSecretText } from "./secret-scrub.ts";
import { createSseEventHub, MAX_EVENT_RING_BUFFER, MAX_SSE_SUBSCRIBERS } from "./sse-events.ts";

function startHubServer(hub: ReturnType<typeof createSseEventHub>): Promise<{
  readonly url: string;
  readonly close: () => Promise<void>;
}> {
  const server = http.createServer((req, res) => {
    const pathname = (req.url ?? "/").split("?")[0];
    if (req.method === "GET" && pathname === "/api/events") {
      hub.handleRequest(req, res);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("failed to bind test SSE server"));
        return;
      }
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        close: () =>
          new Promise<void>((done) => {
            hub.close();
            server.close(() => done());
            server.closeAllConnections();
          }),
      });
    });
  });
}

async function readChunksUntil(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  predicate: (accumulated: string) => boolean,
  timeoutMs = 3000,
): Promise<string> {
  const decoder = new TextDecoder();
  let buf = "";
  const deadline = Date.now() + timeoutMs;
  while (!predicate(buf)) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      throw new Error(`Timed out waiting for SSE chunk. Received:\n${buf}`);
    }
    const next = await Promise.race([
      reader.read(),
      new Promise<never>((_, rej) =>
        setTimeout(() => rej(new Error("SSE read timeout")), remaining),
      ),
    ]);
    if (next.done) break;
    buf += decoder.decode(next.value, { stream: true });
  }
  return buf;
}

test("scrubSecrets redacts tokens and credential keys while preserving telemetry metrics", () => {
  const awsExampleKey = ["AKIA", "IOSFODNN7EXAMPLE"].join("");
  const sampleText = `ghp_secretToken1234 github_pat_abc12345 Bearer myJwtToken.123.456 Basic dXNlcjpwYXNz sk-ant-secretKey9876 AIzaSyDummyKeyValue123456 ${awsExampleKey}`;
  const scrubbedText = scrubSecretText(sampleText);
  for (const leaked of [
    "ghp_secretToken1234",
    "github_pat_abc12345",
    "myJwtToken.123.456",
    "dXNlcjpwYXNz",
    "sk-ant-secretKey9876",
    "AIzaSyDummyKeyValue123456",
    awsExampleKey,
  ]) {
    assert.equal(scrubbedText.includes(leaked), false, `leaked ${leaked}`);
  }
  assert.match(scrubbedText, /Bearer \[REDACTED\]/u);
  assert.match(scrubbedText, /Basic \[REDACTED\]/u);

  const payload = scrubSecrets({
    token: "raw-token-val",
    secret: "raw-secret-val",
    password: "pw",
    authorization: "Bearer abcdef123456",
    apiKey: "key-1234",
    credentialValue: "cred-val",
    tokenSource: "env",
    usage: { inputTokens: 1200, outputTokens: 300 },
    nested: { message: "found gho_leakValue9999 in logs" },
  });
  assert.equal(payload.token, REDACTED_VALUE);
  assert.equal(payload.secret, REDACTED_VALUE);
  assert.equal(payload.password, REDACTED_VALUE);
  assert.equal(payload.authorization, REDACTED_VALUE);
  assert.equal(payload.apiKey, REDACTED_VALUE);
  assert.equal(payload.credentialValue, REDACTED_VALUE);
  assert.equal(payload.tokenSource, "env");
  for (const key of [
    "dbPassword",
    "key-passphrase",
    "app_secret",
    "vendorApiKey",
    "tlsPrivateKey",
    "rawCredentialValue",
    "deployToken",
  ]) {
    assert.deepEqual(scrubSecrets({ [key]: "raw" }), { [key]: REDACTED_VALUE });
  }
  for (const key of ["credentialSecretName", "credentialRef", "tokenSource", "tokenUsage"]) {
    assert.deepEqual(scrubSecrets({ [key]: "label" }), { [key]: "label" });
  }
  assert.equal(payload.usage.inputTokens, 1200);
  assert.equal(payload.nested.message, `found ${REDACTED_VALUE} in logs`);
});

test("SSE hub emits required headers, heartbeats, scrubbed live events, and tailed lifecycle JSONL", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "sse-events-test-"));
  const eventsPath = path.join(dir, "lifecycle-event.v1.jsonl");
  writeFileSync(
    eventsPath,
    `${JSON.stringify({
      schemaVersion: 1,
      eventId: "boot-1",
      eventType: "stage.started",
      timestamp: "2026-12-16T00:00:00Z",
      repository: "acme/web",
      stage: "work",
      status: "running",
    })}\n`,
  );

  const hub = createSseEventHub({
    lifecycleEventsPath: eventsPath,
    heartbeatIntervalMs: 40,
    tailPollIntervalMs: 40,
  });
  const srv = await startHubServer(hub);
  const abortCtrl = new AbortController();
  try {
    const res = await fetch(`${srv.url}/api/events`, {
      signal: abortCtrl.signal,
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "text/event-stream; charset=utf-8");
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(res.headers.get("connection"), "keep-alive");
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.equal(res.headers.get("x-accel-buffering"), "no");
    assert.ok(res.body);

    const reader = res.body.getReader();
    hub.publishEvent({
      schemaVersion: 1,
      eventId: "live-1",
      eventType: "stage.progressed",
      timestamp: "2026-12-16T00:00:01Z",
      repository: "acme/web",
      stage: "work",
      status: "running",
      apiKey: "sk-live-secret9999",
      note: "token ghp_secretLive9999",
    });

    const tailedLine = JSON.stringify({
      schemaVersion: 1,
      eventId: "tail-2",
      eventType: "stage.completed",
      timestamp: "2026-12-16T00:00:02Z",
      repository: "acme/web",
      stage: "work",
      status: "completed",
      authorization: "Bearer hiddenBearerToken1234",
    });
    appendFileSync(eventsPath, tailedLine.slice(0, 20));
    hub.pollNow();
    appendFileSync(eventsPath, `${tailedLine.slice(20)}\n`);
    hub.pollNow();

    const text = await readChunksUntil(
      reader,
      (buf) =>
        buf.includes(": heartbeat ") && buf.includes("id: live-1") && buf.includes("id: tail-2"),
    );
    assert.match(text, /: connected /u);
    assert.match(text, /: heartbeat /u);
    assert.match(text, /event: stage\.progressed/u);
    assert.match(text, /event: stage\.completed/u);
    assert.equal(text.includes("sk-live-secret9999"), false);
    assert.equal(text.includes("ghp_secretLive9999"), false);
    assert.equal(text.includes("hiddenBearerToken1234"), false);
    assert.match(text, /\[REDACTED\]/u);
    await reader.cancel();
  } finally {
    abortCtrl.abort();
    await srv.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("SSE hub enforces Last-Event-ID replay from bounded 200-event ring buffer and 32-subscriber cap", async () => {
  assert.equal(MAX_SSE_SUBSCRIBERS, 32);
  assert.equal(MAX_EVENT_RING_BUFFER, 200);

  const hub = createSseEventHub({ heartbeatIntervalMs: 0 });
  for (let i = 1; i <= 205; i += 1) {
    hub.publishEvent({
      schemaVersion: 1,
      eventId: `evt-${i}`,
      eventType: "stage.progressed",
      timestamp: "2026-12-16T00:00:00Z",
      repository: "acme/web",
      stage: "work",
      status: "running",
    });
  }
  assert.equal(hub.getBufferedEvents().length, 200);
  assert.equal(hub.getBufferedEvents()[0]?.id, "evt-6");

  const srv = await startHubServer(hub);
  const controllers: AbortController[] = [];
  try {
    const replayCtrl = new AbortController();
    controllers.push(replayCtrl);
    const replayRes = await fetch(`${srv.url}/api/events`, {
      headers: { "Last-Event-ID": "evt-203" },
      signal: replayCtrl.signal,
    });
    assert.equal(replayRes.status, 200);
    assert.ok(replayRes.body);
    const replayReader = replayRes.body.getReader();
    const replayed = await readChunksUntil(replayReader, (buf) => buf.includes("id: evt-205"));
    assert.match(replayed, /id: evt-204/u);
    assert.match(replayed, /id: evt-205/u);
    assert.equal(replayed.includes("id: evt-203\n"), false);
    await replayReader.cancel();
    replayCtrl.abort();

    await new Promise((r) => setTimeout(r, 30));

    for (let i = 0; i < MAX_SSE_SUBSCRIBERS; i += 1) {
      const ac = new AbortController();
      controllers.push(ac);
      const r = await fetch(`${srv.url}/api/events`, { signal: ac.signal });
      assert.equal(r.status, 200);
      await r.body?.getReader().read();
    }
    assert.equal(hub.getSubscriberCount(), MAX_SSE_SUBSCRIBERS);

    const overflow = await fetch(`${srv.url}/api/events`);
    assert.equal(overflow.status, 503);
    assert.equal(overflow.headers.get("retry-after"), "5");

    controllers.pop()?.abort();
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(hub.getSubscriberCount(), MAX_SSE_SUBSCRIBERS - 1);

    const replacementCtrl = new AbortController();
    controllers.push(replacementCtrl);
    const okAgain = await fetch(`${srv.url}/api/events`, {
      signal: replacementCtrl.signal,
    });
    assert.equal(okAgain.status, 200);
  } finally {
    for (const ac of controllers) ac.abort();
    await srv.close();
    assert.equal(hub.getSubscriberCount(), 0);
  }
});

test("SSE tailer resets offset and partial line when file is replaced with an equal-sized file", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "sse-rotate-"));
  const eventsPath = path.join(dir, "lifecycle-event.v1.jsonl");
  const rotatedPath = path.join(dir, "lifecycle-event.v1.jsonl.1");
  const nextPath = path.join(dir, "lifecycle-event.v1.jsonl.next");
  try {
    const firstEvent = `${JSON.stringify({
      schemaVersion: 1,
      eventId: "rot-1",
      eventType: "stage.started",
      timestamp: "2026-12-16T00:00:00Z",
      repository: "acme/web",
      stage: "work",
      status: "running",
    })}\n`;
    const secondEvent = `${JSON.stringify({
      schemaVersion: 1,
      eventId: "rot-2",
      eventType: "stage.started",
      timestamp: "2026-12-16T00:00:01Z",
      repository: "acme/web",
      stage: "work",
      status: "running",
    })}\n`;
    assert.equal(Buffer.byteLength(firstEvent), Buffer.byteLength(secondEvent));
    writeFileSync(eventsPath, `${firstEvent}{"partial":`);
    const hub = createSseEventHub({
      lifecycleEventsPath: eventsPath,
      heartbeatIntervalMs: 0,
      tailPollIntervalMs: 0,
    });
    try {
      assert.deepEqual(
        hub.getBufferedEvents().map((e) => e.id),
        ["rot-1"],
      );
      renameSync(eventsPath, rotatedPath);
      writeFileSync(nextPath, secondEvent);
      renameSync(nextPath, eventsPath);
      hub.pollNow();
      assert.deepEqual(
        hub.getBufferedEvents().map((e) => e.id),
        ["rot-1", "rot-2"],
      );
    } finally {
      hub.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("modular client SSE module passes node --check and contains EventSource('/api/events') with zero NaN/undefined/em-dash", () => {
  const router = createClientAssetRouter();
  const sseAsset = router.resolveAsset("/app/live-sse.js");
  assert.ok(sseAsset);
  assert.equal(sseAsset.status, 200);
  const ssePath = router.listClientModulePaths().find((p) => p.endsWith(`${path.sep}live-sse.js`));
  assert.ok(ssePath);
  execFileSync(process.execPath, ["--check", ssePath], { stdio: "pipe" });

  const dir = mkdtempSync(path.join(os.tmpdir(), "sse-syntax-"));
  try {
    const broken = path.join(dir, "broken.mjs");
    writeFileSync(broken, "export const x = (;\n", "utf8");
    assert.throws(() => execFileSync(process.execPath, ["--check", broken], { stdio: "pipe" }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  assert.match(sseAsset.body, /EventSource\("\/api\/events\?replay=50"\)/u);
  assert.doesNotMatch(sseAsset.body, /\bNaN\b/u);
  assert.doesNotMatch(sseAsset.body, /\bundefined\b/u);
  assert.doesNotMatch(sseAsset.body, /\u2014/u);
});

test("Wave B client modules pass syntax checks and enforce zero-reload, overlay, and accessibility invariants", () => {
  const router = createClientAssetRouter();
  const expectedModules = [
    "main.js",
    "overlays.js",
    "hil-validation.js",
    "sparkline-tooltip.js",
    "shortcuts.js",
    "navigation.js",
    "prefs.js",
    "inspector.js",
    "command-palette.js",
    "live-sse.js",
    "hil.js",
  ];
  const sources = new Map<string, string>();
  for (const name of expectedModules) {
    const asset = router.resolveAsset(`/app/${name}`);
    assert.ok(asset, `missing client asset ${name}`);
    assert.equal(asset.status, 200);
    assert.doesNotMatch(asset.body, /\.innerHTML\b/u, `${name} must not assign innerHTML`);
    assert.doesNotMatch(asset.body, /\u2014/u, `${name} must not contain em-dash`);
    const filePath = router.listClientModulePaths().find((p) => p.endsWith(`${path.sep}${name}`));
    assert.ok(filePath, `missing file path for ${name}`);
    execFileSync(process.execPath, ["--check", filePath], { stdio: "pipe" });
    sources.set(name, asset.body);
  }

  const navJs = sources.get("navigation.js") ?? "";
  assert.doesNotMatch(navJs, /window\.location\.(?:assign|reload)/u);
  assert.match(navJs, /startViewTransition/u);
  assert.match(navJs, /nav-progress/u);
  assert.match(navJs, /route-announcer/u);
  assert.match(navJs, /counter-punch/u);
  assert.match(navJs, /\.filter-bar, \.filters, \.paging form, \.scope-pill/u);

  const mainJs = sources.get("main.js") ?? "";
  assert.doesNotMatch(mainJs, /window\.location\.reload/u);
  assert.match(mainJs, /Accept:\s*"application\/json"/u);
  assert.match(mainJs, /frozenNow/u);
  assert.match(mainJs, /tone === "danger" \? "alert" : "status"/u);

  const cmdJs = sources.get("command-palette.js") ?? "";
  assert.match(cmdJs, /aria-activedescendant/u);
  assert.match(cmdJs, /commandIndex/u);
  assert.match(cmdJs, /cmd-row cmdk-item/u);

  const hilJs = sources.get("hil.js") ?? "";
  const hilValidationJs = sources.get("hil-validation.js") ?? "";
  assert.match(hilValidationJs, /FORBIDDEN_CSRF/u);
  assert.match(hilJs, /isCsrfRejection/u);
  assert.match(hilJs, /Session refreshed\. Retry/u);

  const overlaysJs = sources.get("overlays.js") ?? "";
  assert.match(overlaysJs, /overlayStack/u);
  assert.match(overlaysJs, /\.inert\s*=/u);
  assert.match(overlaysJs, /data-transitioning|dataset\.transitioning/u);

  const sparkJs = sources.get("sparkline-tooltip.js") ?? "";
  assert.match(sparkJs, /data-points/u);
  assert.match(sparkJs, /spark-tooltip/u);

  const shortcutsJs = sources.get("shortcuts.js") ?? "";
  assert.match(shortcutsJs, /shortcuts-dialog/u);
});

test("ephemeral snapshot.updated omits SSE id line and Last-Event-ID replays events after intervening numeric IDs", async () => {
  const hub = createSseEventHub({ heartbeatIntervalMs: 0 });
  const srv = await startHubServer(hub);
  const liveCtrl = new AbortController();
  const replayCtrl = new AbortController();
  const gapCtrl = new AbortController();
  try {
    const liveRes = await fetch(`${srv.url}/api/events`, { signal: liveCtrl.signal });
    assert.equal(liveRes.status, 200);
    assert.ok(liveRes.body);
    const liveReader = liveRes.body.getReader();

    const first = hub.publishEvent({ eventType: "stage.started", status: "running" });
    assert.equal(first?.id, "1");
    hub.publishSnapshotUpdated("2026-12-20T22:00:00Z", 5);
    const second = hub.publishEvent({ eventType: "stage.completed", status: "completed" });
    assert.equal(second?.id, "2");

    const liveText = await readChunksUntil(liveReader, (buf) => buf.includes("id: 2\n"));
    assert.match(liveText, /id: 1\nevent: stage\.started/u);
    assert.match(liveText, /\n\nevent: snapshot\.updated\ndata: /u);
    assert.doesNotMatch(liveText, /id:[^\n]*\nevent: snapshot\.updated/u);
    await liveReader.cancel();
    liveCtrl.abort();

    const replayRes = await fetch(`${srv.url}/api/events`, {
      headers: { "Last-Event-ID": "1" },
      signal: replayCtrl.signal,
    });
    assert.ok(replayRes.body);
    const replayText = await readChunksUntil(replayRes.body.getReader(), (buf) =>
      buf.includes("id: 2\n"),
    );
    assert.match(replayText, /id: 2\nevent: stage\.completed/u);
    assert.equal(replayText.includes("id: 1\n"), false);
    assert.equal(replayText.includes("snapshot.updated"), false);

    hub.publishEvent({ eventType: "stage.progressed", status: "running" }, { id: "10" });
    const gapRes = await fetch(`${srv.url}/api/events`, {
      headers: { "Last-Event-ID": "5" },
      signal: gapCtrl.signal,
    });
    assert.ok(gapRes.body);
    const gapText = await readChunksUntil(gapRes.body.getReader(), (buf) =>
      buf.includes("id: 10\n"),
    );
    assert.match(gapText, /id: 10\nevent: stage\.progressed/u);
    assert.equal(gapText.includes("id: 2\n"), false);
  } finally {
    liveCtrl.abort();
    replayCtrl.abort();
    gapCtrl.abort();
    await srv.close();
  }
});

test("SSE tailer decodes multibyte UTF-8 characters split across 64 KiB read chunks without U+FFFD", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "sse-utf8-split-"));
  const eventsPath = path.join(dir, "lifecycle-event.v1.jsonl");
  try {
    const padding = "x".repeat(65_500);
    const line = `${JSON.stringify({
      schemaVersion: 1,
      eventId: "utf8-split-1",
      eventType: "stage.progressed",
      timestamp: "2026-12-16T00:00:00Z",
      repository: "acme/web",
      stage: "work",
      status: "running",
      dispatchMetadata: { summary: `${padding}🚀_after_boundary` },
    })}\n`;
    writeFileSync(eventsPath, line, "utf8");
    const hub = createSseEventHub({
      lifecycleEventsPath: eventsPath,
      heartbeatIntervalMs: 0,
      tailPollIntervalMs: 0,
    });
    try {
      const buffered = hub.getBufferedEvents();
      assert.equal(buffered.length, 1);
      const summary = (buffered[0]?.data.dispatchMetadata as { readonly summary?: string })
        ?.summary;
      assert.ok(summary?.includes("🚀_after_boundary"));
      assert.equal(summary?.includes("\uFFFD"), false);
    } finally {
      hub.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("SSE hub disconnects slow subscribers exceeding pending write budget on broadcast and replay", async () => {
  const { EventEmitter } = await import("node:events");
  const { Writable } = await import("node:stream");

  const createNeverDrainingResponse = () => {
    const stream = new Writable({
      highWaterMark: 16,
      write(_chunk, _enc, _cb) {
        void 0;
      },
    }) as unknown as import("node:http").ServerResponse & {
      writeHead: (code: number, headers?: Record<string, string>) => void;
    };
    stream.writeHead = () => stream;
    return stream;
  };

  const makeMockReq = (headers: Record<string, string> = {}) => {
    const req = new EventEmitter() as import("node:http").IncomingMessage & {
      setTimeout: () => unknown;
    };
    req.headers = headers;
    req.setTimeout = () => req;
    return req;
  };

  const hub = createSseEventHub({
    maxPendingBytes: 1024,
    heartbeatIntervalMs: 0,
    tailPollIntervalMs: 0,
  });
  try {
    const slowRes = createNeverDrainingResponse();
    hub.handleRequest(makeMockReq(), slowRes);
    assert.equal(hub.getSubscriberCount(), 1);

    const payload = "x".repeat(400);
    for (let i = 1; i <= 20; i += 1) {
      hub.publishEvent({
        schemaVersion: 1,
        eventId: `slow-${i}`,
        eventType: "stage.progressed",
        timestamp: "2026-12-16T00:00:00Z",
        note: payload,
      });
    }
    assert.equal(hub.getSubscriberCount(), 0);
    assert.equal(slowRes.destroyed, true);
    assert.ok(slowRes.writableLength <= 1024);

    const replayRes = createNeverDrainingResponse();
    hub.handleRequest(makeMockReq({ "last-event-id": "slow-1" }), replayRes);
    assert.equal(hub.getSubscriberCount(), 0);
    assert.equal(replayRes.destroyed, true);
    assert.ok(replayRes.writableLength <= 1024);
  } finally {
    hub.close();
  }
});

test("SSE tailer bounds oversized incomplete lines and recovers on next newline or truncation", async () => {
  const { appendFileSync, mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { createJsonlFileTailer, MAX_TAIL_LINE_CHARS } = await import("./sse-tail.ts");

  const dir = mkdtempSync(join(tmpdir(), "sse-tail-bound-"));
  const filePath = join(dir, "lifecycle.jsonl");
  const seen: Record<string, unknown>[] = [];
  try {
    const tailer = createJsonlFileTailer(filePath, (rec) => seen.push(rec));
    writeFileSync(filePath, `{"eventId":"huge","pad":"${"a".repeat(MAX_TAIL_LINE_CHARS)}`);
    tailer.poll(false);
    appendFileSync(filePath, `${"b".repeat(128 * 1024)}`);
    tailer.poll(true);
    assert.equal(seen.length, 0);

    appendFileSync(filePath, `"}\n${JSON.stringify({ eventId: "recovered-1", ok: true })}\n`);
    tailer.poll(true);
    assert.equal(seen.length, 1);
    assert.equal(seen[0]?.eventId, "recovered-1");

    appendFileSync(filePath, "x".repeat(MAX_TAIL_LINE_CHARS + 1024));
    tailer.poll(true);
    writeFileSync(filePath, `${JSON.stringify({ eventId: "after-truncate", ok: true })}\n`);
    tailer.poll(true);
    assert.equal(seen.length, 2);
    assert.equal(seen[1]?.eventId, "after-truncate");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("HEAD and GET /api/events send the same response headers", async () => {
  const observedAt = "2026-12-20T12:00:00Z";
  const server = await startDashboardServer({
    getSnapshot: () => ({
      status: computeFleetStatus([], { observedAt }),
      bottlenecks: analyzeBottlenecks({ observedAt }),
      traces: queryTraces([], { observedAt }),
    }),
  });
  const abortCtrl = new AbortController();
  const readHeaders = async (method: string) => {
    const res = await fetch(`${server.url}/api/events`, { method, signal: abortCtrl.signal });
    return Object.fromEntries(
      [...res.headers].filter(([name]) => !["date", "transfer-encoding"].includes(name)),
    );
  };
  try {
    const head = await readHeaders("HEAD");
    assert.deepEqual(head, await readHeaders("GET"));
    assert.equal(head["x-frame-options"], "DENY");
    assert.equal(head["cache-control"], "no-store");
  } finally {
    abortCtrl.abort();
    await server.close();
  }
});

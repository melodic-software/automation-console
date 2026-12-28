import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import { test } from "node:test";

import { createMonitorDaemon, startWebSocketEventBridge } from "../daemon/index.ts";
import { startDashboardServer } from "./dashboard-server.ts";
import { acceptWebSocketUpgrade } from "./terminal/ws-rfc6455.ts";

test("native WebSocket bridge authenticates, filters messages and reconnects after close", async (t) => {
  const server = http.createServer();
  const token = "fixture-bridge-credential";
  const headers: (string | undefined)[] = [];
  server.on("upgrade", (req, socket, head) => {
    headers.push(req.headers.authorization);
    const ws = acceptWebSocketUpgrade(req, socket, head);
    assert.ok(ws);
    if (headers.length > 1) return;
    ws.sendText("bad");
    ws.sendJson({ type: "event-source:ready" });
    ws.sendJson({ type: "event-source:disconnected" });
    ws.sendJson({ type: "push", repo: "../bad" });
    ws.sendJson({ type: "refresh", data: { repo: "../bad" } });
    ws.sendJson({ type: "push", repo: "acme/web", source: token, extra: token });
    ws.sendText('{"type":"refresh","repo":"acme/web"}\n{"type":"refresh","repo":"acme/app"}');
    ws.close();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const lines: string[] = [];
  const done = Promise.withResolvers<void>();
  const stop = startWebSocketEventBridge({
    url: `ws://127.0.0.1:${address.port}/events`,
    token,
    write: (line) => {
      lines.push(line);
      if (headers.length === 2) done.resolve();
      return true;
    },
  });
  t.after(stop);
  const timeout = setTimeout(() => done.reject(new Error("bridge did not reconnect")), 10_000);
  t.after(() => clearTimeout(timeout));
  await done.promise;
  assert.deepEqual(headers, [`Bearer ${token}`, `Bearer ${token}`]);
  assert.deepEqual(lines, [
    '{"type":"event-source:ready"}\n',
    '{"type":"push","repository":"acme/web"}\n',
    '{"type":"refresh","repository":"acme/web"}\n',
    '{"type":"refresh","repository":"acme/app"}\n',
    '{"type":"event-source:disconnected","reconnecting":true}\n',
    '{"type":"event-source:ready"}\n',
  ]);
});

test("/healthz reports the live collector event source before a new collection cycle", async (t) => {
  const daemon = createMonitorDaemon({
    repos: [],
    enabled: false,
    cacheFilePath: null,
    token: "sensitive-fixture",
    eventSource: {
      name: "broken",
      isActive: () => false,
      start: () => {
        throw new Error("sensitive-fixture failed");
      },
      stop: () => {},
    },
  });
  t.after(() => daemon.stop());
  const server = await startDashboardServer({ getSnapshot: daemon.getState });
  t.after(() => server.close());
  const health = async () =>
    (await (await fetch(`${server.url}/healthz`)).json()) as {
      eventSource: unknown;
      collector: { eventSource: unknown };
    };
  assert.deepEqual((await health()).eventSource, {
    state: "disabled",
    lastEventAt: null,
    reconnectCount: 0,
    lastError: null,
  });
  await daemon.start();
  const data = await health();
  assert.deepEqual(data.eventSource, {
    state: "error",
    lastEventAt: null,
    reconnectCount: 0,
    lastError: "[REDACTED] failed",
  });
  assert.deepEqual(data.collector.eventSource, data.eventSource);
  const state = (await (await fetch(`${server.url}/api/state`)).json()) as {
    snapshot: { collector: { eventSource: unknown } };
  };
  assert.deepEqual(state.snapshot.collector.eventSource, data.eventSource);
});

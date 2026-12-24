import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { test } from "node:test";

import { createCapacityPolicy } from "../../shared/capacity-policy.ts";
import { startDashboardServer } from "./dashboard-server.ts";
import { createHarnessRegistry } from "./terminal/harnesses.ts";
import { createTerminalWsBridge } from "./terminal/terminal-ws-bridge.ts";
import { createTmuxSessionStore } from "./terminal/tmux-session-store.ts";
import { acceptWebSocketUpgrade } from "./terminal/ws-rfc6455.ts";
import { emptySnapshot } from "./test-server.ts";

function encodeClientTextFrame(text: string): Buffer {
  const payload = Buffer.from(text, "utf8");
  const mask = randomBytes(4);
  const len = payload.length;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x81;
    header[1] = 0x80 | len;
  } else {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x81;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
  }
  const masked = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i += 1) masked[i] = (payload[i] ?? 0) ^ (mask[i & 3] ?? 0);
  return Buffer.concat([header, mask, masked]);
}

function rawUpgradeStatus(
  port: number,
  wsPath: string,
  headers: Readonly<Record<string, string>>,
): Promise<number> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: "127.0.0.1", port });
    let buf = "";
    socket.on("connect", () => {
      const lines = [
        `GET ${wsPath} HTTP/1.1`,
        ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`),
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Key: ${randomBytes(16).toString("base64")}`,
        "Sec-WebSocket-Version: 13",
        "",
        "",
      ];
      socket.write(lines.join("\r\n"));
    });
    socket.on("data", (chunk: Buffer) => {
      buf += chunk.toString("utf8");
      const firstLine = buf.split("\r\n")[0] ?? "";
      const match = /^HTTP\/1\.1\s+(\d{3})/u.exec(firstLine);
      if (match?.[1]) {
        socket.destroy();
        resolve(Number(match[1]));
      }
    });
    socket.on("error", reject);
  });
}

function readNextServerFrame(
  buf: Buffer,
): { readonly opcode: number; readonly payload: Buffer; readonly next: Buffer } | null {
  if (buf.length < 2) return null;
  const opcode = (buf[0] ?? 0) & 0x0f;
  let len = (buf[1] ?? 0) & 0x7f;
  let offset = 2;
  if (len === 126) {
    if (buf.length < 4) return null;
    len = buf.readUInt16BE(2);
    offset = 4;
  } else if (len === 127) {
    if (buf.length < 10) return null;
    len = Number(buf.readBigUInt64BE(2));
    offset = 10;
  }
  if (buf.length < offset + len) return null;
  return { opcode, payload: buf.subarray(offset, offset + len), next: buf.subarray(offset + len) };
}

interface WsClientFrame {
  readonly type?: string;
  readonly data?: string;
  readonly reason?: string;
  readonly state?: string;
  readonly exitCode?: number | null;
  readonly lastErrorOutput?: string;
}

function connectWs(port: number, wsPath: string, csrfToken: string) {
  return new Promise<{
    readonly sendJson: (obj: unknown) => void;
    readonly waitForOutput: (substr: string, timeoutMs?: number) => Promise<string>;
    readonly waitForMessage: (
      predicate: (m: WsClientFrame) => boolean,
      timeoutMs?: number,
    ) => Promise<WsClientFrame>;
    readonly close: () => Promise<void>;
    readonly endHalfOpenFin: () => void;
  }>((resolve, reject) => {
    const socket = net.createConnection({ host: "127.0.0.1", port });
    const key = randomBytes(16).toString("base64");
    let handshakeDone = false;
    let buf: Buffer<ArrayBufferLike> = Buffer.alloc(0);
    const messages: WsClientFrame[] = [];
    const waiters: Array<{
      readonly substr: string;
      readonly resolve: (out: string) => void;
      readonly timer: ReturnType<typeof setTimeout>;
    }> = [];
    const msgWaiters: Array<{
      readonly predicate: (m: WsClientFrame) => boolean;
      readonly resolve: (m: WsClientFrame) => void;
      readonly timer: ReturnType<typeof setTimeout>;
    }> = [];

    const joinedOutput = () =>
      messages
        .filter((m) => m.type === "output")
        .map((m) => m.data ?? "")
        .join("");

    const notifyMsgWaiters = () => {
      const latest = messages.at(-1);
      if (!latest) return;
      for (let i = msgWaiters.length - 1; i >= 0; i -= 1) {
        const w = msgWaiters[i];
        if (!w?.predicate(latest)) continue;
        msgWaiters.splice(i, 1);
        clearTimeout(w.timer);
        w.resolve(latest);
      }
    };

    const notifyWaiters = () => {
      const out = joinedOutput();
      for (let i = waiters.length - 1; i >= 0; i -= 1) {
        const w = waiters[i];
        if (!w || !out.includes(w.substr)) continue;
        waiters.splice(i, 1);
        clearTimeout(w.timer);
        w.resolve(out);
      }
      notifyMsgWaiters();
    };

    const drainFrames = () => {
      for (let frame = readNextServerFrame(buf); frame !== null; frame = readNextServerFrame(buf)) {
        buf = frame.next;
        if (frame.opcode !== 0x1) continue;
        try {
          messages.push(
            JSON.parse(frame.payload.toString("utf8")) as { type?: string; data?: string },
          );
          notifyWaiters();
        } catch {
          void 0;
        }
      }
    };

    socket.on("connect", () => {
      socket.write(
        [
          `GET ${wsPath} HTTP/1.1`,
          `Host: 127.0.0.1:${port}`,
          `Origin: http://127.0.0.1:${port}`,
          "Sec-Fetch-Site: same-origin",
          "Upgrade: websocket",
          "Connection: Upgrade",
          `Sec-WebSocket-Key: ${key}`,
          `Sec-WebSocket-Protocol: ac-terminal.v1, ac-token.${csrfToken}`,
          "Sec-WebSocket-Version: 13",
          "",
          "",
        ].join("\r\n"),
      );
    });
    socket.on("data", (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      if (!handshakeDone) {
        const idx = buf.indexOf("\r\n\r\n");
        if (idx === -1) return;
        const head = buf.subarray(0, idx).toString("utf8");
        buf = buf.subarray(idx + 4);
        if (!head.startsWith("HTTP/1.1 101")) {
          socket.destroy();
          reject(new Error(`WS upgrade failed: ${head.split("\r\n")[0]}`));
          return;
        }
        handshakeDone = true;
        resolve({
          sendJson: (obj) => socket.write(encodeClientTextFrame(JSON.stringify(obj))),
          waitForOutput: (substr, timeoutMs = 6000) =>
            new Promise((res, rej) => {
              const out = joinedOutput();
              if (out.includes(substr)) return res(out);
              const timer = setTimeout(
                () => rej(new Error(`Timed out waiting for "${substr}" in: ${joinedOutput()}`)),
                timeoutMs,
              );
              waiters.push({ substr, resolve: res, timer });
            }),
          waitForMessage: (predicate, timeoutMs = 6000) =>
            new Promise((res, rej) => {
              const found = messages.find(predicate);
              if (found) return res(found);
              const timer = setTimeout(
                () => rej(new Error("Timed out waiting for WS control message")),
                timeoutMs,
              );
              msgWaiters.push({ predicate, resolve: res, timer });
            }),
          close: () =>
            new Promise<void>((done) => {
              socket.once("close", () => done());
              socket.end();
              setTimeout(() => {
                socket.destroy();
                done();
              }, 200);
            }),
          endHalfOpenFin: () => {
            socket.end();
          },
        });
      }
      drainFrames();
    });
    socket.on("error", reject);
  });
}

test("terminal dock fails closed by default (403 on HTTP and WS) and serves vendored static assets safely", async () => {
  const server = await startDashboardServer({
    getSnapshot: () => emptySnapshot("2026-04-01T00:00:00Z"),
    terminal: { env: {} },
  });
  try {
    const sessRes = await fetch(`${server.url}/api/sessions`);
    assert.equal(sessRes.status, 403);

    const wsStatus = await rawUpgradeStatus(server.port, "/ws/terminal/sess-1", {
      Host: `127.0.0.1:${server.port}`,
      Origin: server.url,
      "X-Console-Token": server.csrfToken,
    });
    assert.equal(wsStatus, 403);

    const xtermJs = await fetch(`${server.url}/vendor/xterm.min.js`);
    assert.equal(xtermJs.status, 200);
    assert.equal(xtermJs.headers.get("content-type"), "application/javascript; charset=utf-8");

    const xtermCss = await fetch(`${server.url}/vendor/xterm.min.css`);
    assert.equal(xtermCss.status, 200);
    assert.equal(xtermCss.headers.get("content-type"), "text/css; charset=utf-8");

    const traversal = await fetch(`${server.url}/vendor/pty-bridge.py`);
    assert.equal(traversal.status, 404);

    const wsClient = await fetch(`${server.url}/app/terminal-workspace.js`);
    assert.equal(wsClient.status, 200);
    const clientCode = await wsClient.text();
    assert.match(clientCode, /initTerminalWorkspace/u);
    assert.match(clientCode, /ac:fragment-swapped/u);
    assert.doesNotMatch(clientCode, /\.innerHTML\b/u);
    assert.doesNotMatch(clientCode, /\u2014/u);

    const helpersClient = await fetch(`${server.url}/app/terminal-workspace-helpers.js`);
    assert.equal(helpersClient.status, 200);
  } finally {
    await server.close();
  }
});

test("terminal HTTP/WS routes enforce Host (421), Origin/CSWSH (403), CSRF (403), $HOME containment (403), and capacity guard (429)", async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "ac-term-sec-"));
  const outsideDir = mkdtempSync(path.join(os.tmpdir(), "ac-term-out-"));
  try {
    const healthySnapshot = (activeLocalAgents: number, cwd: string) => ({
      observedAt: "2026-12-24T00:00:00Z",
      cpuCount: 8,
      loadAvg1m: 1,
      cpuUtilizationRatio: 0.12,
      memTotalBytes: 16 * 1024 ** 3,
      memAvailableBytes: 8 * 1024 ** 3,
      memAvailableRatio: 0.5,
      worktreesPath: cwd,
      worktreesFreeBytes: 50 * 1024 ** 3,
      tmpFreeBytes: 10 * 1024 ** 3,
      activeLocalAgents,
      source: "injected" as const,
    });

    const server = await startDashboardServer({
      getSnapshot: () => emptySnapshot("2026-04-01T00:00:00Z"),
      auditLog: { filePath: path.join(tmpDir, "audit.v1.jsonl") },
      terminal: {
        enabled: true,
        socketName: `ac-sec-${process.pid}`,
        ledgerPath: path.join(tmpDir, "sessions.json"),
        defaultCwd: tmpDir,
        workspaceOptions: { homeDir: tmpDir },
        sessionStoreOptions: {
          runTmux: () => "",
          capacityGuard: createCapacityPolicy({ maxConcurrentLocalAgents: 1 }),
          readCapacitySnapshot: () => healthySnapshot(1, tmpDir),
        },
      },
    });

    try {
      const badHostWs = await rawUpgradeStatus(server.port, "/ws/terminal/sess-1", {
        Host: `evil.example:${server.port}`,
        Origin: server.url,
      });
      assert.equal(badHostWs, 421);

      const badOriginWs = await rawUpgradeStatus(server.port, "/ws/terminal/sess-1", {
        Host: `127.0.0.1:${server.port}`,
        Origin: "https://evil.example",
        "X-Console-Token": server.csrfToken,
      });
      assert.equal(badOriginWs, 403);

      const missingOriginWs = await rawUpgradeStatus(server.port, "/ws/terminal/sess-1", {
        Host: `127.0.0.1:${server.port}`,
        "X-Console-Token": server.csrfToken,
      });
      assert.equal(missingOriginWs, 403);

      const missingTokenWs = await rawUpgradeStatus(server.port, "/ws/terminal/sess-1", {
        Host: `127.0.0.1:${server.port}`,
        Origin: server.url,
      });
      assert.equal(missingTokenWs, 403);

      const malformedIdWs = await rawUpgradeStatus(server.port, "/ws/terminal/%ZZ", {
        Host: `127.0.0.1:${server.port}`,
        Origin: server.url,
        "Sec-WebSocket-Protocol": `ac-terminal.v1, ac-token.${server.csrfToken}`,
      });
      assert.equal(malformedIdWs, 400);

      const noCsrf = await fetch(`${server.url}/api/sessions`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: server.url },
        body: JSON.stringify({ harnessId: "shell", cwd: tmpDir }),
      });
      assert.equal(noCsrf.status, 403);

      const badOpt = await fetch(`${server.url}/api/sessions`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: server.url,
          "x-console-token": server.csrfToken,
        },
        body: JSON.stringify({ harnessId: "shell", cwd: tmpDir, options: { bogusFlag: true } }),
      });
      assert.equal(badOpt.status, 400);

      const headers = {
        "content-type": "application/json",
        origin: server.url,
        "x-console-token": server.csrfToken,
      };
      const badHarness = await fetch(`${server.url}/api/sessions`, {
        method: "POST",
        headers,
        body: JSON.stringify({ harnessId: 5, cwd: tmpDir }),
      });
      assert.equal(badHarness.status, 400);
      const badIdDelete = await fetch(`${server.url}/api/sessions/%ZZ`, {
        method: "DELETE",
        headers,
      });
      assert.equal(badIdDelete.status, 400);
      const badIdPark = await fetch(`${server.url}/api/sessions/%ZZ/park`, {
        method: "POST",
        headers,
      });
      assert.equal(badIdPark.status, 400);

      const capBlocked = await fetch(`${server.url}/api/sessions`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: server.url,
          "x-console-token": server.csrfToken,
        },
        body: JSON.stringify({ harnessId: "shell", cwd: tmpDir }),
      });
      assert.equal(capBlocked.status, 429);

      const escapeBrowse = await fetch(
        `${server.url}/api/fs/browse?path=${encodeURIComponent(outsideDir)}`,
      );
      assert.equal(escapeBrowse.status, 403);

      const protoAction = await fetch(`${server.url}/api/sessions/sess-1/toString`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: server.url,
          "x-console-token": server.csrfToken,
        },
        body: "{}",
      });
      assert.equal(protoAction.status, 405);
    } finally {
      await server.close();
    }
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
    rmSync(outsideDir, { recursive: true, force: true });
  }
});

test("live tmux + pty-bridge.py + RFC 6455 WS survives detach/reattach, stop/cold-resume, non-zero exit capture, and implements TerminalSessionPort", async (t) => {
  if (
    spawnSync("tmux", ["-V"], { stdio: "ignore" }).status !== 0 ||
    spawnSync("python3", ["--version"], { stdio: "ignore" }).status !== 0
  ) {
    t.skip("tmux or python3 unavailable in test environment");
    return;
  }
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "ac-term-live-"));
  const socketName = `ac-live-${process.pid}-${Date.now().toString(36)}`;
  const ledgerPath = path.join(tmpDir, "sessions.json");
  const auditPath = path.join(tmpDir, "audit.v1.jsonl");
  const harnessRegistry = createHarnessRegistry();
  const sessionStore = createTmuxSessionStore({
    socketName,
    ledgerPath,
    harnessRegistry,
    defaultCwd: tmpDir,
    env: { AUTOMATION_CONSOLE_CAPACITY_GUARD_DISABLED: "true" },
  });

  const server = await startDashboardServer({
    getSnapshot: () => emptySnapshot("2026-04-01T00:00:00Z"),
    auditLog: { filePath: auditPath },
    terminal: {
      enabled: true,
      socketName,
      ledgerPath,
      defaultCwd: tmpDir,
      harnessRegistry,
      sessionStore,
    },
  });

  const hdrs = {
    "content-type": "application/json",
    origin: server.url,
    "x-console-token": server.csrfToken,
  };

  try {
    const spawnRes = await fetch(`${server.url}/api/sessions`, {
      method: "POST",
      headers: hdrs,
      body: JSON.stringify({
        harnessId: "shell",
        title: "Live Proof Shell",
        cwd: tmpDir,
        options: { noProfile: true },
        itemId: "acme/app#42",
        itemTitle: "Fix build",
      }),
    });
    assert.equal(spawnRes.status, 201);
    const { session } = (await spawnRes.json()) as {
      readonly session: { readonly id: string; readonly hostId: string; readonly state: string };
    };
    assert.equal(session.state, "running");
    assert.ok(session.hostId.length > 0);

    const ws1 = await connectWs(
      server.port,
      `/ws/terminal/${session.id}?cols=100&rows=30`,
      server.csrfToken,
    );
    await ws1.waitForOutput("$");
    ws1.sendJson({
      type: "input",
      data: 'export LIVE_PROOF=SURVIVED_REATTACH && echo "OK"_"ONE"\r',
    });
    await ws1.waitForOutput("OK_ONE");
    ws1.endHalfOpenFin();
    await new Promise((r) => setTimeout(r, 250));
    await ws1.close();

    const parkRes = await fetch(`${server.url}/api/sessions/${session.id}/park`, {
      method: "POST",
      headers: hdrs,
      body: "{}",
    });
    assert.equal(parkRes.status, 200);
    const patchRes = await fetch(`${server.url}/api/sessions/${session.id}`, {
      method: "PATCH",
      headers: hdrs,
      body: JSON.stringify({ title: "Renamed Live Shell", category: "planning" }),
    });
    assert.equal(patchRes.status, 200);
    const patched = (await patchRes.json()) as {
      readonly session: { readonly title: string; readonly category: string };
    };
    assert.equal(patched.session.title, "Renamed Live Shell");
    assert.equal(patched.session.category, "planning");

    const ws2 = await connectWs(
      server.port,
      `/ws/terminal/${session.id}?cols=120&rows=36`,
      server.csrfToken,
    );
    await ws2.waitForOutput("OK_ONE");
    ws2.sendJson({ type: "input", data: 'echo "PROOF"":$LIVE_PROOF"\r' });
    await ws2.waitForOutput("PROOF:SURVIVED_REATTACH");

    const wsEvictor = await connectWs(
      server.port,
      `/ws/terminal/${session.id}?cols=120&rows=36`,
      server.csrfToken,
    );
    const detachedMsg = await ws2.waitForMessage((m) => m.type === "detached");
    assert.equal(detachedMsg.reason, "attached-elsewhere");
    await ws2.close();
    await wsEvictor.close();

    const stopRes = await fetch(`${server.url}/api/sessions/${session.id}/stop`, {
      method: "POST",
      headers: hdrs,
      body: "{}",
    });
    assert.equal(stopRes.status, 200);
    const stopped = (await stopRes.json()) as {
      readonly session: { readonly lastErrorOutput: string };
    };
    assert.equal(stopped.session.lastErrorOutput, "");

    const resumeRes = await fetch(`${server.url}/api/sessions/${session.id}/resume`, {
      method: "POST",
      headers: hdrs,
      body: "{}",
    });
    assert.equal(resumeRes.status, 200);
    const resumed = (await resumeRes.json()) as { readonly coldResumed: boolean };
    assert.equal(resumed.coldResumed, true);

    const ws3 = await connectWs(server.port, `/ws/terminal/${session.id}`, server.csrfToken);
    await ws3.waitForOutput("$");
    ws3.sendJson({ type: "input", data: 'echo "RESUME"_"READY"\r' });
    await ws3.waitForOutput("RESUME_READY");
    const fakeSecret = ["ghp", "live", "000000000009"].join("_");
    ws3.sendJson({
      type: "input",
      data: `echo "NONZERO"_"ERR_TEXT ${fakeSecret}" && exit 2\r`,
    });
    await ws3.waitForOutput("NONZERO_ERR_TEXT");
    const exitedStateFrame = await ws3.waitForMessage(
      (m) => m.type === "state" && m.state === "exited",
    );
    assert.equal(exitedStateFrame.exitCode, 2);
    assert.ok(exitedStateFrame.lastErrorOutput?.includes("NONZERO_ERR_TEXT"));
    assert.equal(exitedStateFrame.lastErrorOutput?.includes(fakeSecret), false);

    type ListedSession = {
      readonly id: string;
      readonly state: string;
      readonly exitCode: number | null;
      readonly lastErrorOutput: string;
    };
    const listRes = await fetch(`${server.url}/api/sessions`);
    const listed = (await listRes.json()) as { readonly sessions: readonly ListedSession[] };
    const exited = listed.sessions.find((s) => s.id === session.id);
    await ws3.close();
    assert.equal(exited?.state, "exited", `exited=${JSON.stringify(exited)}`);
    assert.equal(exited?.exitCode, 2, `exited=${JSON.stringify(exited)}`);
    assert.ok(exited?.lastErrorOutput.includes("NONZERO_ERR_TEXT"));
    assert.equal(exited?.lastErrorOutput.includes(fakeSecret), false);
    assert.equal(readFileSync(ledgerPath, "utf8").includes(fakeSecret), false);

    const portList = await sessionStore.list();
    assert.equal(portList.ok, true);
    if (portList.ok) assert.equal(portList.value.length, 1);

    const cleanRes = await fetch(`${server.url}/api/sessions/cleanup`, {
      method: "POST",
      headers: hdrs,
      body: JSON.stringify({ mode: "purge-finished" }),
    });
    assert.equal(cleanRes.status, 200);
    const cleaned = (await cleanRes.json()) as { readonly affected: number };
    assert.equal(cleaned.affected, 1);

    const auditActions = readFileSync(auditPath, "utf8")
      .trim()
      .split("\n")
      .map((line) => (JSON.parse(line) as { readonly action: string }).action);
    for (const expectedAction of [
      "terminal.spawn",
      "terminal.park",
      "terminal.update",
      "terminal.stop",
      "terminal.resume",
      "terminal.cleanup",
    ]) {
      assert.ok(auditActions.includes(expectedAction), `missing audit action ${expectedAction}`);
    }

    const bridge = createTerminalWsBridge({ sessionStore });
    const sFin = sessionStore.spawnSession({
      harnessId: "shell",
      cwd: tmpDir,
      options: { noProfile: true },
    });
    const rawServer = net.createServer({ allowHalfOpen: true }, (sock) => {
      sock.once("data", () => {
        const ws = acceptWebSocketUpgrade(
          {
            headers: {
              "sec-websocket-key": randomBytes(16).toString("base64"),
              "sec-websocket-version": "13",
            },
          } as never,
          sock,
          Buffer.alloc(0),
        );
        if (ws) bridge.attach(ws, sFin.id, 80, 24);
      });
    });
    let client: net.Socket | null = null;
    try {
      await new Promise<void>((res) => rawServer.listen(0, "127.0.0.1", () => res()));
      const addr = rawServer.address() as net.AddressInfo;
      client = net.createConnection({ host: "127.0.0.1", port: addr.port });
      await new Promise<void>((res) => client?.once("connect", () => res()));
      client.write("GET / HTTP/1.1\r\n\r\n");
      await new Promise<void>((res) => client?.once("data", () => res()));
      assert.equal(bridge.activeCount(), 1);
      client.end();
      for (let i = 0; i < 30 && bridge.activeCount() > 0; i += 1) {
        await new Promise((r) => setTimeout(r, 50));
      }
      assert.equal(bridge.activeCount(), 0);
    } finally {
      client?.destroy();
      bridge.closeAll();
      rawServer.close();
    }
  } finally {
    await server.close();
    try {
      execFileSync("tmux", ["-L", socketName, "kill-server"], { stdio: "ignore" });
    } catch {
      void 0;
    }
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("cold-resume enforces CapacityGuardPort pre-flight BEFORE killing an exited pane", async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "ac-resume-cap-"));
  const killed: string[] = [];
  let activeAgents = 0;
  let deadTmuxName = "";
  try {
    const store = createTmuxSessionStore({
      socketName: `ac-cap-res-${process.pid}`,
      ledgerPath: path.join(tmpDir, "sessions.json"),
      harnessRegistry: createHarnessRegistry({ homeDir: tmpDir }),
      defaultCwd: tmpDir,
      capacityGuard: createCapacityPolicy({ maxConcurrentLocalAgents: 1 }),
      readCapacitySnapshot: (_n, cwd) => ({
        observedAt: "2026-12-24T00:00:00Z",
        cpuCount: 8,
        loadAvg1m: 1,
        cpuUtilizationRatio: 0.1,
        memTotalBytes: 16 * 1024 ** 3,
        memAvailableBytes: 8 * 1024 ** 3,
        memAvailableRatio: 0.5,
        worktreesPath: cwd,
        worktreesFreeBytes: 50 * 1024 ** 3,
        tmpFreeBytes: 10 * 1024 ** 3,
        activeLocalAgents: activeAgents,
        source: "injected",
      }),
      runTmux: (_sock, args) => {
        if (args[0] === "kill-session") killed.push(args.join(" "));
        if (args[0] === "list-panes" && deadTmuxName) {
          return `${deadTmuxName}\t1\t1\t\t%1\t123\t0\t${tmpDir}\n`;
        }
        return "";
      },
    });
    const spawned = store.spawnSession({ harnessId: "shell", cwd: tmpDir });
    deadTmuxName = spawned.tmuxName;
    assert.equal(store.getSession(spawned.id)?.state, "exited");
    killed.length = 0;
    activeAgents = 1;

    const server = await startDashboardServer({
      getSnapshot: () => emptySnapshot("2026-04-01T00:00:00Z"),
      terminal: { enabled: true, sessionStore: store, defaultCwd: tmpDir },
    });
    try {
      const res = await fetch(`${server.url}/api/sessions/${spawned.id}/resume`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: server.url,
          "x-console-token": server.csrfToken,
        },
        body: "{}",
      });
      assert.equal(res.status, 429);
      assert.equal(killed.length, 0);
    } finally {
      await server.close();
    }
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

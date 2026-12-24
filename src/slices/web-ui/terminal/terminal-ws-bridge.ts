import { type ChildProcess, spawn } from "node:child_process";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";

import { scrubSecretText } from "../secret-scrub.ts";
import { sanitizeChildEnv } from "./tmux-runner.ts";
import type { TmuxSessionStore } from "./tmux-session-store.ts";
import { createPtyOutputCoalescer, type WebSocketConnection } from "./ws-rfc6455.ts";

const DEFAULT_PTY_BRIDGE_PATH = path.resolve(
  import.meta.dirname,
  "..",
  "..",
  "..",
  "..",
  "assets",
  "terminal",
  "pty-bridge.py",
);

/** Options configuring the Python stdlib PTY-to-WebSocket bridge. */
export interface TerminalWsBridgeOptions {
  readonly sessionStore: TmuxSessionStore;
  readonly ptyBridgePath?: string | undefined;
  readonly pythonBin?: string | undefined;
  readonly coalesceWindowMs?: number | undefined;
  readonly coalesceMaxBytes?: number | undefined;
}

/** Manager attaching RFC 6455 WebSockets to isolated tmux sessions via pty-bridge.py. */
export interface TerminalWsBridge {
  readonly attach: (ws: WebSocketConnection, sessionId: string, cols: number, rows: number) => void;
  readonly closeAll: () => void;
  readonly activeCount: () => number;
}

function sendBridgeCmd(bridge: ChildProcess, cmd: Record<string, unknown>): void {
  if (!bridge.killed && bridge.stdin?.writable) {
    bridge.stdin.write(`${JSON.stringify(cmd)}\n`);
  }
}

function parseJsonRecord(raw: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function handleClientMessage(rawText: string, bridge: ChildProcess, ws: WebSocketConnection): void {
  const msg = parseJsonRecord(rawText);
  if (!msg) return;
  if (msg.type === "input" && typeof msg.data === "string") {
    const b64 =
      msg.encoding === "base64" ? msg.data : Buffer.from(msg.data, "utf8").toString("base64");
    sendBridgeCmd(bridge, { type: "input", data: b64 });
  } else if (msg.type === "resize") {
    sendBridgeCmd(bridge, {
      type: "resize",
      cols: Number(msg.cols) || 120,
      rows: Number(msg.rows) || 36,
    });
  } else if (msg.type === "ping") {
    ws.sendJson({ type: "pong" });
  }
}

function emitTerminalStateFrame(params: {
  readonly ws: WebSocketConnection;
  readonly utf8Decoder: StringDecoder;
  readonly coalescer: ReturnType<typeof createPtyOutputCoalescer>;
  readonly latest: ReturnType<TmuxSessionStore["getSession"]>;
  readonly fallbackCode: unknown;
}): void {
  const tail = params.utf8Decoder.end();
  if (tail) params.coalescer.push(tail);
  params.coalescer.flush();
  params.ws.sendJson({
    type: "state",
    state: params.latest?.state ?? "detached",
    code: params.latest?.exitCode ?? params.fallbackCode ?? 0,
    exitCode: params.latest?.exitCode ?? null,
    lastSnapshot: scrubSecretText(params.latest?.lastSnapshot ?? ""),
    lastErrorOutput: scrubSecretText(params.latest?.lastErrorOutput ?? ""),
  });
}

function dispatchBridgeLine(params: {
  readonly line: string;
  readonly sessionId: string;
  readonly utf8Decoder: StringDecoder;
  readonly coalescer: ReturnType<typeof createPtyOutputCoalescer>;
  readonly sessionStore: TmuxSessionStore;
  readonly ws: WebSocketConnection;
  readonly exitSent: { value: boolean };
}): void {
  const msg = parseJsonRecord(params.line);
  if (!msg) return;
  if (msg.type === "output" && typeof msg.data === "string") {
    const text = params.utf8Decoder.write(Buffer.from(msg.data, "base64"));
    if (text) params.coalescer.push(text);
    return;
  }
  if (msg.type !== "exit" || params.exitSent.value) return;
  params.exitSent.value = true;
  params.sessionStore.captureSnapshot(params.sessionId);
  const latest = params.sessionStore.getSession(params.sessionId);
  if (latest?.state === "running") {
    const tail = params.utf8Decoder.end();
    if (tail) params.coalescer.push(tail);
    params.coalescer.flush();
    params.ws.sendJson({
      type: "detached",
      reason: "attached-elsewhere",
      message: "Detached by another tab",
    });
    return;
  }
  emitTerminalStateFrame({
    ws: params.ws,
    utf8Decoder: params.utf8Decoder,
    coalescer: params.coalescer,
    latest,
    fallbackCode: msg.code,
  });
}

function startPaneExitWatcher(params: {
  readonly bridge: ChildProcess;
  readonly sessionId: string;
  readonly utf8Decoder: StringDecoder;
  readonly coalescer: ReturnType<typeof createPtyOutputCoalescer>;
  readonly sessionStore: TmuxSessionStore;
  readonly ws: WebSocketConnection;
  readonly exitSent: { value: boolean };
}): ReturnType<typeof setInterval> {
  const timer = setInterval(() => {
    if (params.exitSent.value || params.bridge.killed) return;
    const latest = params.sessionStore.getSession(params.sessionId);
    if (latest?.state !== "exited") return;
    params.exitSent.value = true;
    clearInterval(timer);
    emitTerminalStateFrame({
      ws: params.ws,
      utf8Decoder: params.utf8Decoder,
      coalescer: params.coalescer,
      latest,
      fallbackCode: latest.exitCode ?? 0,
    });
    sendBridgeCmd(params.bridge, { type: "detach" });
  }, 250);
  timer.unref();
  return timer;
}

/** Create a manager bridging RFC 6455 WebSockets to tmux panes via assets/terminal/pty-bridge.py. */
export function createTerminalWsBridge(options: TerminalWsBridgeOptions): TerminalWsBridge {
  const ptyBridgePath = options.ptyBridgePath ?? DEFAULT_PTY_BRIDGE_PATH;
  const pythonBin = options.pythonBin ?? "python3";
  const activeBridges = new Set<ChildProcess>();

  function attach(
    ws: WebSocketConnection,
    sessionId: string,
    initialCols: number,
    initialRows: number,
  ): void {
    const session = options.sessionStore.getSession(sessionId);
    if (!session) {
      ws.sendJson({ type: "error", message: `Session "${sessionId}" not found` });
      ws.close(1008, "Session not found");
      return;
    }
    const safeSession = {
      ...session,
      title: scrubSecretText(session.title),
      notes: scrubSecretText(session.notes),
      initialPrompt: scrubSecretText(session.initialPrompt),
      lastSnapshot: scrubSecretText(session.lastSnapshot),
      lastErrorOutput: scrubSecretText(session.lastErrorOutput),
    };
    if (session.state === "resumable-cold" || session.state === "stopped") {
      ws.sendJson({
        type: "state",
        state: session.state,
        session: safeSession,
        previousSnapshot: safeSession.lastSnapshot,
        lastErrorOutput: safeSession.lastErrorOutput,
        message: "Session is not running. Call POST /api/sessions/:id/resume first.",
      });
      ws.close(1000, "Not running");
      return;
    }

    ws.sendJson({
      type: "ready",
      session: safeSession,
      previousSnapshot: safeSession.lastSnapshot,
      lastErrorOutput: safeSession.lastErrorOutput,
    });

    const cols = Math.max(10, Math.min(500, Math.trunc(initialCols) || 120));
    const rows = Math.max(4, Math.min(200, Math.trunc(initialRows) || 36));
    const bridge = spawn(
      pythonBin,
      [
        ptyBridgePath,
        "--socket",
        options.sessionStore.socketName,
        "--session",
        session.tmuxName,
        "--cols",
        String(cols),
        "--rows",
        String(rows),
      ],
      { stdio: ["pipe", "pipe", "pipe"], shell: false, env: sanitizeChildEnv(process.env) },
    );
    activeBridges.add(bridge);
    bridge.stdin?.on("error", () => void 0);
    bridge.on("error", () => void 0);

    const utf8Decoder = new StringDecoder("utf8");
    const coalescer = createPtyOutputCoalescer(
      (data) => {
        ws.sendJson({ type: "output", data });
      },
      { windowMs: options.coalesceWindowMs, maxBytes: options.coalesceMaxBytes },
    );
    let stdoutBuf = "";
    const exitSent = { value: false };
    const exitWatchTimer = startPaneExitWatcher({
      bridge,
      sessionId,
      utf8Decoder,
      coalescer,
      sessionStore: options.sessionStore,
      ws,
      exitSent,
    });

    bridge.stdout?.on("data", (chunk: Buffer) => {
      stdoutBuf += chunk.toString("utf8");
      let nlIdx = stdoutBuf.indexOf("\n");
      while (nlIdx !== -1) {
        const line = stdoutBuf.slice(0, nlIdx).trim();
        stdoutBuf = stdoutBuf.slice(nlIdx + 1);
        if (line) {
          dispatchBridgeLine({
            line,
            sessionId,
            utf8Decoder,
            coalescer,
            sessionStore: options.sessionStore,
            ws,
            exitSent,
          });
        }
        nlIdx = stdoutBuf.indexOf("\n");
      }
    });

    bridge.on("close", () => {
      clearInterval(exitWatchTimer);
      coalescer.flush();
      coalescer.dispose();
      activeBridges.delete(bridge);
      ws.close(1000, "Bridge closed");
    });

    ws.onMessage((rawText) => handleClientMessage(rawText, bridge, ws));
    ws.onClose(() => {
      clearInterval(exitWatchTimer);
      coalescer.dispose();
      options.sessionStore.captureSnapshot(sessionId);
      sendBridgeCmd(bridge, { type: "detach" });
      try {
        bridge.stdin?.end();
      } catch {
        void 0;
      }
      setTimeout(() => {
        if (!bridge.killed) bridge.kill("SIGTERM");
      }, 300).unref();
    });
  }

  function closeAll(): void {
    for (const bridge of activeBridges) {
      sendBridgeCmd(bridge, { type: "detach" });
      try {
        bridge.stdin?.end();
      } catch {
        void 0;
      }
      if (!bridge.killed) bridge.kill("SIGTERM");
    }
    activeBridges.clear();
  }

  return Object.freeze({ attach, closeAll, activeCount: () => activeBridges.size });
}

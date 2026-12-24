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

const SESSION_END_POLL_MS = 250;
const DEFAULT_EXIT_CODE_WAIT_MS = 2000;

/** Options configuring the Python stdlib PTY-to-WebSocket bridge. */
export interface TerminalWsBridgeOptions {
  readonly sessionStore: TmuxSessionStore;
  readonly ptyBridgePath?: string | undefined;
  readonly pythonBin?: string | undefined;
  readonly coalesceWindowMs?: number | undefined;
  readonly coalesceMaxBytes?: number | undefined;
  readonly exitCodeWaitMs?: number | undefined;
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

interface SessionEndReporter {
  readonly bridgeExited: () => void;
  readonly closeAfterReport: (close: () => void) => void;
  readonly stop: () => void;
}

function buildSessionEndFrame(
  latest: ReturnType<TmuxSessionStore["getSession"]>,
): Record<string, unknown> {
  if (latest?.state === "running") {
    return {
      type: "detached",
      reason: "attached-elsewhere",
      message: "Detached by another tab",
    };
  }
  return {
    type: "state",
    state: latest?.state ?? "detached",
    exitCode: latest?.exitCode ?? null,
    lastSnapshot: scrubSecretText(latest?.lastSnapshot ?? ""),
    lastErrorOutput: scrubSecretText(latest?.lastErrorOutput ?? ""),
  };
}

function startSessionEndReporter(params: {
  readonly bridge: ChildProcess;
  readonly sessionId: string;
  readonly sessionStore: TmuxSessionStore;
  readonly exitCodeWaitMs: number;
  readonly report: (frame: Record<string, unknown>) => void;
}): SessionEndReporter {
  const { bridge, sessionId, sessionStore, exitCodeWaitMs, report } = params;
  let bridgeGone = false;
  let finished = false;
  let exitCodeDeadline: number | null = null;
  let closeWhenReported: (() => void) | null = null;

  function isExitCodePending(latest: ReturnType<TmuxSessionStore["getSession"]>): boolean {
    if (latest?.state !== "exited" || latest.exitCode !== null) return false;
    exitCodeDeadline ??= Date.now() + exitCodeWaitMs;
    return Date.now() < exitCodeDeadline;
  }

  function stop(): void {
    finished = true;
    clearInterval(timer);
  }

  function reportWhenEnded(): void {
    if (finished) return;
    const latest = sessionStore.getSession(sessionId);
    const ended = bridgeGone || latest?.state === "exited";
    if (!ended || isExitCodePending(latest)) return;
    stop();
    report(buildSessionEndFrame(latest));
    sendBridgeCmd(bridge, { type: "detach" });
    closeWhenReported?.();
  }

  const timer = setInterval(() => {
    if (!bridge.killed) reportWhenEnded();
  }, SESSION_END_POLL_MS);
  timer.unref();

  return {
    bridgeExited: () => {
      if (finished) return;
      bridgeGone = true;
      sessionStore.captureSnapshot(sessionId);
      reportWhenEnded();
    },
    closeAfterReport: (close) => {
      if (finished || bridge.killed || exitCodeDeadline === null) {
        stop();
        close();
        return;
      }
      bridgeGone = true;
      closeWhenReported = close;
    },
    stop,
  };
}

function dispatchBridgeLine(params: {
  readonly line: string;
  readonly utf8Decoder: StringDecoder;
  readonly coalescer: ReturnType<typeof createPtyOutputCoalescer>;
  readonly endReporter: SessionEndReporter;
}): void {
  const msg = parseJsonRecord(params.line);
  if (!msg) return;
  if (msg.type === "output" && typeof msg.data === "string") {
    const text = params.utf8Decoder.write(Buffer.from(msg.data, "base64"));
    if (text) params.coalescer.push(text);
    return;
  }
  if (msg.type === "exit") params.endReporter.bridgeExited();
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
    const endReporter = startSessionEndReporter({
      bridge,
      sessionId,
      sessionStore: options.sessionStore,
      exitCodeWaitMs: options.exitCodeWaitMs ?? DEFAULT_EXIT_CODE_WAIT_MS,
      report: (frame) => {
        const tail = utf8Decoder.end();
        if (tail) coalescer.push(tail);
        coalescer.flush();
        ws.sendJson(frame);
      },
    });

    bridge.stdout?.on("data", (chunk: Buffer) => {
      stdoutBuf += chunk.toString("utf8");
      let nlIdx = stdoutBuf.indexOf("\n");
      while (nlIdx !== -1) {
        const line = stdoutBuf.slice(0, nlIdx).trim();
        stdoutBuf = stdoutBuf.slice(nlIdx + 1);
        if (line) dispatchBridgeLine({ line, utf8Decoder, coalescer, endReporter });
        nlIdx = stdoutBuf.indexOf("\n");
      }
    });

    bridge.on("close", () => {
      activeBridges.delete(bridge);
      endReporter.closeAfterReport(() => {
        coalescer.flush();
        coalescer.dispose();
        ws.close(1000, "Bridge closed");
      });
    });

    ws.onMessage((rawText) => handleClientMessage(rawText, bridge, ws));
    ws.onClose(() => {
      endReporter.stop();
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

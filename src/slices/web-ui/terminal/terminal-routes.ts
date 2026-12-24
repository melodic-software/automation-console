import type http from "node:http";
import os from "node:os";
import path from "node:path";
import type { Duplex } from "node:stream";

import {
  formatLoopbackUrl,
  isExpectedLoopbackHost,
  isSameOriginRequest,
} from "../loopback-security.ts";
import { resolveConsoleSwitches } from "../terminal-shared.ts";
import {
  createHarnessRegistry,
  type HarnessRegistry,
  type HarnessRegistryOptions,
} from "./harnesses.ts";
import {
  handleTerminalGet,
  handleTerminalMutation,
  sendTerminalError,
  type TerminalDockRuntime,
  type TerminalHttpContext,
} from "./terminal-http-handlers.ts";
import {
  createTerminalProfileProvider,
  type TerminalProfileProvider,
  type TerminalProfileProviderOptions,
} from "./terminal-profile.ts";
import { createTerminalWsBridge } from "./terminal-ws-bridge.ts";
import {
  createTmuxSessionStore,
  type TmuxSessionStore,
  type TmuxSessionStoreOptions,
} from "./tmux-session-store.ts";
import {
  createWorkspaceBrowser,
  type WorkspaceBrowser,
  type WorkspaceBrowserOptions,
} from "./workspace-browser.ts";
import { acceptWebSocketUpgrade } from "./ws-rfc6455.ts";

export type { TerminalDockRuntime, TerminalHttpContext };

/** Configuration options for mounting the in-browser terminal backend. */
export interface TerminalDockOptions {
  readonly enabled?: boolean | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly socketName?: string | undefined;
  readonly ledgerPath?: string | undefined;
  readonly defaultCwd?: string | undefined;
  readonly ptyBridgePath?: string | undefined;
  readonly harnessRegistry?: HarnessRegistry | undefined;
  readonly harnessOptions?: HarnessRegistryOptions | undefined;
  readonly profileProvider?: TerminalProfileProvider | undefined;
  readonly profileOptions?: TerminalProfileProviderOptions | undefined;
  readonly workspaceBrowser?: WorkspaceBrowser | undefined;
  readonly workspaceOptions?: WorkspaceBrowserOptions | undefined;
  readonly sessionStore?: TmuxSessionStore | undefined;
  readonly sessionStoreOptions?: Partial<TmuxSessionStoreOptions> | undefined;
}

function isTerminalDockEnabled(options?: TerminalDockOptions): boolean {
  if (typeof options?.enabled === "boolean") return options.enabled;
  return resolveConsoleSwitches(options?.env).terminalDockEnabled;
}

function isTerminalApiPath(pathname: string): boolean {
  return (
    pathname === "/api/harnesses" ||
    pathname === "/api/harnesses/drift" ||
    pathname === "/api/plugin-profiles" ||
    pathname === "/api/terminal-profile" ||
    pathname.startsWith("/api/terminal-font/") ||
    pathname === "/api/locations" ||
    pathname === "/api/fs/browse" ||
    pathname === "/api/playbooks" ||
    pathname === "/api/sessions" ||
    pathname.startsWith("/api/sessions/")
  );
}

/** Return the allowed HTTP methods string for a terminal API pathname, or null if unmatched. */
export function resolveTerminalAllowedMethods(pathname: string): string | null {
  if (pathname === "/api/sessions") return "GET, HEAD, POST";
  if (pathname === "/api/sessions/cleanup") return "POST";
  if (/^\/api\/sessions\/[^/]+$/u.test(pathname)) return "PATCH, DELETE";
  if (/^\/api\/sessions\/[^/]+\/(?:park|unpark|stop|resume|interrupt)$/u.test(pathname)) {
    return "POST";
  }
  return isTerminalApiPath(pathname) ? "GET, HEAD" : null;
}

/** Construct the terminal backend runtime from options and fail-closed switches. */
export function createTerminalDockRuntime(options: TerminalDockOptions = {}): TerminalDockRuntime {
  const enabled = isTerminalDockEnabled(options);
  const harnessRegistry = options.harnessRegistry ?? createHarnessRegistry(options.harnessOptions);
  const profileProvider =
    options.profileProvider ?? createTerminalProfileProvider(options.profileOptions);
  const workspaceBrowser =
    options.workspaceBrowser ?? createWorkspaceBrowser(options.workspaceOptions);
  const defaultLedger = path.join(os.homedir(), ".cache", "automation-console", "sessions.json");
  const sessionStore =
    options.sessionStore ??
    createTmuxSessionStore({
      socketName: options.socketName ?? "ac-console",
      ledgerPath: options.ledgerPath ?? defaultLedger,
      harnessRegistry,
      defaultCwd: options.defaultCwd ?? os.homedir(),
      env: options.env,
      ...options.sessionStoreOptions,
    });
  const wsBridge = createTerminalWsBridge({
    sessionStore,
    ptyBridgePath: options.ptyBridgePath,
  });

  return Object.freeze({
    enabled,
    harnessRegistry,
    profileProvider,
    workspaceBrowser,
    sessionStore,
    wsBridge,
    close: () => wsBridge.closeAll(),
  });
}

/** Route terminal HTTP requests when the pathname belongs to the terminal API. */
export function handleTerminalHttpRoute(ctx: TerminalHttpContext): boolean {
  if (!isTerminalApiPath(ctx.url.pathname)) return false;
  if (!ctx.runtime.enabled) {
    ctx.responder.sendError(403, "FORBIDDEN_POLICY", "Terminal workspace is disabled", {
      hint: 'Set AUTOMATION_CONSOLE_TERMINAL_DOCK_ENABLED="true" to enable the terminal workspace.',
    });
    return true;
  }
  if (ctx.method === "GET" || ctx.method === "HEAD") {
    if (!isSameOriginRequest(ctx.req.headers, ctx.listeningPort)) {
      ctx.responder.sendError(403, "FORBIDDEN_ORIGIN", "Forbidden (cross-origin request)");
      return true;
    }
    try {
      return handleTerminalGet(ctx);
    } catch (error) {
      sendTerminalError(ctx.responder, error);
      return true;
    }
  }
  void handleTerminalMutation(ctx).catch((error: unknown) => {
    if (!ctx.res.headersSent) sendTerminalError(ctx.responder, error);
  });
  return true;
}

/** Handle WebSocket HTTP Upgrade requests to `/ws/terminal/:id` with CSWSH defenses. */
export function handleTerminalWebSocketUpgrade(params: {
  readonly req: http.IncomingMessage;
  readonly socket: Duplex;
  readonly head: Buffer;
  readonly host: string;
  readonly listeningPort: number;
  readonly runtime: TerminalDockRuntime;
}): void {
  const { req, socket, head, host, listeningPort, runtime } = params;
  if (!isExpectedLoopbackHost(req.headers.host, listeningPort)) {
    socket.write("HTTP/1.1 421 Misdirected Request\r\nConnection: close\r\n\r\n");
    socket.destroy();
    return;
  }
  if (!isSameOriginRequest(req.headers, listeningPort) || !runtime.enabled) {
    socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
    socket.destroy();
    return;
  }
  let url: URL;
  try {
    url = new URL(req.url ?? "/", formatLoopbackUrl(host, listeningPort));
  } catch {
    socket.destroy();
    return;
  }
  const match = /^\/ws\/terminal\/([^/]+)$/u.exec(url.pathname);
  if (!match?.[1]) {
    socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
    socket.destroy();
    return;
  }
  const ws = acceptWebSocketUpgrade(req, socket, head);
  if (!ws) return;
  const cols = Number(url.searchParams.get("cols")) || 120;
  const rows = Number(url.searchParams.get("rows")) || 36;
  runtime.wsBridge.attach(ws, decodeURIComponent(match[1]), cols, rows);
}

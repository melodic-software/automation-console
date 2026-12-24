import { readFileSync } from "node:fs";
import type http from "node:http";

import type { AuditLogger } from "../audit-log.ts";
import type { createRequestResponder } from "../http-errors.ts";
import { readBoundedBody, validateCsrfAndOrigin } from "../loopback-security.ts";
import { errorMessage, isPlainObject } from "../terminal-shared.ts";
import type { HarnessRegistry } from "./harnesses.ts";
import type { TerminalProfileProvider } from "./terminal-profile.ts";
import type { TerminalWsBridge } from "./terminal-ws-bridge.ts";
import {
  CapacityGuardDeniedError,
  type PatchManagedSessionInput,
  type SpawnManagedSessionInput,
  type TmuxSessionStore,
} from "./tmux-session-store.ts";
import { type WorkspaceBrowser, WorkspaceBrowserError } from "./workspace-browser.ts";

/** Active terminal backend runtime holding stores, registries, and WS bridges. */
export interface TerminalDockRuntime {
  readonly enabled: boolean;
  readonly harnessRegistry: HarnessRegistry;
  readonly profileProvider: TerminalProfileProvider;
  readonly workspaceBrowser: WorkspaceBrowser;
  readonly sessionStore: TmuxSessionStore;
  readonly wsBridge: TerminalWsBridge;
  readonly close: () => void;
}

const MAX_TERMINAL_BODY_BYTES = 32 * 1024;
type Responder = ReturnType<typeof createRequestResponder>;

/** Context passed to terminal HTTP route handlers. */
export interface TerminalHttpContext {
  readonly req: http.IncomingMessage;
  readonly res: http.ServerResponse;
  readonly method: string;
  readonly url: URL;
  readonly listeningPort: number;
  readonly csrfToken: string;
  readonly cspHeader: string;
  readonly responder: Responder;
  readonly runtime: TerminalDockRuntime;
  readonly auditLog: AuditLogger;
}

/** Map terminal domain errors into structured HTTP error responses. */
export function sendTerminalError(responder: Responder, error: unknown): void {
  if (error instanceof WorkspaceBrowserError) {
    const code =
      error.status === 403
        ? "FORBIDDEN_POLICY"
        : error.status === 404
          ? "NOT_FOUND"
          : "BAD_REQUEST";
    responder.sendError(error.status, code, error.message);
    return;
  }
  if (error instanceof CapacityGuardDeniedError) {
    responder.sendError(429, "SERVICE_UNAVAILABLE", error.message, {
      hint: `Placement decision: ${error.decision}`,
    });
    return;
  }
  if (error instanceof RangeError || error instanceof URIError) {
    responder.sendError(400, "BAD_REQUEST", error.message);
    return;
  }
  responder.sendError(500, "INTERNAL_ERROR", errorMessage(error));
}

async function readJsonObjectBody(
  req: http.IncomingMessage,
  responder: Responder,
): Promise<Record<string, unknown> | null> {
  const bodyRes = await readBoundedBody(req, MAX_TERMINAL_BODY_BYTES);
  if (!bodyRes.ok) {
    responder.sendError(bodyRes.status, bodyRes.code, bodyRes.error);
    return null;
  }
  const trimmed = bodyRes.body.trim();
  if (!trimmed) return {};
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (!isPlainObject(parsed)) {
      responder.sendError(400, "BAD_REQUEST", "Request body must be a JSON object");
      return null;
    }
    return parsed;
  } catch {
    responder.sendError(400, "BAD_REQUEST", "Malformed JSON body");
    return null;
  }
}

function serveTerminalFont(ctx: TerminalHttpContext, variant: string): void {
  const resolved = ctx.runtime.profileProvider.resolveFontFile(variant);
  if (!resolved) {
    ctx.responder.sendError(404, "NOT_FOUND", `Terminal font variant "${variant}" unavailable`);
    return;
  }
  const bytes = readFileSync(resolved.filePath);
  ctx.res.writeHead(200, {
    "content-type": resolved.contentType,
    "content-length": String(bytes.byteLength),
    "content-security-policy": ctx.cspHeader,
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "cache-control": "public, max-age=3600",
  });
  ctx.res.end(ctx.method === "HEAD" ? undefined : bytes);
}

const GET_PAYLOADS = new Map<string, (ctx: TerminalHttpContext) => unknown>([
  [
    "/api/harnesses",
    ({ runtime }) => ({ schemaVersion: 1, harnesses: runtime.harnessRegistry.listDescriptors() }),
  ],
  ["/api/harnesses/drift", ({ runtime }) => runtime.harnessRegistry.checkDrift()],
  [
    "/api/plugin-profiles",
    ({ runtime, url }) =>
      runtime.harnessRegistry.listPluginProfiles(url.searchParams.get("projectDir") ?? undefined),
  ],
  ["/api/terminal-profile", ({ runtime }) => runtime.profileProvider.readTerminalProfile()],
  [
    "/api/locations",
    ({ runtime }) =>
      runtime.workspaceBrowser.getLocations(runtime.sessionStore.listSessions().map((s) => s.cwd)),
  ],
  [
    "/api/fs/browse",
    ({ runtime, url }) =>
      runtime.workspaceBrowser.browseDirectory(url.searchParams.get("path") ?? "", {
        showHidden: url.searchParams.get("showHidden") === "1",
      }),
  ],
  ["/api/playbooks", ({ runtime }) => runtime.workspaceBrowser.readPlaybooks()],
  [
    "/api/sessions",
    ({ runtime }) => ({
      schemaVersion: 1,
      tmuxSocket: runtime.sessionStore.socketName,
      ...runtime.sessionStore.listSessionsWithCounts(),
    }),
  ],
]);

export const SESSION_ACTION_PATH_RE =
  /^\/api\/sessions\/([^/]+)\/(park|unpark|stop|resume|interrupt)$/u;

export function isTerminalApiPath(pathname: string): boolean {
  return (
    GET_PAYLOADS.has(pathname) ||
    pathname.startsWith("/api/terminal-font/") ||
    pathname.startsWith("/api/sessions/")
  );
}

/** Handle GET/HEAD routes on the terminal API surface. */
export function handleTerminalGet(ctx: TerminalHttpContext): boolean {
  const { pathname } = ctx.url;
  const readPayload = GET_PAYLOADS.get(pathname);
  if (readPayload) {
    ctx.responder.sendJson(200, readPayload(ctx));
    return true;
  }
  const fontMatch = /^\/api\/terminal-font\/(regular|italic|fallback)$/u.exec(pathname);
  if (!fontMatch?.[1]) return false;
  serveTerminalFont(ctx, fontMatch[1]);
  return true;
}

function dispatchSessionAction(ctx: TerminalHttpContext, sessionId: string, action: string): void {
  const { runtime, responder, auditLog } = ctx;
  const store = runtime.sessionStore;
  const handlers: Readonly<Record<string, () => unknown>> = {
    park: () => store.parkSession(sessionId),
    unpark: () => store.unparkSession(sessionId),
    stop: () => store.stopSession(sessionId),
    resume: () => store.resumeSession(sessionId),
    interrupt: () => store.interruptSession(sessionId),
  };
  const handler = Object.hasOwn(handlers, action) ? handlers[action] : undefined;
  const result = handler?.();
  if (!result) {
    responder.sendError(404, "NOT_FOUND", "Session not found");
    return;
  }
  const auditAction = `terminal.${action}` as
    | "terminal.park"
    | "terminal.unpark"
    | "terminal.stop"
    | "terminal.resume"
    | "terminal.interrupt";
  auditLog.record({ action: auditAction, outcome: "allowed", sessionId });
  const payload =
    action === "resume" || action === "interrupt"
      ? { schemaVersion: 1, ...(result as Record<string, unknown>) }
      : { schemaVersion: 1, session: result };
  responder.sendJson(200, payload);
}

async function handleSessionCreate(ctx: TerminalHttpContext): Promise<void> {
  const body = await readJsonObjectBody(ctx.req, ctx.responder);
  if (!body) return;
  const session = ctx.runtime.sessionStore.spawnSession(body as SpawnManagedSessionInput);
  ctx.auditLog.record({
    action: "terminal.spawn",
    outcome: "allowed",
    sessionId: session.id,
    repository: session.repo || undefined,
    details: {
      harnessId: session.harnessId,
      environment: session.environment,
      profileId: session.profileId,
    },
  });
  ctx.responder.sendJson(201, { schemaVersion: 1, session });
}

async function handleSessionCleanup(ctx: TerminalHttpContext): Promise<void> {
  const body = await readJsonObjectBody(ctx.req, ctx.responder);
  if (!body) return;
  const result = ctx.runtime.sessionStore.cleanupSessions({
    mode: typeof body.mode === "string" ? body.mode : undefined,
    olderThanDays: typeof body.olderThanDays === "number" ? body.olderThanDays : undefined,
  });
  ctx.auditLog.record({
    action: "terminal.cleanup",
    outcome: "allowed",
    details: { mode: result.mode, affected: result.affected },
  });
  ctx.responder.sendJson(200, { schemaVersion: 1, ...result });
}

async function handleSessionById(ctx: TerminalHttpContext, sessionId: string): Promise<void> {
  if (ctx.method === "PATCH") {
    const body = await readJsonObjectBody(ctx.req, ctx.responder);
    if (!body) return;
    const session = ctx.runtime.sessionStore.updateSession(
      sessionId,
      body as PatchManagedSessionInput,
    );
    if (!session) {
      ctx.responder.sendError(404, "NOT_FOUND", "Session not found");
      return;
    }
    ctx.auditLog.record({ action: "terminal.update", outcome: "allowed", sessionId });
    ctx.responder.sendJson(200, { schemaVersion: 1, session });
    return;
  }
  if (ctx.method === "DELETE") {
    if (!ctx.runtime.sessionStore.deleteSession(sessionId)) {
      ctx.responder.sendError(404, "NOT_FOUND", "Session not found");
      return;
    }
    ctx.auditLog.record({ action: "terminal.delete", outcome: "allowed", sessionId });
    ctx.responder.sendJson(200, { schemaVersion: 1, deleted: true });
    return;
  }
  ctx.responder.sendError(404, "NOT_FOUND", "Not Found");
}

/** Handle CSRF-authenticated POST, PATCH, and DELETE terminal session mutations. */
export async function handleTerminalMutation(ctx: TerminalHttpContext): Promise<void> {
  const auth = validateCsrfAndOrigin(ctx.req.headers, ctx.listeningPort, ctx.csrfToken);
  if (!auth.ok) {
    ctx.req.resume();
    ctx.responder.sendError(auth.status, auth.code, auth.error);
    return;
  }
  const { pathname } = ctx.url;
  if (ctx.method === "POST" && pathname === "/api/sessions") {
    await handleSessionCreate(ctx);
    return;
  }
  if (ctx.method === "POST" && pathname === "/api/sessions/cleanup") {
    await handleSessionCleanup(ctx);
    return;
  }
  const idMatch = /^\/api\/sessions\/([^/]+)$/u.exec(pathname);
  if (idMatch?.[1]) {
    await handleSessionById(ctx, decodeURIComponent(idMatch[1]));
    return;
  }
  const actionMatch = SESSION_ACTION_PATH_RE.exec(pathname);
  if (ctx.method === "POST" && actionMatch?.[1] && actionMatch[2]) {
    dispatchSessionAction(ctx, decodeURIComponent(actionMatch[1]), actionMatch[2]);
    return;
  }
  ctx.responder.sendError(404, "NOT_FOUND", "Not Found");
}

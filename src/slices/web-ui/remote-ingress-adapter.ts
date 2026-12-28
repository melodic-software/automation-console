import http from "node:http";
import type { Duplex } from "node:stream";

import { type AuditLogger, createAuditLogger } from "./audit-log.ts";
import {
  CF_ACCESS_CLOCK_SKEW_SECONDS,
  type CfAccessIdentity,
  type CfAccessIdentityVerifier,
  createCfAccessIdentityVerifier,
} from "./cf-access-jwt.ts";
import { assertLoopbackHost, formatLoopbackUrl } from "./loopback-security.ts";

const INGRESS_HOST = "127.0.0.1";
const UPSTREAM_HOST = "127.0.0.1";
const JWT_HEADER = "cf-access-jwt-assertion";
const DENIED_AUDIT_WINDOW_MS = 60_000;
const MAX_TIMER_MS = 2_147_483_647;

const READ_PATHS: ReadonlySet<string> = new Set([
  "/",
  "/index.html",
  "/trends.html",
  "/report",
  "/api/fragment",
  "/api/events",
  "/api/session",
  "/api/state",
  "/api/status",
  "/api/health",
  "/healthz",
  "/api/bottlenecks",
  "/api/traces",
  "/api/worktrees",
  "/app.js",
  "/report.css",
  "/styles.css",
  "/favicon.svg",
  "/noise.svg",
  "/api/runs",
]);
const READ_PREFIXES = ["/app/", "/api/entity/", "/api/runs/"] as const;
type RemoteIngressAuditAction = "hil.async-resume" | "hil.release-hold" | "remote-ingress.read";
type HilMutationAction = Exclude<RemoteIngressAuditAction, "remote-ingress.read">;
const HIL_MUTATION_ACTIONS: ReadonlyMap<string, HilMutationAction> = new Map<
  string,
  HilMutationAction
>([
  ["/api/hil/async-resume", "hil.async-resume"],
  ["/api/hil/release-hold", "hil.release-hold"],
]);
const UNVERIFIED: CfAccessIdentity = Object.freeze({ valid: false });
const HOP_BY_HOP_HEADERS = [
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
] as const;

export interface RemoteIngressOptions {
  readonly port: number;
  readonly host?: string | undefined;
  readonly allowedOrigin?: string | undefined;
  readonly accessTeamDomain?: string | undefined;
  readonly accessAud?: string | undefined;
  readonly allowHilMutations?: boolean | undefined;
  readonly allowedEmails?: readonly string[] | undefined;
  readonly requireJwtForReads?: boolean | undefined;
  readonly auditLog?: AuditLogger | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
}

export interface RemoteIngressHandle {
  readonly url: string;
  readonly port: number;
  readonly close: () => Promise<void>;
}

interface IngressPolicy {
  readonly dashboardPort: number;
  readonly allowedOrigin: string | undefined;
  readonly verifyJwt: CfAccessIdentityVerifier | null;
  readonly allowHil: boolean;
  readonly requireJwtForReads: boolean;
  readonly auditLog: AuditLogger | null;
  readonly allowDeniedAudit: (action: RemoteIngressAuditAction) => {
    readonly record: boolean;
    readonly suppressed: number;
  };
}

function createDeniedAuditLimiter(windowMs: number) {
  const states = new Map<RemoteIngressAuditAction, { lastAt: number; suppressed: number }>();
  return (action: RemoteIngressAuditAction) => {
    const now = Date.now();
    const state = states.get(action);
    if (!state || now - state.lastAt >= windowMs) {
      const suppressed = state?.suppressed ?? 0;
      states.set(action, { lastAt: now, suppressed: 0 });
      return { record: true, suppressed };
    }
    state.suppressed += 1;
    return { record: false, suppressed: 0 };
  };
}

function normalizeOrigin(raw: string | undefined): string | undefined {
  const value = raw?.trim();
  if (!value) return undefined;
  const url = URL.canParse(value) ? new URL(value) : null;
  if (url?.protocol !== "https:" || url.origin !== value) {
    throw new RangeError("Remote ingress origin must be a bare https://host[:port] origin");
  }
  return value;
}

function buildVerifier(options: RemoteIngressOptions): CfAccessIdentityVerifier {
  const team = options.accessTeamDomain?.trim();
  const audience = options.accessAud?.trim();
  if (!team || !audience) {
    throw new RangeError("Remote ingress JWT checks require an Access team and an Access AUD");
  }
  return createCfAccessIdentityVerifier({
    team,
    audience,
    allowedEmails: options.allowedEmails,
    fetchImpl: options.fetchImpl,
  });
}

function buildPolicy(options: RemoteIngressOptions, dashboardPort: number): IngressPolicy {
  const allowedOrigin = normalizeOrigin(options.allowedOrigin);
  const allowHil = options.allowHilMutations === true;
  const requireJwtForReads = options.requireJwtForReads === true;
  if (allowHil && !allowedOrigin) {
    throw new RangeError("Remote HIL mutations require an allowed origin");
  }
  return {
    dashboardPort,
    allowedOrigin,
    allowHil,
    requireJwtForReads,
    verifyJwt: allowHil || requireJwtForReads ? buildVerifier(options) : null,
    auditLog: allowHil || requireJwtForReads ? (options.auditLog ?? createAuditLogger()) : null,
    allowDeniedAudit: createDeniedAuditLimiter(DENIED_AUDIT_WINDOW_MS),
  };
}

function canonicalPath(target: string): string | null {
  const path = target.split("?")[0] ?? "";
  if (!path.startsWith("/") || path.startsWith("//") || /\\|%2e|%5c/iu.test(path)) return null;
  const base = `http://${INGRESS_HOST}`;
  return URL.canParse(path, base) && new URL(path, base).pathname === path ? path : null;
}

function isReadRoute(method: string, path: string): boolean {
  if (method !== "GET" && method !== "HEAD") return false;
  return READ_PATHS.has(path) || READ_PREFIXES.some((prefix) => path.startsWith(prefix));
}

function isExpectedHost(req: http.IncomingMessage, policy: IngressPolicy): boolean {
  if (!policy.allowedOrigin) return true;
  const host = req.headers.host?.toLowerCase();
  const port = req.socket.localPort;
  return (
    host === new URL(policy.allowedOrigin).host ||
    host === `${INGRESS_HOST}:${port}` ||
    host === `localhost:${port}` ||
    host === `[::1]:${port}`
  );
}

async function verifyAssertion(
  req: http.IncomingMessage,
  policy: IngressPolicy,
): Promise<CfAccessIdentity> {
  const token = req.headers[JWT_HEADER];
  return policy.verifyJwt && typeof token === "string" ? policy.verifyJwt(token) : UNVERIFIED;
}

async function authorizeMutation(
  req: http.IncomingMessage,
  policy: IngressPolicy,
): Promise<CfAccessIdentity> {
  const { origin, "sec-fetch-site": site } = req.headers;
  if (!isExpectedHost(req, policy) || origin !== policy.allowedOrigin) return UNVERIFIED;
  if (site !== undefined && site !== "same-origin") return UNVERIFIED;
  return verifyAssertion(req, policy);
}

function recordDecision(
  policy: IngressPolicy,
  path: string,
  action: RemoteIngressAuditAction,
  identity: CfAccessIdentity,
): void {
  if (!policy.auditLog) return;
  let suppressed = 0;
  if (!identity.valid) {
    const gate = policy.allowDeniedAudit(action);
    if (!gate.record) return;
    suppressed = gate.suppressed;
  }
  const accessEmail = (identity.valid ? identity.email : undefined) ?? "unknown";
  try {
    policy.auditLog.record({
      action,
      outcome: identity.valid ? "allowed" : "denied",
      details: {
        remoteIngress: true,
        accessEmail,
        path,
        ...(suppressed > 0 ? { suppressed } : {}),
      },
    });
  } catch {
    return;
  }
}

function stripHopByHop(headers: http.IncomingHttpHeaders): http.IncomingHttpHeaders {
  const out = { ...headers };
  const named = String(headers.connection ?? "").split(",");
  for (const name of [...HOP_BY_HOP_HEADERS, ...named]) {
    delete out[name.trim().toLowerCase()];
  }
  return out;
}

function buildUpstreamHeaders(
  req: http.IncomingMessage,
  policy: IngressPolicy,
): http.OutgoingHttpHeaders {
  const authority = `${UPSTREAM_HOST}:${policy.dashboardPort}`;
  const headers = stripHopByHop(req.headers);
  headers.host = authority;
  delete headers[JWT_HEADER];
  if (policy.allowedOrigin && headers.origin === policy.allowedOrigin) {
    headers.origin = `http://${authority}`;
  }
  return headers;
}

function refuse(res: http.ServerResponse, status: number, message: string): void {
  res.writeHead(status, {
    "content-type": "text/plain; charset=utf-8",
    "cache-control": "no-store",
    connection: "close",
  });
  res.end(`${message}\n`);
}

function proxyRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  policy: IngressPolicy,
  expiresAtMs?: number,
): void {
  if (res.destroyed) return;
  const upstream = http.request({
    host: UPSTREAM_HOST,
    port: policy.dashboardPort,
    method: req.method,
    path: req.url,
    headers: buildUpstreamHeaders(req, policy),
    agent: false,
  });
  let expiryTimer: ReturnType<typeof setTimeout> | undefined;
  if (expiresAtMs !== undefined) {
    const ttlMs = Math.min(MAX_TIMER_MS, Math.max(0, expiresAtMs - Date.now()));
    expiryTimer = setTimeout(() => {
      upstream.destroy();
      res.destroy();
    }, ttlMs);
    expiryTimer.unref();
  }
  upstream.on("response", (incoming) => {
    res.writeHead(incoming.statusCode ?? 502, stripHopByHop(incoming.headers));
    res.flushHeaders();
    res.socket?.setNoDelay(true);
    incoming.on("error", () => res.destroy());
    incoming.pipe(res);
  });
  upstream.on("error", () => {
    if (res.headersSent) res.destroy();
    else refuse(res, 502, "Bad Gateway");
  });
  res.on("close", () => {
    if (expiryTimer !== undefined) clearTimeout(expiryTimer);
    upstream.destroy();
  });
  req.pipe(upstream);
}

async function handleRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  policy: IngressPolicy,
): Promise<void> {
  const method = req.method ?? "";
  const path = canonicalPath(req.url ?? "");
  if (path === null) return refuse(res, 403, "Forbidden");
  const action = method === "POST" ? HIL_MUTATION_ACTIONS.get(path) : undefined;
  if (action && policy.allowHil) {
    const identity = await authorizeMutation(req, policy);
    recordDecision(policy, path, action, identity);
    if (identity.valid) return proxyRequest(req, res, policy);
  } else if (isReadRoute(method, path) && isExpectedHost(req, policy)) {
    if (!policy.requireJwtForReads) return proxyRequest(req, res, policy);
    const identity = await verifyAssertion(req, policy);
    if (identity.valid) {
      return proxyRequest(req, res, policy, (identity.exp + CF_ACCESS_CLOCK_SKEW_SECONDS) * 1000);
    }
    recordDecision(policy, path, "remote-ingress.read", identity);
  }
  refuse(res, 403, "Forbidden");
}

function refuseUpgrade(_req: http.IncomingMessage, socket: Duplex): void {
  socket.on("error", () => socket.destroy());
  socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n", () =>
    socket.destroy(),
  );
}

/** Start the opt-in loopback proxy that cloudflared points at, in front of the dashboard. */
export async function startRemoteIngressAdapter(
  options: RemoteIngressOptions,
  dashboard: { readonly host: string; readonly port: number },
): Promise<RemoteIngressHandle> {
  const host = options.host ?? INGRESS_HOST;
  assertLoopbackHost(host);
  if (options.port === dashboard.port) {
    throw new RangeError("Remote ingress port must differ from the dashboard port");
  }
  if (dashboard.host !== UPSTREAM_HOST) {
    throw new RangeError(`Remote ingress requires the dashboard to bind ${UPSTREAM_HOST}`);
  }
  const policy = buildPolicy(options, dashboard.port);
  const server = http.createServer((req, res) => {
    void handleRequest(req, res, policy).catch(() => res.destroy());
  });
  server.on("upgrade", refuseUpgrade);
  server.on("connect", refuseUpgrade);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, host, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : options.port;
  return {
    url: formatLoopbackUrl(host, port),
    port,
    close: () =>
      new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      }),
  };
}

/** Start remote ingress (when configured) and fold its shutdown into the dashboard handle. */
export async function attachRemoteIngress<
  T extends {
    readonly host: string;
    readonly port: number;
    readonly close: () => Promise<void>;
    readonly auditLog?: AuditLogger | undefined;
  },
>(server: T, options: RemoteIngressOptions | undefined): Promise<T> {
  if (!options) return server;
  let ingress: RemoteIngressHandle;
  try {
    const auditLog = options.auditLog ?? server.auditLog;
    ingress = await startRemoteIngressAdapter({ ...options, auditLog }, server);
  } catch (error) {
    await server.close();
    throw error;
  }
  return {
    ...server,
    close: async () => {
      await ingress.close();
      await server.close();
    },
  };
}

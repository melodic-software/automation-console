import http from "node:http";
import type { Duplex } from "node:stream";

import { type CfAccessVerifier, createCfAccessVerifier } from "./cf-access-jwt.ts";
import { assertLoopbackHost, formatLoopbackUrl } from "./loopback-security.ts";

const INGRESS_HOST = "127.0.0.1";
const UPSTREAM_HOST = "127.0.0.1";
const JWT_HEADER = "cf-access-jwt-assertion";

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
const HIL_MUTATION_PATHS: ReadonlySet<string> = new Set([
  "/api/hil/async-resume",
  "/api/hil/release-hold",
]);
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
  readonly verifyJwt: CfAccessVerifier | null;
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

function buildPolicy(options: RemoteIngressOptions, dashboardPort: number): IngressPolicy {
  const allowedOrigin = normalizeOrigin(options.allowedOrigin);
  if (!options.allowHilMutations) return { dashboardPort, allowedOrigin, verifyJwt: null };
  const team = options.accessTeamDomain?.trim();
  const audience = options.accessAud?.trim();
  if (!allowedOrigin || !team || !audience) {
    throw new RangeError(
      "Remote HIL mutations require an allowed origin, an Access team, and an Access AUD",
    );
  }
  const verifyJwt = createCfAccessVerifier({
    team,
    audience,
    allowedEmails: options.allowedEmails,
    fetchImpl: options.fetchImpl,
  });
  return { dashboardPort, allowedOrigin, verifyJwt };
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

async function isAuthorizedMutation(
  req: http.IncomingMessage,
  policy: IngressPolicy,
): Promise<boolean> {
  const { origin, [JWT_HEADER]: token, "sec-fetch-site": site } = req.headers;
  if (!policy.verifyJwt || origin !== policy.allowedOrigin) return false;
  if (site !== undefined && site !== "same-origin") return false;
  return typeof token === "string" && policy.verifyJwt(token);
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
): void {
  const upstream = http.request({
    host: UPSTREAM_HOST,
    port: policy.dashboardPort,
    method: req.method,
    path: req.url,
    headers: buildUpstreamHeaders(req, policy),
    agent: false,
  });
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
  res.on("close", () => upstream.destroy());
  req.pipe(upstream);
}

async function handleRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  policy: IngressPolicy,
): Promise<void> {
  const method = req.method ?? "";
  const path = canonicalPath(req.url ?? "");
  if (path === null || !isExpectedHost(req, policy)) return refuse(res, 403, "Forbidden");
  if (isReadRoute(method, path)) return proxyRequest(req, res, policy);
  const isMutation = method === "POST" && HIL_MUTATION_PATHS.has(path);
  if (isMutation && (await isAuthorizedMutation(req, policy))) {
    return proxyRequest(req, res, policy);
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
  },
>(server: T, options: RemoteIngressOptions | undefined): Promise<T> {
  if (!options) return server;
  let ingress: RemoteIngressHandle;
  try {
    ingress = await startRemoteIngressAdapter(options, server);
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

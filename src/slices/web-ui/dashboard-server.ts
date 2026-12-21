/**
 * Loopback-only (`127.0.0.1` or `::1`) HTTP dashboard server for `automation-console`.
 * Enforces strict Content-Security-Policy, Host DNS-rebinding guards, same-origin + CSRF checks,
 * recursive secret scrubbing, real-time SSE `/api/events`, static assets, run artifacts, and HIL routes.
 */

import http from "node:http";

import type { AutomationDashboardOptions } from "../../shared/types.ts";
import { createClientAssetRouter } from "./client-assets.ts";
import {
  type DashboardServerRuntime,
  handleGetOrHeadRoute,
  handlePostRoute,
  maybeNotifySnapshotUpdate,
  type RouteRequestContext,
} from "./dashboard-routes.ts";
import type { HilRouteOptions } from "./hil-routes.ts";
import { getMonitorStylesheet, getStandaloneReportStylesheet } from "./html-renderer.ts";
import { createRequestResponder, resolveAllowedMethods } from "./http-errors.ts";
import {
  assertLoopbackHost,
  formatLoopbackUrl,
  generateBootCsrfToken,
  isExpectedLoopbackHost,
} from "./loopback-security.ts";
import { createSnapshotRenderCache, type DashboardSnapshot } from "./render-cache.ts";
import type { CollectionSettingsChange } from "./settings-route.ts";
import type { RemoteRunJobInfo } from "./snapshot-run-inspector.ts";
import { createSseEventHub, type SseEventHub } from "./sse-events.ts";

export { assertLoopbackHost, type DashboardSnapshot };

const LOOPBACK_HOST = "127.0.0.1";
const DEFAULT_SNAPSHOT_WATCH_INTERVAL_MS = 1000;
const CSP_HEADER =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

export interface StartDashboardServerOptions {
  readonly getSnapshot: () => DashboardSnapshot;
  readonly host?: string | undefined;
  readonly port?: number | undefined;
  readonly createServer?: typeof http.createServer | undefined;
  readonly renderOptions?: AutomationDashboardOptions | undefined;
  readonly updateCollection?: ((change: CollectionSettingsChange) => void) | undefined;
  readonly triggerRefresh?: (() => void) | undefined;
  readonly fetchRunJobs?:
    | ((repository: string, runId: string) => Promise<readonly RemoteRunJobInfo[] | null>)
    | undefined;
  readonly log?: ((line: string) => void) | undefined;
  readonly lifecycleEventsPath?: string | undefined;
  readonly runArtifactsDir?: string | undefined;
  readonly heartbeatIntervalMs?: number | undefined;
  readonly tailPollIntervalMs?: number | undefined;
  readonly maxSseSubscribers?: number | undefined;
  readonly maxEventRingBuffer?: number | undefined;
  readonly snapshotWatchIntervalMs?: number | undefined;
  readonly hil?: HilRouteOptions | undefined;
}

export interface DashboardServerHandle {
  readonly url: string;
  readonly host: string;
  readonly port: number;
  readonly csrfToken: string;
  readonly publishEvent: SseEventHub["publishEvent"];
  readonly close: () => Promise<void>;
}

function isAllowedPostRoute(pathname: string, hasUpdateCollection: boolean): boolean {
  return (
    (hasUpdateCollection && pathname === "/settings") ||
    pathname === "/api/hil/dispatch" ||
    pathname === "/api/hil/signal"
  );
}

function rejectDisallowedMethod(
  pathname: string,
  hasUpdate: boolean,
  responder: ReturnType<typeof createRequestResponder>,
): void {
  const allow = resolveAllowedMethods(pathname, hasUpdate);
  const hint =
    pathname === "/settings" && !hasUpdate
      ? "Live collection controls require a live daemon server."
      : undefined;
  responder.sendError(405, "METHOD_NOT_ALLOWED", `Method Not Allowed (supported: ${allow})`, {
    ...(hint ? { hint } : {}),
    headers: { allow },
  });
}

function isSupportedMethod(method: string, pathname: string, hasUpdate: boolean): boolean {
  return (
    method === "GET" ||
    method === "HEAD" ||
    (method === "POST" && isAllowedPostRoute(pathname, hasUpdate))
  );
}

function dispatchHttpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  server: http.Server,
  rt: DashboardServerRuntime,
  log?: (line: string) => void,
): void {
  const method = (req.method ?? "GET").toUpperCase();
  const pathname = (req.url ?? "/").split("?")[0] ?? "/";
  const responder = createRequestResponder({ req, res, pathname, cspHeader: CSP_HEADER, log });
  const hasUpdate = rt.updateCollection !== undefined;
  if (!isSupportedMethod(method, pathname, hasUpdate)) {
    rejectDisallowedMethod(pathname, hasUpdate, responder);
    return;
  }

  const addr = server.address();
  const listeningPort = typeof addr === "object" && addr ? addr.port : null;
  if (listeningPort === null || !isExpectedLoopbackHost(req.headers.host, listeningPort)) {
    responder.sendError(421, "INVALID_HOST", "Misdirected Request (invalid Host header)");
    return;
  }
  const ctx: RouteRequestContext = { req, res, listeningPort, rt, responder };
  if (method === "POST") {
    handlePostRoute(ctx, pathname);
    return;
  }

  let url: URL;
  try {
    url = new URL(req.url ?? "/", formatLoopbackUrl(rt.host, listeningPort));
  } catch {
    responder.sendError(400, "BAD_REQUEST", "Bad Request (malformed request target)");
    return;
  }
  handleGetOrHeadRoute(ctx, url);
}

/**
 * Start the loopback HTTP dashboard server with SSE streaming, static assets, artifact inspection, and HIL routes.
 */
export function startDashboardServer(
  options: StartDashboardServerOptions,
): Promise<DashboardServerHandle> {
  const host = options.host ?? LOOPBACK_HOST;
  assertLoopbackHost(host);
  const port = options.port ?? 0;
  const createServer = options.createServer ?? http.createServer;
  const rt: DashboardServerRuntime = {
    host,
    cspHeader: CSP_HEADER,
    csrfToken: generateBootCsrfToken(),
    getSnapshot: options.getSnapshot,
    renderOptions: options.renderOptions,
    updateCollection: options.updateCollection,
    triggerRefresh: options.triggerRefresh,
    fetchRunJobs: options.fetchRunJobs,
    lifecycleEventsPath: options.lifecycleEventsPath,
    runArtifactsDir: options.runArtifactsDir,
    hil: options.hil,
    sseHub: createSseEventHub({
      lifecycleEventsPath: options.lifecycleEventsPath,
      heartbeatIntervalMs: options.heartbeatIntervalMs,
      tailPollIntervalMs: options.tailPollIntervalMs,
      maxSubscribers: options.maxSseSubscribers,
      maxRingBuffer: options.maxEventRingBuffer,
      cspHeader: CSP_HEADER,
    }),
    assets: createClientAssetRouter({
      getStylesheet: getMonitorStylesheet,
      getReportStylesheet: getStandaloneReportStylesheet,
    }),
    ensureRenderCache: createSnapshotRenderCache(),
    lastSnapshotKey: "",
  };

  const server = createServer((req, res) => dispatchHttpRequest(req, res, server, rt, options.log));
  const watchMs = options.snapshotWatchIntervalMs ?? DEFAULT_SNAPSHOT_WATCH_INTERVAL_MS;
  const pollSnapshotUpdate = (): void => {
    try {
      maybeNotifySnapshotUpdate(rt, rt.getSnapshot());
    } catch {
      void 0;
    }
  };
  pollSnapshotUpdate();
  const snapshotWatchTimer = watchMs > 0 ? setInterval(pollSnapshotUpdate, watchMs) : null;
  snapshotWatchTimer?.unref?.();
  const stopRuntime = (): void => {
    if (snapshotWatchTimer) clearInterval(snapshotWatchTimer);
    rt.sseHub.close();
  };

  return new Promise((resolve, reject) => {
    const onListenError = (err: Error): void => {
      stopRuntime();
      reject(err);
    };
    server.once("error", onListenError);
    server.listen(port, host, () => {
      server.removeListener("error", onListenError);
      const addr = server.address();
      if (!addr || typeof addr === "string" || addr.address !== host) {
        stopRuntime();
        server.close();
        reject(new Error(`Server did not bind to ${host}`));
        return;
      }
      resolve({
        url: formatLoopbackUrl(addr.address, addr.port),
        host: addr.address,
        port: addr.port,
        csrfToken: rt.csrfToken,
        publishEvent: rt.sseHub.publishEvent,
        close: () =>
          new Promise<void>((done) => {
            stopRuntime();
            server.close(() => done());
            server.closeAllConnections();
          }),
      });
    });
  });
}

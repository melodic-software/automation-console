import http from "node:http";
import process from "node:process";

import type { AutomationDashboardOptions } from "../../shared/types.ts";
import type { IncomingDaemonEvent, RunArtifactsFetcher } from "../daemon/index.ts";
import { buildMonitorStylesheet, buildStandaloneReportStylesheet } from "../dashboard/index.ts";
import { type AuditLoggerOptions, createAuditLogger } from "./audit-log.ts";
import { createBuildProvenanceReader } from "./build-info.ts";
import { createClientAssetRouter } from "./client-assets.ts";
import {
  type DashboardServerRuntime,
  handleGetOrHeadRoute,
  handleMutationRoute,
  maybeNotifySnapshotUpdate,
  type RouteRequestContext,
} from "./dashboard-routes.ts";
import {
  type HilEntityClient,
  resolveHilEntityAllowedMethods,
} from "./hil-github-entity-routes.ts";
import type { HilRouteOptions } from "./hil-routes.ts";
import { resolveHilRunActionsAllowedMethods } from "./hil-run-actions-routes.ts";
import { createRequestResponder, resolveAllowedMethods } from "./http-errors.ts";
import {
  assertLoopbackHost,
  formatLoopbackUrl,
  generateBootCsrfToken,
  isExpectedLoopbackHost,
} from "./loopback-security.ts";
import { isOtlpIngestEnabled, type OtlpIngestOptions } from "./otlp-ingest-route.ts";
import { createSnapshotRenderCache, type DashboardSnapshot } from "./render-cache.ts";
import { resolveRunMediaAllowedMethods } from "./run-media-route.ts";
import type { CollectionSettingsChange } from "./settings-route.ts";
import type { FetchRunJobs } from "./snapshot-run-inspector.ts";
import { createSseEventHub, type SseEventHub } from "./sse-events.ts";
import {
  createTerminalDockRuntime,
  handleTerminalWebSocketUpgrade,
  resolveTerminalAllowedMethods,
  type TerminalDockOptions,
} from "./terminal/terminal-routes.ts";

export { assertLoopbackHost, type DashboardSnapshot };

const LOOPBACK_HOST = "127.0.0.1";
const DEFAULT_SNAPSHOT_WATCH_INTERVAL_MS = 1000;
const PREVIEW_FRAME_SRC = "https://*.workers.dev https://*.melodicsoftware.com http://127.0.0.1:*";
const BASE_CSP_HEADER = `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; media-src 'self'; connect-src 'self'; frame-src ${PREVIEW_FRAME_SRC}; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`;
const TERMINAL_CSP_HEADER = `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; media-src 'self'; font-src 'self'; connect-src 'self'; frame-src ${PREVIEW_FRAME_SRC}; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`;

/** Options configuring the loopback automation console HTTP and WebSocket server. */
export interface StartDashboardServerOptions {
  readonly getSnapshot: () => DashboardSnapshot;
  readonly host?: string | undefined;
  readonly port?: number | undefined;
  readonly createServer?: typeof http.createServer | undefined;
  readonly renderOptions?: AutomationDashboardOptions | undefined;
  readonly updateCollection?: ((change: CollectionSettingsChange) => void) | undefined;
  readonly triggerRefresh?: (() => void) | undefined;
  readonly triggerRepoRefresh?: ((repository: string) => void) | undefined;
  readonly onExternalEvent?: ((event: IncomingDaemonEvent) => void) | undefined;
  readonly fetchRunJobs?: FetchRunJobs | undefined;
  readonly fetchRunArtifacts?: RunArtifactsFetcher | undefined;
  readonly log?: ((line: string) => void) | undefined;
  readonly lifecycleEventsPath?: string | undefined;
  readonly runArtifactsDir?: string | undefined;
  readonly heartbeatIntervalMs?: number | undefined;
  readonly tailPollIntervalMs?: number | undefined;
  readonly maxSseSubscribers?: number | undefined;
  readonly maxEventRingBuffer?: number | undefined;
  readonly snapshotWatchIntervalMs?: number | undefined;
  readonly hil?: HilRouteOptions | undefined;
  readonly hilEntityClient?: HilEntityClient | undefined;
  readonly otlpIngest?: OtlpIngestOptions | undefined;
  readonly terminal?: TerminalDockOptions | undefined;
  readonly auditLog?: AuditLoggerOptions | undefined;
}

/** Running loopback dashboard server handle. */
export interface DashboardServerHandle {
  readonly url: string;
  readonly host: string;
  readonly port: number;
  readonly csrfToken: string;
  readonly publishEvent: SseEventHub["publishEvent"];
  readonly notifySnapshotUpdated: () => void;
  readonly close: () => Promise<void>;
}

function resolveEffectiveAllowedMethods(
  pathname: string,
  hasUpdate: boolean,
  otlpEnabled: boolean,
): string {
  const terminalAllow = resolveTerminalAllowedMethods(pathname);
  if (terminalAllow) return terminalAllow;
  const entityAllow = resolveHilEntityAllowedMethods(pathname);
  if (entityAllow) return entityAllow;
  const runActionAllow = resolveHilRunActionsAllowedMethods(pathname);
  if (runActionAllow) return runActionAllow;
  const mediaAllow = resolveRunMediaAllowedMethods(pathname);
  if (mediaAllow) return mediaAllow;
  if (pathname === "/api/events/trigger") return "POST";
  return resolveAllowedMethods(pathname, hasUpdate, otlpEnabled);
}

function isSupportedMethod(
  method: string,
  pathname: string,
  hasUpdate: boolean,
  otlpEnabled: boolean,
): boolean {
  const allowed = resolveEffectiveAllowedMethods(pathname, hasUpdate, otlpEnabled)
    .split(",")
    .map((m) => m.trim());
  return allowed.includes(method);
}

function rejectDisallowedMethod(
  pathname: string,
  hasUpdate: boolean,
  otlpEnabled: boolean,
  responder: ReturnType<typeof createRequestResponder>,
): void {
  const allow = resolveEffectiveAllowedMethods(pathname, hasUpdate, otlpEnabled);
  const hint =
    pathname === "/settings" && !hasUpdate
      ? "Live collection controls require a live daemon server."
      : undefined;
  responder.sendError(405, "METHOD_NOT_ALLOWED", `Method Not Allowed (supported: ${allow})`, {
    ...(hint ? { hint } : {}),
    headers: { allow },
  });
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
  const responder = createRequestResponder({ req, res, pathname, cspHeader: rt.cspHeader, log });
  const hasUpdate = rt.updateCollection !== undefined;
  const otlpEnabled = isOtlpIngestEnabled(rt.otlpIngest);
  if (!isSupportedMethod(method, pathname, hasUpdate, otlpEnabled)) {
    rejectDisallowedMethod(pathname, hasUpdate, otlpEnabled, responder);
    return;
  }

  const addr = server.address();
  const listeningPort = typeof addr === "object" && addr ? addr.port : null;
  if (listeningPort === null || !isExpectedLoopbackHost(req.headers.host, listeningPort)) {
    responder.sendError(421, "INVALID_HOST", "Misdirected Request (invalid Host header)");
    return;
  }

  let url: URL;
  try {
    url = new URL(req.url ?? "/", formatLoopbackUrl(rt.host, listeningPort));
  } catch {
    responder.sendError(400, "BAD_REQUEST", "Bad Request (malformed request target)");
    return;
  }

  const ctx: RouteRequestContext = { req, res, listeningPort, rt, responder };
  if (method === "GET" || method === "HEAD") {
    handleGetOrHeadRoute(ctx, url);
    return;
  }
  handleMutationRoute(ctx, method, url);
}

/** Start the loopback automation console HTTP and optional terminal WebSocket server. */
export function startDashboardServer(
  options: StartDashboardServerOptions,
): Promise<DashboardServerHandle> {
  const host = options.host ?? LOOPBACK_HOST;
  assertLoopbackHost(host);
  const port = options.port ?? 0;
  const createServer = options.createServer ?? http.createServer;
  const terminal = createTerminalDockRuntime({ env: process.env, ...options.terminal });
  const cspHeader = terminal.enabled ? TERMINAL_CSP_HEADER : BASE_CSP_HEADER;

  const rt: DashboardServerRuntime = {
    host,
    cspHeader,
    csrfToken: generateBootCsrfToken(),
    getBuildInfo: createBuildProvenanceReader(),
    getSnapshot: options.getSnapshot,
    renderOptions: options.renderOptions,
    updateCollection: options.updateCollection,
    triggerRefresh: options.triggerRefresh,
    triggerRepoRefresh: options.triggerRepoRefresh,
    onExternalEvent: options.onExternalEvent,
    fetchRunJobs: options.fetchRunJobs,
    fetchRunArtifacts: options.fetchRunArtifacts,
    lifecycleEventsPath: options.lifecycleEventsPath,
    runArtifactsDir: options.runArtifactsDir,
    hil: options.hil,
    hilEntityClient: options.hilEntityClient,
    otlpIngest: options.otlpIngest ?? { env: process.env },
    terminal,
    auditLog: createAuditLogger(options.auditLog),
    sseHub: createSseEventHub({
      lifecycleEventsPath: options.lifecycleEventsPath,
      heartbeatIntervalMs: options.heartbeatIntervalMs,
      tailPollIntervalMs: options.tailPollIntervalMs,
      maxSubscribers: options.maxSseSubscribers,
      maxRingBuffer: options.maxEventRingBuffer,
      cspHeader,
    }),
    assets: createClientAssetRouter({
      getStylesheet: buildMonitorStylesheet,
      getReportStylesheet: buildStandaloneReportStylesheet,
    }),
    ensureRenderCache: createSnapshotRenderCache(),
    lastSnapshotKey: "",
  };

  const server = createServer((req, res) => dispatchHttpRequest(req, res, server, rt, options.log));
  server.on("upgrade", (req, socket, head) => {
    const addr = server.address();
    const listeningPort = typeof addr === "object" && addr ? addr.port : 0;
    handleTerminalWebSocketUpgrade({
      req,
      socket,
      head,
      host: rt.host,
      listeningPort,
      csrfToken: rt.csrfToken,
      runtime: rt.terminal,
    });
  });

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
    rt.terminal.close();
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
        notifySnapshotUpdated: pollSnapshotUpdate,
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

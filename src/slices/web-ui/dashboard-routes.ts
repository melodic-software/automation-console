import type http from "node:http";
import os from "node:os";

import type { AutomationDashboardOptions } from "../../shared/types.ts";
import type { IncomingDaemonEvent, RunArtifactsFetcher } from "../daemon/index.ts";
import {
  type RenderMonitorExtras,
  renderMonitor,
  renderMonitorFragment,
} from "../dashboard/index.ts";
import type { AuditLogger } from "./audit-log.ts";
import type { BuildProvenance } from "./build-info.ts";
import { type createClientAssetRouter, serveClientAssetIfMatched } from "./client-assets.ts";
import {
  buildPrCommandIndex,
  getCachedViewModel,
  handleJsonReadRoute,
} from "./dashboard-json-routes.ts";
import { maybeDispatchEventTriggerPost } from "./event-trigger-route.ts";
import { type HilEntityClient, handleHilEntityRoute } from "./hil-github-entity-routes.ts";
import { dispatchHilPostRoute, type HilRouteOptions, handleSessionGet } from "./hil-routes.ts";
import { handleHilRunActionsRoute } from "./hil-run-actions-routes.ts";
import { resolveHilAccess } from "./hil-validators.ts";
import { renderAutomationDashboardHtml } from "./html-renderer.ts";
import { type createRequestResponder, JSON_TYPE } from "./http-errors.ts";
import { readConsoleTokenHeader, verifyCsrfToken } from "./loopback-security.ts";
import {
  handleOtlpIngestPost,
  type OtlpIngestOptions,
  resolveOtlpIngestSignal,
} from "./otlp-ingest-route.ts";
import {
  type createSnapshotRenderCache,
  type DashboardSnapshot,
  getScrubbedSnapshot,
} from "./render-cache.ts";
import { serveRunArtifactsHttp } from "./run-artifacts-route.ts";
import { handleRunMediaRoute } from "./run-media-route.ts";
import { type CollectionSettingsChange, handleSettingsPost } from "./settings-route.ts";
import type { FetchRunJobs } from "./snapshot-run-inspector.ts";
import type { SseEventHub } from "./sse-events.ts";
import { handleTerminalHttpRoute, type TerminalDockRuntime } from "./terminal/terminal-routes.ts";

const HTML_ROUTES = new Set(["/", "/index.html", "/trends.html"]);
const HTML_TYPE = "text/html; charset=utf-8";

type Responder = ReturnType<typeof createRequestResponder>;

/** Runtime dependencies shared across HTTP and WebSocket dashboard routes. */
export interface DashboardServerRuntime {
  readonly host: string;
  readonly cspHeader: string;
  readonly csrfToken: string;
  readonly getBuildInfo: () => BuildProvenance;
  readonly getSnapshot: () => DashboardSnapshot;
  readonly renderOptions?: AutomationDashboardOptions | undefined;
  readonly updateCollection?: ((change: CollectionSettingsChange) => void) | undefined;
  readonly triggerRefresh?: (() => void) | undefined;
  readonly triggerRepoRefresh?: ((repository: string) => void) | undefined;
  readonly onExternalEvent?: ((event: IncomingDaemonEvent) => void) | undefined;
  readonly fetchRunJobs?: FetchRunJobs | undefined;
  readonly fetchRunArtifacts?: RunArtifactsFetcher | undefined;
  readonly lifecycleEventsPath?: string | undefined;
  readonly runArtifactsDir?: string | undefined;
  readonly hil?: HilRouteOptions | undefined;
  readonly hilEntityClient?: HilEntityClient | undefined;
  readonly otlpIngest?: OtlpIngestOptions | undefined;
  readonly terminal: TerminalDockRuntime;
  readonly auditLog: AuditLogger;
  readonly sseHub: SseEventHub;
  readonly assets: ReturnType<typeof createClientAssetRouter>;
  readonly ensureRenderCache: ReturnType<typeof createSnapshotRenderCache>;
  lastSnapshotKey: string;
}

/** Per-request context passed into dashboard HTTP handlers. */
export interface RouteRequestContext {
  readonly req: http.IncomingMessage;
  readonly res: http.ServerResponse;
  readonly listeningPort: number;
  readonly rt: DashboardServerRuntime;
  readonly responder: Responder;
}

function buildEffectiveRenderOptions(
  snap: DashboardSnapshot,
  base: AutomationDashboardOptions | undefined,
): AutomationDashboardOptions {
  const liveIntervalMs = snap.collector?.collection?.pollIntervalMs;
  return {
    apiStateUrl: "/api/state",
    ...base,
    ...(base?.refreshIntervalSec && liveIntervalMs
      ? { refreshIntervalSec: Math.max(1, Math.round(liveIntervalMs / 1000)) }
      : {}),
  };
}

/** Broadcast an SSE snapshot update when the snapshot timestamp or cycle changes. */
export function maybeNotifySnapshotUpdate(
  rt: DashboardServerRuntime,
  snap: DashboardSnapshot,
): void {
  const cycleCount = snap.collector?.cycleCount ?? 0;
  const key = `${snap.status.observedAt}|${cycleCount}`;
  if (rt.lastSnapshotKey && rt.lastSnapshotKey !== key) {
    rt.sseHub.publishSnapshotUpdated(snap.status.observedAt, cycleCount);
  }
  rt.lastSnapshotKey = key;
}

function resolveRuntimeHil(rt: DashboardServerRuntime): HilRouteOptions | undefined {
  if (!rt.hil) return undefined;
  return {
    ...rt.hil,
    getDiscoveredRepositories: () => rt.getSnapshot().status.repositories.map((r) => r.repository),
  };
}

function buildHilCtx(ctx: RouteRequestContext) {
  const { listeningPort, rt, responder } = ctx;
  return {
    port: listeningPort,
    csrfToken: rt.csrfToken,
    sseHub: rt.sseHub,
    hil: resolveRuntimeHil(rt),
    getRepoConventions: () => rt.getSnapshot().repoConventions ?? [],
    onRepoMutated: rt.triggerRepoRefresh,
    sendJson: (code: number, payload: Record<string, unknown>) => {
      responder.logIfError(code, payload);
      responder.sendJson(code, payload);
    },
  };
}

function sendSessionJson(
  { rt, responder }: RouteRequestContext,
  code: number,
  payload: Record<string, unknown>,
): void {
  responder.logIfError(code, payload);
  const body =
    code === 200
      ? { ...payload, commandIndex: { prs: buildPrCommandIndex(rt.getSnapshot()) } }
      : payload;
  responder.sendResponse(code, JSON_TYPE, JSON.stringify(body));
}

function dispatchTerminalOrEntity(ctx: RouteRequestContext, method: string, url: URL): boolean {
  const { req, res, listeningPort, rt, responder } = ctx;
  if (
    handleTerminalHttpRoute({
      req,
      res,
      method,
      url,
      listeningPort,
      csrfToken: rt.csrfToken,
      cspHeader: rt.cspHeader,
      responder,
      runtime: rt.terminal,
      auditLog: rt.auditLog,
    })
  ) {
    return true;
  }
  return handleHilEntityRoute({
    req,
    res,
    method,
    url,
    listeningPort,
    csrfToken: rt.csrfToken,
    responder,
    hil: resolveRuntimeHil(rt),
    entityClient: rt.hilEntityClient,
    getDiscoveredRepositories: () => rt.getSnapshot().status.repositories.map((r) => r.repository),
    getRepoConventions: () => rt.getSnapshot().repoConventions ?? [],
    onRepoMutated: rt.triggerRepoRefresh,
    sseHub: rt.sseHub,
    auditLog: rt.auditLog,
  });
}

/** Dispatch mutating HTTP routes (`POST`, `PATCH`, `DELETE`). */
export function handleMutationRoute(ctx: RouteRequestContext, method: string, url: URL): void {
  const { req, res, listeningPort, rt, responder } = ctx;
  const { pathname } = url;
  if (dispatchTerminalOrEntity(ctx, method, url)) return;
  const hilOpts = resolveRuntimeHil(rt);
  if (
    handleHilRunActionsRoute({
      req,
      res,
      method,
      url,
      listeningPort,
      csrfToken: rt.csrfToken,
      responder,
      hil: hilOpts,
      onRepoMutated: rt.triggerRepoRefresh,
      sseHub: rt.sseHub,
      auditLog: rt.auditLog,
    })
  )
    return;
  if (method === "POST" && pathname === "/settings" && rt.updateCollection) {
    handleSettingsPost(req, {
      port: listeningPort,
      csrfToken: rt.csrfToken,
      apply: rt.updateCollection,
      onRefresh: rt.triggerRefresh,
      sendError: (status, code, msg, hint) =>
        responder.sendError(status, code, msg, hint ? { hint } : undefined),
      redirect: (location) => {
        res.writeHead(303, { location, "cache-control": "no-store" });
        res.end();
      },
      sendJson: (status, payload) =>
        responder.sendJson(status, {
          ...payload,
          collection: rt.getSnapshot().collector?.collection ?? null,
        }),
    });
    return;
  }
  const hilCtx = buildHilCtx(ctx);
  const runAsync = (promise: Promise<void>) => {
    void promise.catch((err: unknown) => {
      if (!res.headersSent)
        responder.sendError(
          500,
          "INTERNAL_ERROR",
          err instanceof Error ? err.message : String(err),
        );
    });
  };
  if (method !== "POST") return;
  if (maybeDispatchEventTriggerPost(pathname, ctx, runAsync)) return;
  const hilPromise = dispatchHilPostRoute(pathname, req, hilCtx);
  if (hilPromise !== null) runAsync(hilPromise);
  else if (resolveOtlpIngestSignal(pathname) !== null) {
    runAsync(
      handleOtlpIngestPost({
        req,
        pathname,
        port: listeningPort,
        options: rt.otlpIngest,
        responder,
      }),
    );
  }
}

function renderHtmlOrFragment(
  ctx: RouteRequestContext,
  url: URL,
  snap: DashboardSnapshot,
  renderOpts: AutomationDashboardOptions,
): boolean {
  const isReport = url.pathname === "/report";
  const isFragment = url.pathname === "/api/fragment";
  if (!isReport && !isFragment && !HTML_ROUTES.has(url.pathname)) return false;

  const { res, rt, responder } = ctx;
  const cache = rt.ensureRenderCache(snap);
  if (isReport) {
    const paused = url.searchParams.get("pause") === "1";
    const opts = paused
      ? { ...renderOpts, served: true, refreshIntervalSec: null }
      : { ...renderOpts, served: true };
    responder.sendResponse(
      200,
      HTML_TYPE,
      renderAutomationDashboardHtml(getScrubbedSnapshot(cache, snap), opts),
      { "cache-control": "no-cache" },
    );
    return true;
  }

  const access = resolveHilAccess(resolveRuntimeHil(rt));
  const buildInfo = rt.getBuildInfo();
  const extras: RenderMonitorExtras & {
    readonly terminalDockEnabled: boolean;
    readonly hostId: string;
  } = {
    liveConsole: true,
    hilEnabled: access.dispatch || access.signal,
    csrfToken: rt.csrfToken,
    build: buildInfo,
    terminalDockEnabled: rt.terminal.enabled,
    hostId: os.hostname(),
  };
  if (isFragment) {
    const t0 = performance.now();
    const vm = getCachedViewModel(cache, snap, renderOpts);
    const frag = renderMonitorFragment(vm, url.searchParams, extras);
    const railSummary = `${vm.snapshot.status.repositories.length} repos · ${vm.snapshot.status.summary.totalPrs} open PRs`;
    res.setHeader("Server-Timing", `fragment;dur=${(performance.now() - t0).toFixed(2)}`);
    responder.sendResponse(
      200,
      JSON_TYPE,
      JSON.stringify({ schemaVersion: 1, ...frag, railSummary }),
    );
    return true;
  }

  const isTrends = url.pathname === "/trends.html";
  const params = new URLSearchParams(url.searchParams);
  if (isTrends && !params.has("view")) params.set("view", "delivery");

  const renderStart = performance.now();
  const canCacheRoot = !isTrends && !url.search && !buildInfo.stale;
  const html =
    canCacheRoot && cache.html !== undefined
      ? cache.html
      : renderMonitor(getCachedViewModel(cache, snap, renderOpts), params, extras);
  if (canCacheRoot) cache.html = html;
  res.setHeader("Server-Timing", `render;dur=${(performance.now() - renderStart).toFixed(2)}`);
  responder.sendResponse(200, HTML_TYPE, html, { "cache-control": "no-cache" });
  return true;
}

/** Dispatch read-only HTTP routes (`GET`, `HEAD`). */
export function handleGetOrHeadRoute(ctx: RouteRequestContext, url: URL): void {
  const { req, rt, responder } = ctx;
  if (
    serveClientAssetIfMatched(
      url.pathname,
      req.headers["if-none-match"],
      rt.assets,
      responder.sendResponse,
    )
  ) {
    return;
  }
  if (url.pathname === "/api/events") {
    rt.sseHub.handleRequest(req, ctx.res);
    return;
  }
  if (url.pathname === "/api/session") {
    handleSessionGet(req, {
      ...buildHilCtx(ctx),
      sendJson: (code, payload) => sendSessionJson(ctx, code, payload),
    });
    return;
  }
  if (dispatchTerminalOrEntity(ctx, (req.method ?? "GET").toUpperCase(), url)) return;

  const secFetchSite = String(req.headers["sec-fetch-site"] ?? "").toLowerCase();
  const headerToken = readConsoleTokenHeader(req.headers);
  const allowRemoteFetch =
    secFetchSite === "same-origin" ||
    (headerToken.present &&
      headerToken.validShape &&
      verifyCsrfToken(rt.csrfToken, headerToken.value));
  const runOpts = {
    runArtifactsDir: rt.runArtifactsDir,
    lifecycleEventsPath: rt.lifecycleEventsPath,
    getBufferedEvents: rt.sseHub.getBufferedEvents,
    getSnapshot: rt.getSnapshot,
    fetchRunJobs: rt.fetchRunJobs,
    allowRemoteFetch,
  };
  if (
    handleRunMediaRoute({
      req,
      res: ctx.res,
      method: (req.method ?? "GET").toUpperCase(),
      url,
      cspHeader: rt.cspHeader,
      allowRemoteFetch,
      responder,
      getSnapshot: rt.getSnapshot,
      hil: resolveRuntimeHil(rt),
      fetchRunArtifacts: rt.fetchRunArtifacts,
    })
  )
    return;
  if (serveRunArtifactsHttp(url, runOpts, ctx.res, responder)) return;

  const snap = rt.getSnapshot();
  maybeNotifySnapshotUpdate(rt, snap);
  const renderOpts = buildEffectiveRenderOptions(snap, rt.renderOptions);
  if (renderHtmlOrFragment(ctx, url, snap, renderOpts)) return;
  const jsonCtx = {
    host: rt.host,
    listeningPort: ctx.listeningPort,
    getBuildInfo: rt.getBuildInfo,
    ensureRenderCache: rt.ensureRenderCache,
    responder,
  };
  if (handleJsonReadRoute(jsonCtx, url.pathname, snap, renderOpts)) return;
  responder.sendError(404, "NOT_FOUND", "Not Found");
}

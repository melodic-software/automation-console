/**
 * Request route dispatch helpers for `dashboard-server.ts`.
 * Handles static assets, SSE, run artifacts, HTML/fragment/report rendering, JSON APIs, and POST routes.
 */

import type http from "node:http";

import type { AutomationDashboardOptions } from "../../shared/types.ts";
import { HUB_LABELS, renderMonitor, renderMonitorFragment } from "../dashboard/index.ts";
import type { BuildProvenance } from "./build-info.ts";
import type { createClientAssetRouter } from "./client-assets.ts";
import {
  buildPrCommandIndex,
  getCachedViewModel,
  handleJsonReadRoute,
} from "./dashboard-json-routes.ts";
import {
  type HilRouteOptions,
  handleHilDispatchPost,
  handleHilSignalPost,
  handleSessionGet,
} from "./hil-routes.ts";
import { resolveHilAccess } from "./hil-validators.ts";
import { renderAutomationDashboardHtml } from "./html-renderer.ts";
import { type createRequestResponder, JSON_TYPE } from "./http-errors.ts";
import { readConsoleTokenHeader, verifyCsrfToken } from "./loopback-security.ts";
import {
  type createSnapshotRenderCache,
  type DashboardSnapshot,
  getScrubbedSnapshot,
} from "./render-cache.ts";
import { serveRunArtifactsHttp } from "./run-artifacts-route.ts";
import { type CollectionSettingsChange, handleSettingsPost } from "./settings-route.ts";
import type { FetchRunJobs } from "./snapshot-run-inspector.ts";
import type { SseEventHub } from "./sse-events.ts";

const HTML_ROUTES = new Set(["/", "/index.html", "/trends.html"]);
const HTML_TYPE = "text/html; charset=utf-8";

type Responder = ReturnType<typeof createRequestResponder>;

export interface DashboardServerRuntime {
  readonly host: string;
  readonly cspHeader: string;
  readonly csrfToken: string;
  readonly getBuildInfo: () => BuildProvenance;
  readonly getSnapshot: () => DashboardSnapshot;
  readonly renderOptions?: AutomationDashboardOptions | undefined;
  readonly updateCollection?: ((change: CollectionSettingsChange) => void) | undefined;
  readonly triggerRefresh?: (() => void) | undefined;
  readonly fetchRunJobs?: FetchRunJobs | undefined;
  readonly lifecycleEventsPath?: string | undefined;
  readonly runArtifactsDir?: string | undefined;
  readonly hil?: HilRouteOptions | undefined;
  readonly sseHub: SseEventHub;
  readonly assets: ReturnType<typeof createClientAssetRouter>;
  readonly ensureRenderCache: ReturnType<typeof createSnapshotRenderCache>;
  lastSnapshotKey: string;
}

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

function buildHilCtx(ctx: RouteRequestContext) {
  const { listeningPort, rt, responder } = ctx;
  return {
    port: listeningPort,
    csrfToken: rt.csrfToken,
    sseHub: rt.sseHub,
    hil: rt.hil,
    getRepoConventions: () => rt.getSnapshot().repoConventions ?? [],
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

export function handlePostRoute(ctx: RouteRequestContext, pathname: string): void {
  const { req, res, listeningPort, rt, responder } = ctx;
  if (pathname === "/settings" && rt.updateCollection) {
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
      const msg = err instanceof Error ? err.message : String(err);
      if (!res.headersSent) responder.sendError(500, "INTERNAL_ERROR", msg);
    });
  };
  if (pathname === "/api/hil/dispatch") runAsync(handleHilDispatchPost(req, hilCtx));
  else if (pathname === "/api/hil/signal") runAsync(handleHilSignalPost(req, hilCtx));
}

function handleEventsRoute(ctx: RouteRequestContext, headOnly: boolean): void {
  if (headOnly) {
    ctx.res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache",
      connection: "keep-alive",
      "x-content-type-options": "nosniff",
      "x-accel-buffering": "no",
      "content-security-policy": ctx.rt.cspHeader,
    });
    ctx.res.end();
    return;
  }
  ctx.rt.sseHub.handleRequest(ctx.req, ctx.res);
}

function buildReportRenderOptions(
  renderOpts: AutomationDashboardOptions,
  paused: boolean,
): AutomationDashboardOptions {
  return paused
    ? { ...renderOpts, served: true, refreshIntervalSec: null }
    : { ...renderOpts, served: true };
}

function resolveHubLabel(hub: string, title: string): string {
  return Object.hasOwn(HUB_LABELS, hub)
    ? HUB_LABELS[hub as keyof typeof HUB_LABELS]
    : title.split("·")[0]?.trim() || "Overview";
}

function renderHtmlOrFragment(
  ctx: RouteRequestContext,
  url: URL,
  snap: DashboardSnapshot,
  renderOpts: AutomationDashboardOptions,
): boolean {
  const { res, rt, responder } = ctx;
  const cache = rt.ensureRenderCache(snap);
  if (url.pathname === "/report") {
    const opts = buildReportRenderOptions(renderOpts, url.searchParams.get("pause") === "1");
    responder.sendResponse(
      200,
      HTML_TYPE,
      renderAutomationDashboardHtml(getScrubbedSnapshot(cache, snap), opts),
    );
    return true;
  }
  const isFragment = url.pathname === "/api/fragment";
  if (!isFragment && !HTML_ROUTES.has(url.pathname)) return false;

  const access = resolveHilAccess(rt.hil);
  const buildInfo = rt.getBuildInfo();
  const extras = {
    liveConsole: true,
    hilEnabled: access.dispatch || access.signal,
    csrfToken: rt.csrfToken,
    build: buildInfo,
  };
  if (isFragment) {
    const vm = getCachedViewModel(cache, snap, renderOpts);
    const frag = renderMonitorFragment(vm, url.searchParams, extras);
    const hubLabel = resolveHubLabel(frag.hub, frag.title);
    responder.sendResponse(200, JSON_TYPE, JSON.stringify({ schemaVersion: 1, ...frag, hubLabel }));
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
  responder.sendResponse(200, HTML_TYPE, html);
  return true;
}

export function handleGetOrHeadRoute(ctx: RouteRequestContext, url: URL): void {
  const { req, rt, responder } = ctx;
  const asset = rt.assets.resolveAsset(url.pathname);
  if (asset) {
    responder.sendResponse(asset.status, asset.contentType, asset.body);
    return;
  }
  if (url.pathname === "/api/events") {
    handleEventsRoute(ctx, (req.method ?? "GET").toUpperCase() === "HEAD");
    return;
  }
  if (url.pathname === "/api/session") {
    handleSessionGet(req, {
      ...buildHilCtx(ctx),
      sendJson: (code, payload) => sendSessionJson(ctx, code, payload),
    });
    return;
  }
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

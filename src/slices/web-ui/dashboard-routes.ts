/**
 * Request route dispatch helpers for `dashboard-server.ts`.
 * Handles static assets, SSE, run artifacts, HTML/fragment/report rendering, JSON APIs, and POST routes.
 */

import type http from "node:http";

import type { AutomationDashboardOptions } from "../../shared/types.ts";
import { HUB_LABELS } from "../dashboard/index.ts";
import type { createClientAssetRouter } from "./client-assets.ts";
import {
  type HilRouteOptions,
  handleHilDispatchPost,
  handleHilSignalPost,
  handleSessionGet,
} from "./hil-routes.ts";
import {
  buildDashboardViewModel,
  renderDashboardFragment,
  renderDashboardHtml,
  renderStaticReportHtml,
} from "./html-renderer.ts";
import type { createRequestResponder } from "./http-errors.ts";
import {
  type createSnapshotRenderCache,
  type DashboardSnapshot,
  getScrubbedSnapshot,
} from "./render-cache.ts";
import { handleRunArtifactsRoute } from "./run-artifacts-route.ts";
import { scrubSecrets } from "./secret-scrub.ts";
import { type CollectionSettingsChange, handleSettingsPost } from "./settings-route.ts";
import type { SseEventHub } from "./sse-events.ts";

const HTML_ROUTES = new Set(["/", "/index.html", "/trends.html"]);
const JSON_TYPE = "application/json; charset=utf-8";
const HTML_TYPE = "text/html; charset=utf-8";

type Responder = ReturnType<typeof createRequestResponder>;

export interface DashboardServerRuntime {
  readonly host: string;
  readonly cspHeader: string;
  readonly csrfToken: string;
  readonly getSnapshot: () => DashboardSnapshot;
  readonly renderOptions?: AutomationDashboardOptions | undefined;
  readonly updateCollection?: ((change: CollectionSettingsChange) => void) | undefined;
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

function buildHilCtx(ctx: RouteRequestContext, rawSession = false) {
  const { listeningPort, rt, responder } = ctx;
  return {
    port: listeningPort,
    csrfToken: rt.csrfToken,
    sseHub: rt.sseHub,
    hil: rt.hil,
    getRepoConventions: () => rt.getSnapshot().repoConventions ?? [],
    sendJson: (code: number, payload: Record<string, unknown>) => {
      responder.logIfError(code, payload);
      if (rawSession) responder.sendResponse(code, JSON_TYPE, JSON.stringify(payload));
      else responder.sendJson(code, payload);
    },
  };
}

export function handlePostRoute(ctx: RouteRequestContext, pathname: string): void {
  const { req, res, listeningPort, rt, responder } = ctx;
  if (pathname === "/settings" && rt.updateCollection) {
    handleSettingsPost(req, {
      port: listeningPort,
      csrfToken: rt.csrfToken,
      apply: rt.updateCollection,
      sendError: (status, code, msg, hint) =>
        responder.sendError(status, code, msg, hint ? { hint } : undefined),
      redirect: (location) => {
        res.writeHead(303, { location, "cache-control": "no-store" });
        res.end();
      },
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
  const { refreshIntervalSec, ...restRenderOpts } = renderOpts;
  if (paused) {
    return { ...restRenderOpts, refreshIntervalSec: null, served: true };
  }
  return typeof refreshIntervalSec === "number"
    ? { ...restRenderOpts, refreshIntervalSec, served: true }
    : { ...restRenderOpts, served: true };
}

function resolveHubLabel(hub: string, title: string): string {
  if (Object.hasOwn(HUB_LABELS, hub)) {
    return HUB_LABELS[hub as keyof typeof HUB_LABELS];
  }
  return title.split("·")[0]?.trim() || "Overview";
}

function renderHtmlOrFragment(
  ctx: RouteRequestContext,
  url: URL,
  snap: DashboardSnapshot,
  renderOpts: AutomationDashboardOptions,
): boolean {
  const { res, rt, responder } = ctx;
  const extras = { liveConsole: true, csrfToken: rt.csrfToken };
  const cache = rt.ensureRenderCache(snap);
  if (url.pathname === "/report") {
    const reportOpts = buildReportRenderOptions(renderOpts, url.searchParams.get("pause") === "1");
    responder.sendResponse(
      200,
      HTML_TYPE,
      renderStaticReportHtml(getScrubbedSnapshot(cache, snap), reportOpts),
    );
    return true;
  }
  if (url.pathname === "/api/fragment") {
    const fragment = renderDashboardFragment(
      getScrubbedSnapshot(cache, snap),
      renderOpts,
      url.searchParams,
      extras,
    );
    const hubLabel = resolveHubLabel(fragment.hub, fragment.title);
    responder.sendResponse(
      200,
      JSON_TYPE,
      JSON.stringify({ schemaVersion: 1, ...fragment, hubLabel }),
    );
    return true;
  }
  if (!HTML_ROUTES.has(url.pathname)) return false;

  const isTrends = url.pathname === "/trends.html";
  const params = new URLSearchParams(url.searchParams);
  if (isTrends && !params.has("view")) params.set("view", "delivery");

  const renderStart = performance.now();
  const canCacheRoot = !isTrends && !url.search;
  const html =
    canCacheRoot && cache.html !== undefined
      ? cache.html
      : renderDashboardHtml(getScrubbedSnapshot(cache, snap), renderOpts, params, extras);
  if (canCacheRoot) cache.html = html;
  res.setHeader("Server-Timing", `render;dur=${(performance.now() - renderStart).toFixed(2)}`);
  responder.sendResponse(200, HTML_TYPE, html);
  return true;
}

function getCachedViewModel(
  cache: ReturnType<ReturnType<typeof createSnapshotRenderCache>>,
  snap: DashboardSnapshot,
  renderOpts: AutomationDashboardOptions,
) {
  if (cache.viewModel === undefined) {
    cache.viewModel = buildDashboardViewModel(getScrubbedSnapshot(cache, snap), {
      title: "Repository automation",
      ...renderOpts,
    });
  }
  return cache.viewModel;
}

function handleBottlenecksRoute(
  ctx: RouteRequestContext,
  snap: DashboardSnapshot,
  renderOpts: AutomationDashboardOptions,
): void {
  const cache = ctx.rt.ensureRenderCache(snap);
  if (cache.bottlenecksJson === undefined) {
    const vm = getCachedViewModel(cache, snap, renderOpts);
    const bn = vm.snapshot.bottlenecks;
    const payload = {
      ...bn,
      mainRedDurationMs: bn.mainRedDurationMs ?? vm.snapshot.mainRedDurationMs ?? null,
      mainRedByRepo:
        bn.mainRedByRepo && bn.mainRedByRepo.length > 0
          ? bn.mainRedByRepo
          : vm.snapshot.mainRedByRepo,
      spendBreakdown: vm.spendBreakdown,
      wasteSummary: vm.wasteSummary,
    };
    cache.bottlenecksJson = JSON.stringify(scrubSecrets(payload));
  }
  ctx.responder.sendResponse(200, JSON_TYPE, cache.bottlenecksJson);
}

function handleHealthRoute(ctx: RouteRequestContext, snap: DashboardSnapshot): void {
  const cycleCount = snap.collector?.cycleCount ?? 0;
  const initializing = Boolean(
    snap.collector && snap.collector.discoveryMode !== "offline" && cycleCount === 0,
  );
  ctx.responder.sendJson(200, {
    schemaVersion: 1,
    ok: true,
    initializing,
    cycleCount,
    host: ctx.rt.host,
    port: ctx.listeningPort,
    observedAt: snap.status.observedAt,
    repoCount: snap.status.summary.repoCount,
    budget: snap.budget ?? null,
    collection: snap.collector?.collection ?? null,
    collector: snap.collector ?? null,
  });
}

function handleJsonReadRoute(
  ctx: RouteRequestContext,
  url: URL,
  snap: DashboardSnapshot,
  renderOpts: AutomationDashboardOptions,
): boolean {
  const { rt, responder } = ctx;
  if (url.pathname === "/api/state") {
    const cache = rt.ensureRenderCache(snap);
    if (cache.stateJson === undefined) {
      const vm = getCachedViewModel(cache, snap, renderOpts);
      cache.stateJson = JSON.stringify(scrubSecrets(vm));
    }
    responder.sendResponse(200, JSON_TYPE, cache.stateJson);
    return true;
  }
  if (url.pathname === "/api/status") {
    responder.sendJson(200, snap.status);
    return true;
  }
  if (url.pathname === "/api/bottlenecks") {
    handleBottlenecksRoute(ctx, snap, renderOpts);
    return true;
  }
  if (url.pathname === "/api/traces") {
    responder.sendJson(200, snap.traces);
    return true;
  }
  if (url.pathname === "/api/worktrees") {
    responder.sendJson(200, snap.worktrees ?? null);
    return true;
  }
  if (url.pathname === "/healthz" || url.pathname === "/api/health") {
    handleHealthRoute(ctx, snap);
    return true;
  }
  return false;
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
    handleSessionGet(req, buildHilCtx(ctx, true));
    return;
  }
  const artifactsResp = handleRunArtifactsRoute(
    url.pathname,
    {
      runArtifactsDir: rt.runArtifactsDir,
      lifecycleEventsPath: rt.lifecycleEventsPath,
      getBufferedEvents: rt.sseHub.getBufferedEvents,
      getSnapshot: rt.getSnapshot,
    },
    url.searchParams,
  );
  if (artifactsResp) {
    responder.logIfError(artifactsResp.status, artifactsResp.body);
    responder.sendResponse(artifactsResp.status, JSON_TYPE, JSON.stringify(artifactsResp.body));
    return;
  }

  const snap = rt.getSnapshot();
  maybeNotifySnapshotUpdate(rt, snap);
  const renderOpts = buildEffectiveRenderOptions(snap, rt.renderOptions);
  if (renderHtmlOrFragment(ctx, url, snap, renderOpts)) return;
  if (handleJsonReadRoute(ctx, url, snap, renderOpts)) return;
  responder.sendError(404, "NOT_FOUND", "Not Found");
}

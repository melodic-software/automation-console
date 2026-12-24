import type { AutomationDashboardOptions } from "../../shared/types.ts";
import { isCollectorInitializing } from "../dashboard/index.ts";
import type { BuildProvenance } from "./build-info.ts";
import { evaluateHealthReport } from "./health-report.ts";
import { buildDashboardViewModel } from "./html-renderer.ts";
import { type createRequestResponder, JSON_TYPE } from "./http-errors.ts";
import {
  type createSnapshotRenderCache,
  type DashboardSnapshot,
  getScrubbedSnapshot,
} from "./render-cache.ts";
import { scrubSecrets } from "./secret-scrub.ts";

type Responder = ReturnType<typeof createRequestResponder>;

export interface JsonReadRouteContext {
  readonly host: string;
  readonly listeningPort: number;
  readonly getBuildInfo?: (() => BuildProvenance) | undefined;
  readonly ensureRenderCache: ReturnType<typeof createSnapshotRenderCache>;
  readonly responder: Responder;
}

export function buildPrCommandIndex(snap: DashboardSnapshot) {
  const counts = new Map<string, number>();
  for (const r of snap.status.repositories) {
    const s = r.repository.split("/").at(-1) ?? r.repository;
    counts.set(s, (counts.get(s) ?? 0) + 1);
  }
  return scrubSecrets(
    snap.status.repositories.flatMap((r) => {
      const s = r.repository.split("/").at(-1) ?? r.repository;
      const repoLabel = (counts.get(s) ?? 0) > 1 ? r.repository : s;
      return r.verdicts
        .filter((v) => v && Number.isInteger(v.number))
        .map((v) => {
          const raw = (r.prTimestamps ?? []).find((t) => t.number === v.number)?.title?.trim();
          const title = raw
            ?.replace(new RegExp(`^(?:PR\\s*)?#${v.number}\\b[:\\s-]*`, "iu"), "")
            .trim();
          const status =
            v.status === "BLOCKED" ? "Blocked" : v.status === "READY" ? "Ready" : "Waiting";
          const q = new URLSearchParams({
            view: "pulls",
            repo: r.repository,
            open: `${r.repository}#${v.number}`,
          });
          return {
            label: title ? `#${v.number} ${title}` : `#${v.number}`,
            sub: `${repoLabel} · ${status}`,
            href: `/?${q.toString()}`,
            repo: r.repository,
            status,
          };
        });
    }),
  );
}

export function getCachedViewModel(
  cache: ReturnType<ReturnType<typeof createSnapshotRenderCache>>,
  snap: DashboardSnapshot,
  renderOpts: AutomationDashboardOptions,
) {
  cache.viewModel ??= buildDashboardViewModel(getScrubbedSnapshot(cache, snap), renderOpts);
  return cache.viewModel;
}

function handleBottlenecksRoute(
  ctx: JsonReadRouteContext,
  snap: DashboardSnapshot,
  renderOpts: AutomationDashboardOptions,
): void {
  const cache = ctx.ensureRenderCache(snap);
  if (cache.bottlenecksJson === undefined) {
    const vm = getCachedViewModel(cache, snap, renderOpts);
    const bn = vm.snapshot.bottlenecks;
    const payload = {
      ...bn,
      schemaVersion: 1,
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

function handleHealthRoute(ctx: JsonReadRouteContext, snap: DashboardSnapshot): void {
  const cycleCount = snap.collector?.cycleCount ?? 0;
  const health = evaluateHealthReport(snap);
  const payload = scrubSecrets(
    {
      schemaVersion: 1,
      ok: health.ok,
      status: health.status,
      pillars: health.pillars,
      initializing: isCollectorInitializing(snap.collector ?? null),
      cycleCount,
      host: ctx.host,
      port: ctx.listeningPort,
      observedAt: snap.status.observedAt,
      lastCycleAt: snap.collector?.lastCycleAt ?? snap.collector?.completedAt ?? null,
      repoCount: snap.status.summary.repoCount,
      ...(ctx.getBuildInfo ? { build: ctx.getBuildInfo() } : {}),
      budget: snap.budget ?? null,
      collection: snap.collector?.collection ?? null,
      collector: snap.collector ?? null,
    },
    { preserveHealthPillarCredentials: true },
  );
  ctx.responder.sendResponse(200, JSON_TYPE, JSON.stringify(payload));
}

function buildWorktreesEnvelope(snap: DashboardSnapshot): Record<string, unknown> {
  if (snap.worktrees) {
    return {
      ...snap.worktrees,
      schemaVersion: 1,
      available: true,
      uncheckedCount:
        snap.worktrees.uncheckedCount ??
        snap.worktrees.entries.filter(
          (entry) => typeof entry.statusChecked === "boolean" && !entry.statusChecked,
        ).length,
    };
  }
  return {
    schemaVersion: 1,
    observedAt: snap.status.observedAt,
    available: false,
    readOnly: true,
    totalWorktrees: 0,
    dirtyCount: 0,
    staleCount: 0,
    lockedCount: 0,
    uncheckedCount: 0,
    entries: [],
  };
}

export function handleJsonReadRoute(
  ctx: JsonReadRouteContext,
  pathname: string,
  snap: DashboardSnapshot,
  renderOpts: AutomationDashboardOptions,
): boolean {
  if (pathname === "/api/state") {
    const cache = ctx.ensureRenderCache(snap);
    cache.stateJson ??= JSON.stringify(
      scrubSecrets({ ...getCachedViewModel(cache, snap, renderOpts), schemaVersion: 1 }),
    );
    ctx.responder.sendResponse(200, JSON_TYPE, cache.stateJson);
    return true;
  }
  if (pathname === "/api/bottlenecks") {
    handleBottlenecksRoute(ctx, snap, renderOpts);
    return true;
  }
  if (pathname === "/healthz" || pathname === "/api/health") {
    handleHealthRoute(ctx, snap);
    return true;
  }
  const simple: Readonly<Record<string, () => unknown>> = {
    "/api/status": () => ({
      ...snap.status,
      schemaVersion: 1,
      ...(snap.enterpriseActionsSpend
        ? { enterpriseActionsSpend: snap.enterpriseActionsSpend }
        : {}),
      ...(snap.orgVariables ? { orgVariables: snap.orgVariables } : {}),
      ...(snap.ccarHealth ? { ccarHealth: snap.ccarHealth } : {}),
    }),
    "/api/traces": () => ({ ...snap.traces, schemaVersion: 1 }),
    "/api/worktrees": () => buildWorktreesEnvelope(snap),
  };
  if (!Object.hasOwn(simple, pathname)) return false;
  ctx.responder.sendJson(200, simple[pathname]?.());
  return true;
}

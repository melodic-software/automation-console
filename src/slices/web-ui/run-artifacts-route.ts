/**
 * Read-only HTTP handlers for `/api/runs`, `/api/runs/:id/transcript`, and `/api/runs/:id/result`.
 */

import {
  collectLifecycleEventsForRun,
  DEFAULT_MAX_RESULT_BYTES,
  DEFAULT_MAX_TRANSCRIPT_BYTES,
  DEFAULT_MAX_TRANSCRIPT_LINES,
  parseValidRunId,
  RUN_ID_PATTERN,
  type RunArtifactsOptions,
  resolveContainedFile,
  resolveContainedRunDir,
} from "./run-artifacts-store.ts";
import {
  errorResponse,
  listAllRuns,
  type ParsedArtifactRoute,
  parseRunArtifactPath,
  parseRunResultFile,
  type RouteJsonResponse,
  readTranscriptFile,
} from "./run-list-route.ts";
import { scrubSecrets } from "./secret-scrub.ts";
import {
  collectSpansForRun,
  type RemoteRunJobInfo,
  resolveRunDataSource,
  resolveRunRepository,
  resolveSnapshotRunSummary,
  synthesizeRunResult,
} from "./snapshot-run-inspector.ts";
import { synthesizeTranscriptLines } from "./snapshot-run-transcript.ts";

export { parseValidRunId, RUN_ID_PATTERN, type RunArtifactsOptions };

interface RunArtifactsAsyncOptions extends RunArtifactsOptions {
  readonly fetchRunJobs?:
    | ((repository: string, runId: string) => Promise<readonly RemoteRunJobInfo[] | null>)
    | undefined;
  readonly allowRemoteFetch?: boolean | undefined;
}

interface RunRequestContext {
  readonly runId: string;
  readonly runDir: string | null;
  readonly lifecycleEvents: readonly Record<string, unknown>[];
  readonly options: RunArtifactsOptions;
  readonly fromTail: boolean;
  readonly summary: ReturnType<typeof resolveSnapshotRunSummary>;
  readonly spans: ReturnType<typeof collectSpansForRun>;
  readonly repository: string | null;
  readonly remoteJobs: readonly RemoteRunJobInfo[] | null;
}

function isMonitoredRepository(
  repository: string,
  snapshot: ReturnType<NonNullable<RunArtifactsOptions["getSnapshot"]>>,
): boolean {
  if (!snapshot) return true;
  const known = new Set<string>();
  for (const r of snapshot.status?.repositories ?? []) known.add(r.repository);
  for (const c of snapshot.repoConventions ?? []) known.add(c.repository);
  return known.size === 0 || known.has(repository);
}

function buildRunRequestContext(
  parsedRoute: Extract<ParsedArtifactRoute, { readonly ok: true }>,
  options: RunArtifactsOptions,
  query: URLSearchParams | null,
  runDir: string | null,
): Omit<RunRequestContext, "remoteJobs"> {
  const snapshot = options.getSnapshot?.();
  const lifecycleEvents = collectLifecycleEventsForRun(parsedRoute.runId, runDir, options);
  const summary = resolveSnapshotRunSummary(parsedRoute.runId, snapshot);
  const spans = collectSpansForRun(parsedRoute.runId, snapshot, lifecycleEvents);
  const repository = resolveRunRepository({
    runId: parsedRoute.runId,
    queryRepo: query?.get("repo") ?? null,
    summary,
    lifecycleEvents,
    snapshot,
  });
  return {
    runId: parsedRoute.runId,
    runDir,
    lifecycleEvents,
    options,
    fromTail: query?.get("tail") === "1",
    summary,
    spans,
    repository,
  };
}

function loadLocalTranscript(
  runDir: string,
  options: RunArtifactsOptions,
  fromTail: boolean,
):
  | { readonly kind: "ok"; readonly loaded: ReturnType<typeof readTranscriptFile> }
  | { readonly kind: "missing"; readonly hasResultFile: boolean }
  | { readonly kind: "error"; readonly response: RouteJsonResponse } {
  const txCheck = resolveContainedFile(runDir, "canonical-transcript.v1.jsonl");
  if (txCheck.kind === "escape") {
    return {
      kind: "error",
      response: errorResponse(
        403,
        "FORBIDDEN_POLICY",
        "Forbidden (transcript path escapes run directory)",
      ),
    };
  }
  if (txCheck.kind !== "ok") {
    return {
      kind: "missing",
      hasResultFile: resolveContainedFile(runDir, "run-result.v1.json").kind === "ok",
    };
  }
  try {
    const maxBytes = options.maxTranscriptBytes ?? DEFAULT_MAX_TRANSCRIPT_BYTES;
    const maxLines = options.maxTranscriptLines ?? DEFAULT_MAX_TRANSCRIPT_LINES;
    return {
      kind: "ok",
      loaded: readTranscriptFile(txCheck.realPath, maxBytes, maxLines, fromTail),
    };
  } catch {
    return {
      kind: "error",
      response: errorResponse(404, "NOT_FOUND", "Run transcript unreadable"),
    };
  }
}

function handleTranscriptRequest(ctx: RunRequestContext): RouteJsonResponse {
  const { summary, spans, repository } = ctx;
  const hasFallback =
    ctx.lifecycleEvents.length > 0 ||
    summary !== null ||
    spans.length > 0 ||
    Boolean(ctx.remoteJobs?.length);
  if (!ctx.runDir && !hasFallback) return errorResponse(404, "NOT_FOUND", "Run not found");

  let loaded: ReturnType<typeof readTranscriptFile> | null = null;
  if (ctx.runDir) {
    const local = loadLocalTranscript(ctx.runDir, ctx.options, ctx.fromTail);
    if (local.kind === "error") return local.response;
    if (local.kind === "ok") loaded = local.loaded;
    else if (!local.hasResultFile && !hasFallback) {
      return errorResponse(404, "NOT_FOUND", "Run transcript not found");
    }
  }
  const transcript = loaded
    ? loaded.records
    : synthesizeTranscriptLines({
        runId: ctx.runId,
        repository,
        summary,
        spans,
        lifecycleEvents: ctx.lifecycleEvents,
        remoteJobs: ctx.remoteJobs,
      });
  const source = resolveRunDataSource({
    hasLocalFile: loaded !== null,
    remoteJobs: ctx.remoteJobs,
    summary,
    spans,
  });
  return {
    status: 200,
    body: scrubSecrets({
      schemaVersion: 1,
      runId: ctx.runId,
      source,
      transcript,
      lifecycleEvents: ctx.lifecycleEvents,
      truncated: loaded?.truncated ?? false,
      returnedLines: transcript.length,
      totalBytes: loaded?.totalBytes ?? 0,
      truncatedDirection: loaded?.truncatedDirection ?? null,
    }),
  };
}

function loadLocalResult(
  runDir: string,
  options: RunArtifactsOptions,
):
  | { readonly kind: "ok"; readonly result: Record<string, unknown> }
  | { readonly kind: "missing" }
  | { readonly kind: "error"; readonly response: RouteJsonResponse } {
  const resCheck = resolveContainedFile(runDir, "run-result.v1.json");
  if (resCheck.kind === "escape") {
    return {
      kind: "error",
      response: errorResponse(
        403,
        "FORBIDDEN_POLICY",
        "Forbidden (result path escapes run directory)",
      ),
    };
  }
  if (resCheck.kind !== "ok") return { kind: "missing" };
  const parsed = parseRunResultFile(
    resCheck.realPath,
    options.maxResultBytes ?? DEFAULT_MAX_RESULT_BYTES,
  );
  return parsed.ok
    ? { kind: "ok", result: parsed.result }
    : { kind: "error", response: parsed.response };
}

function handleResultRequest(ctx: RunRequestContext): RouteJsonResponse {
  const { summary, spans, repository } = ctx;
  const hasFallback =
    ctx.lifecycleEvents.length > 0 ||
    summary !== null ||
    spans.length > 0 ||
    Boolean(ctx.remoteJobs?.length);
  if (!ctx.runDir && !hasFallback) return errorResponse(404, "NOT_FOUND", "Run not found");

  let result: Record<string, unknown> | null = null;
  let hasLocalResult = false;
  if (ctx.runDir) {
    const local = loadLocalResult(ctx.runDir, ctx.options);
    if (local.kind === "error") return local.response;
    if (local.kind === "ok") {
      result = local.result;
      hasLocalResult = true;
    } else if (!hasFallback) {
      return errorResponse(404, "NOT_FOUND", "Run result not found");
    }
  }
  if (!hasLocalResult) {
    result = synthesizeRunResult({
      runId: ctx.runId,
      repository,
      summary,
      spans,
      lifecycleEvents: ctx.lifecycleEvents,
      remoteJobs: ctx.remoteJobs,
    });
  }
  const source = resolveRunDataSource({
    hasLocalFile: hasLocalResult,
    remoteJobs: ctx.remoteJobs,
    summary,
    spans,
  });
  return {
    status: 200,
    body: scrubSecrets({
      schemaVersion: 1,
      runId: ctx.runId,
      source,
      result,
      lifecycleEvents: ctx.lifecycleEvents,
    }),
  };
}

function dispatchRunArtifactRoute(
  parsedRoute: Extract<ParsedArtifactRoute, { readonly ok: true }>,
  baseCtx: Omit<RunRequestContext, "remoteJobs">,
  remoteJobs: readonly RemoteRunJobInfo[] | null,
): RouteJsonResponse {
  const ctx: RunRequestContext = { ...baseCtx, remoteJobs };
  return parsedRoute.kind === "transcript"
    ? handleTranscriptRequest(ctx)
    : handleResultRequest(ctx);
}

function prepareRunRoute(
  rawPathname: string,
  options: RunArtifactsOptions,
  searchParams?: URLSearchParams,
):
  | { readonly kind: "done"; readonly response: RouteJsonResponse | null }
  | {
      readonly kind: "ready";
      readonly parsedRoute: Extract<ParsedArtifactRoute, { readonly ok: true }>;
      readonly baseCtx: Omit<RunRequestContext, "remoteJobs">;
    } {
  const qIdx = rawPathname.indexOf("?");
  const pathname = qIdx >= 0 ? rawPathname.slice(0, qIdx) : rawPathname;
  const query =
    searchParams ?? (qIdx >= 0 ? new URLSearchParams(rawPathname.slice(qIdx + 1)) : null);
  if (pathname === "/api/runs") return { kind: "done", response: listAllRuns(options) };
  if (!pathname.startsWith("/api/runs/")) return { kind: "done", response: null };

  const parsedRoute = parseRunArtifactPath(pathname);
  if (!parsedRoute.ok) return { kind: "done", response: parsedRoute.response };
  const dirCheck = resolveContainedRunDir(options.runArtifactsDir, parsedRoute.runId);
  if (dirCheck.kind === "escape") {
    return {
      kind: "done",
      response: errorResponse(
        403,
        "FORBIDDEN_POLICY",
        "Forbidden (run path escapes artifacts root)",
      ),
    };
  }
  const runDir = dirCheck.kind === "ok" ? dirCheck.realPath : null;
  return {
    kind: "ready",
    parsedRoute,
    baseCtx: buildRunRequestContext(parsedRoute, options, query, runDir),
  };
}

/**
 * Handle `GET /api/runs`, `GET /api/runs/:id/transcript`, and `GET /api/runs/:id/result`.
 * Returns `null` when the pathname is not a `/api/runs` route.
 */
export function handleRunArtifactsRoute(
  rawPathname: string,
  options: RunArtifactsOptions,
  searchParams?: URLSearchParams,
): RouteJsonResponse | null {
  const prep = prepareRunRoute(rawPathname, options, searchParams);
  if (prep.kind === "done") return prep.response;
  return dispatchRunArtifactRoute(prep.parsedRoute, prep.baseCtx, null);
}

/**
 * Async variant of `handleRunArtifactsRoute` that enriches live GitHub Actions runs
 * with cached on-demand job/step details when local artifact files are absent.
 */
export async function handleRunArtifactsRouteAsync(
  rawPathname: string,
  options: RunArtifactsAsyncOptions,
  searchParams?: URLSearchParams,
): Promise<RouteJsonResponse | null> {
  const prep = prepareRunRoute(rawPathname, options, searchParams);
  if (prep.kind === "done") return prep.response;
  const { parsedRoute, baseCtx } = prep;
  const targetFile =
    parsedRoute.kind === "transcript" ? "canonical-transcript.v1.jsonl" : "run-result.v1.json";
  const hasLocalTarget = Boolean(
    baseCtx.runDir && resolveContainedFile(baseCtx.runDir, targetFile).kind === "ok",
  );

  let remoteJobs: readonly RemoteRunJobInfo[] | null = null;
  const repo = baseCtx.repository;
  const canRemote =
    !hasLocalTarget &&
    (options.allowRemoteFetch ?? true) &&
    Boolean(options.fetchRunJobs) &&
    /^\d{1,20}$/u.test(parsedRoute.runId) &&
    repo !== null &&
    isMonitoredRepository(repo, options.getSnapshot?.());
  if (canRemote && repo && options.fetchRunJobs) {
    remoteJobs = await options.fetchRunJobs(repo, parsedRoute.runId).catch(() => null);
  }
  return dispatchRunArtifactRoute(parsedRoute, baseCtx, remoteJobs);
}

export function serveRunArtifactsHttp(
  url: URL,
  options: RunArtifactsAsyncOptions,
  res: { readonly headersSent: boolean },
  responder: {
    readonly logIfError: (status: number, body: Record<string, unknown>) => void;
    readonly sendResponse: (status: number, contentType: string, body: string) => void;
    readonly sendError: (status: number, code: "NOT_FOUND" | "INTERNAL_ERROR", msg: string) => void;
  },
): boolean {
  if (url.pathname !== "/api/runs" && !url.pathname.startsWith("/api/runs/")) return false;
  void handleRunArtifactsRouteAsync(url.pathname, options, url.searchParams)
    .then((resp) => {
      if (!resp) return responder.sendError(404, "NOT_FOUND", "Not Found");
      responder.logIfError(resp.status, resp.body);
      responder.sendResponse(
        resp.status,
        "application/json; charset=utf-8",
        JSON.stringify(resp.body),
      );
    })
    .catch((err: unknown) => {
      if (!res.headersSent) {
        responder.sendError(
          500,
          "INTERNAL_ERROR",
          err instanceof Error ? err.message : String(err),
        );
      }
    });
  return true;
}

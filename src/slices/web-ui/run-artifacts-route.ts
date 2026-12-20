/**
 * Read-only HTTP handlers for `/api/runs`, `/api/runs/:id/transcript`, and `/api/runs/:id/result`.
 */

import { existsSync, readdirSync, statSync } from "node:fs";

import type { RunSummary } from "./console-types.ts";
import { buildHttpErrorPayload, type HttpErrorCode } from "./http-errors.ts";
import {
  buildRunSummary,
  collectLifecycleEventsForRun,
  DEFAULT_MAX_RESULT_BYTES,
  DEFAULT_MAX_TRANSCRIPT_BYTES,
  DEFAULT_MAX_TRANSCRIPT_LINES,
  isPlainObject,
  parseJsonlRecords,
  parseValidRunId,
  RUN_ID_PATTERN,
  type RunArtifactsOptions,
  readBoundedUtf8,
  readLifecycleEventsFromFile,
  resolveContainedFile,
  resolveContainedRunDir,
} from "./run-artifacts-store.ts";
import { scrubSecrets } from "./secret-scrub.ts";
import { collectRunsFromSnapshot, isSyntheticCycleRunId } from "./snapshot-runs.ts";

export {
  DEFAULT_MAX_RESULT_BYTES,
  DEFAULT_MAX_TRANSCRIPT_BYTES,
  DEFAULT_MAX_TRANSCRIPT_LINES,
  parseValidRunId,
  RUN_ID_PATTERN,
  type RunArtifactsOptions,
};

export interface RouteJsonResponse {
  readonly status: number;
  readonly body: Record<string, unknown>;
}

function errorResponse(
  status: number,
  code: HttpErrorCode,
  message: string,
  hint?: string,
): RouteJsonResponse {
  return {
    status,
    body: buildHttpErrorPayload({ code, message, ...(hint ? { hint } : {}) }) as unknown as Record<
      string,
      unknown
    >,
  };
}

function collectEventsByRun(options: RunArtifactsOptions): Map<string, Record<string, unknown>[]> {
  const eventsByRun = new Map<string, Record<string, unknown>[]>();
  const addEvent = (ev: Record<string, unknown>): void => {
    const runRef = isPlainObject(ev.runRef) ? ev.runRef : null;
    const runId = typeof runRef?.id === "string" ? runRef.id : "";
    if (!RUN_ID_PATTERN.test(runId) || isSyntheticCycleRunId(runId)) return;
    const list = eventsByRun.get(runId) ?? [];
    list.push(ev);
    eventsByRun.set(runId, list);
  };
  const readLifecycle = options.readLifecycleEvents ?? readLifecycleEventsFromFile;
  for (const ev of readLifecycle(options.lifecycleEventsPath)) {
    addEvent(ev);
  }
  for (const env of options.getBufferedEvents?.() ?? []) {
    addEvent(env.data);
  }
  return eventsByRun;
}

function discoverRunDirs(
  runArtifactsDir: string | undefined,
  discoveredIds: Set<string>,
): Map<string, string> {
  const dirMap = new Map<string, string>();
  if (!runArtifactsDir || !existsSync(runArtifactsDir)) return dirMap;
  try {
    for (const entry of readdirSync(runArtifactsDir, { withFileTypes: true })) {
      if (!RUN_ID_PATTERN.test(entry.name)) continue;
      const resolved = resolveContainedRunDir(runArtifactsDir, entry.name);
      if (resolved.kind === "ok") {
        discoveredIds.add(entry.name);
        dirMap.set(entry.name, resolved.realPath);
      }
    }
  } catch {
    void 0;
  }
  return dirMap;
}

function mergeRunSummary(
  localSummary: RunSummary | null,
  snapSummary: RunSummary | undefined,
): RunSummary | null {
  if (!localSummary) return snapSummary ?? null;
  if (!snapSummary) return localSummary;
  const deepLinks = localSummary.deepLinks?.length ? localSummary.deepLinks : snapSummary.deepLinks;
  return {
    ...snapSummary,
    ...localSummary,
    repository: localSummary.repository ?? snapSummary.repository,
    stage: localSummary.stage ?? snapSummary.stage,
    status: localSummary.status ?? snapSummary.status,
    harness: localSummary.harness ?? snapSummary.harness,
    model: localSummary.model ?? snapSummary.model,
    recordedAt: localSummary.recordedAt ?? snapSummary.recordedAt,
    durationMs: localSummary.durationMs ?? snapSummary.durationMs,
    costUsd: localSummary.costUsd ?? snapSummary.costUsd,
    runUrl: localSummary.runUrl ?? snapSummary.runUrl,
    workItemRef: localSummary.workItemRef ?? snapSummary.workItemRef,
    changeRef: localSummary.changeRef ?? snapSummary.changeRef,
    deepLinks,
  };
}

function listAllRuns(options: RunArtifactsOptions): RouteJsonResponse {
  const eventsByRun = collectEventsByRun(options);
  const snapshotRuns = collectRunsFromSnapshot(options.getSnapshot?.());
  const discoveredIds = new Set<string>([...eventsByRun.keys(), ...snapshotRuns.keys()]);
  const dirMap = discoverRunDirs(options.runArtifactsDir, discoveredIds);

  const summaries: RunSummary[] = [];
  for (const runId of discoveredIds) {
    const runDir = dirMap.get(runId) ?? null;
    const events = collectLifecycleEventsForRun(
      runId,
      runDir,
      options,
      eventsByRun.get(runId) ?? [],
    );
    const merged = mergeRunSummary(buildRunSummary(runId, runDir, events), snapshotRuns.get(runId));
    if (merged) summaries.push(merged);
  }
  summaries.sort(
    (a, b) =>
      (b.recordedAt ?? "").localeCompare(a.recordedAt ?? "") || a.runId.localeCompare(b.runId),
  );
  return {
    status: 200,
    body: scrubSecrets({ schemaVersion: 1, runs: summaries.slice(0, 200) }),
  };
}

function readTranscriptFile(
  realPath: string,
  maxBytes: number,
  maxLines: number,
  fromTail: boolean,
): {
  readonly records: Record<string, unknown>[];
  readonly truncated: boolean;
  readonly totalBytes: number;
  readonly truncatedDirection: "head" | "tail" | null;
} {
  const totalBytes = statSync(realPath).size;
  const readRes = readBoundedUtf8(realPath, maxBytes, fromTail);
  if (fromTail) {
    const parsedAll = parseJsonlRecords(readRes.text, Number.MAX_SAFE_INTEGER, {
      dropPartialHead: readRes.truncated,
    });
    const clippedByLines = parsedAll.records.length > maxLines;
    const records = clippedByLines ? parsedAll.records.slice(-maxLines) : parsedAll.records;
    const truncated = readRes.truncated || clippedByLines;
    return {
      records,
      truncated,
      totalBytes,
      truncatedDirection: truncated ? "head" : null,
    };
  }
  const parsed = parseJsonlRecords(readRes.text, maxLines, {
    dropPartialTail: readRes.truncated,
  });
  const truncated = readRes.truncated || parsed.truncatedByLines;
  return {
    records: parsed.records,
    truncated,
    totalBytes,
    truncatedDirection: truncated ? "tail" : null,
  };
}

type ParsedArtifactRoute =
  | { readonly ok: true; readonly runId: string; readonly kind: "transcript" | "result" }
  | { readonly ok: false; readonly response: RouteJsonResponse };

function parseRunArtifactPath(pathname: string): ParsedArtifactRoute {
  const suffixMatch = /^\/api\/runs\/(.+)\/(transcript|result)$/u.exec(pathname);
  if (!suffixMatch) {
    const rest = pathname.slice("/api/runs/".length);
    if (rest && !rest.includes("/") && !parseValidRunId(rest)) {
      return {
        ok: false,
        response: errorResponse(
          400,
          "BAD_REQUEST",
          "Invalid run ID",
          "Use GET /api/runs/:id/transcript or GET /api/runs/:id/result with an alphanumeric run ID.",
        ),
      };
    }
    return {
      ok: false,
      response: errorResponse(
        404,
        "NOT_FOUND",
        "Not Found",
        "Use GET /api/runs, GET /api/runs/:id/transcript, or GET /api/runs/:id/result.",
      ),
    };
  }
  const rawId = suffixMatch[1] ?? "";
  const runId = rawId.includes("/") ? null : parseValidRunId(rawId);
  if (!runId) return { ok: false, response: errorResponse(400, "BAD_REQUEST", "Invalid run ID") };
  return { ok: true, runId, kind: suffixMatch[2] === "transcript" ? "transcript" : "result" };
}

function handleTranscriptRequest(
  runId: string,
  runDir: string | null,
  lifecycleEvents: readonly Record<string, unknown>[],
  options: RunArtifactsOptions,
  fromTail: boolean,
): RouteJsonResponse {
  if (!runDir && lifecycleEvents.length === 0) {
    return errorResponse(404, "NOT_FOUND", "Run not found");
  }
  let loaded: ReturnType<typeof readTranscriptFile> = {
    records: [],
    truncated: false,
    totalBytes: 0,
    truncatedDirection: null,
  };
  if (runDir) {
    const txCheck = resolveContainedFile(runDir, "canonical-transcript.v1.jsonl");
    if (txCheck.kind === "escape") {
      return errorResponse(
        403,
        "FORBIDDEN_POLICY",
        "Forbidden (transcript path escapes run directory)",
      );
    }
    if (txCheck.kind === "ok") {
      const maxBytes = options.maxTranscriptBytes ?? DEFAULT_MAX_TRANSCRIPT_BYTES;
      const maxLines = options.maxTranscriptLines ?? DEFAULT_MAX_TRANSCRIPT_LINES;
      try {
        loaded = readTranscriptFile(txCheck.realPath, maxBytes, maxLines, fromTail);
      } catch {
        return errorResponse(404, "NOT_FOUND", "Run transcript unreadable");
      }
    } else if (
      resolveContainedFile(runDir, "run-result.v1.json").kind !== "ok" &&
      lifecycleEvents.length === 0
    ) {
      return errorResponse(404, "NOT_FOUND", "Run transcript not found");
    }
  }
  return {
    status: 200,
    body: scrubSecrets({
      schemaVersion: 1,
      runId,
      transcript: loaded.records,
      lifecycleEvents,
      truncated: loaded.truncated,
      totalLines: loaded.records.length,
      returnedLines: loaded.records.length,
      totalBytes: loaded.totalBytes,
      truncatedDirection: loaded.truncatedDirection,
    }),
  };
}

function parseRunResultFile(
  realPath: string,
  maxBytes: number,
):
  | { readonly ok: true; readonly result: Record<string, unknown> }
  | { readonly ok: false; readonly response: RouteJsonResponse } {
  let readRes: ReturnType<typeof readBoundedUtf8>;
  try {
    readRes = readBoundedUtf8(realPath, maxBytes, false);
  } catch {
    return { ok: false, response: errorResponse(404, "NOT_FOUND", "Run result unreadable") };
  }
  if (readRes.truncated) {
    return {
      ok: false,
      response: errorResponse(413, "PAYLOAD_TOO_LARGE", "Run result exceeds maximum size"),
    };
  }
  try {
    const parsed = JSON.parse(readRes.text) as unknown;
    if (!isPlainObject(parsed)) {
      return {
        ok: false,
        response: errorResponse(422, "UNPROCESSABLE_ENTITY", "Invalid run result payload"),
      };
    }
    return { ok: true, result: parsed };
  } catch {
    return {
      ok: false,
      response: errorResponse(422, "UNPROCESSABLE_ENTITY", "Malformed run result JSON"),
    };
  }
}

function handleResultRequest(
  runId: string,
  runDir: string | null,
  lifecycleEvents: readonly Record<string, unknown>[],
  options: RunArtifactsOptions,
): RouteJsonResponse {
  if (!runDir && lifecycleEvents.length === 0) {
    return errorResponse(404, "NOT_FOUND", "Run not found");
  }
  let result: Record<string, unknown> | null = null;
  if (runDir) {
    const resCheck = resolveContainedFile(runDir, "run-result.v1.json");
    if (resCheck.kind === "escape") {
      return errorResponse(
        403,
        "FORBIDDEN_POLICY",
        "Forbidden (result path escapes run directory)",
      );
    }
    if (resCheck.kind === "ok") {
      const parsed = parseRunResultFile(
        resCheck.realPath,
        options.maxResultBytes ?? DEFAULT_MAX_RESULT_BYTES,
      );
      if (!parsed.ok) return parsed.response;
      result = parsed.result;
    } else if (lifecycleEvents.length === 0) {
      return errorResponse(404, "NOT_FOUND", "Run result not found");
    }
  }
  return {
    status: 200,
    body: scrubSecrets({ schemaVersion: 1, runId, result, lifecycleEvents }),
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
  const qIdx = rawPathname.indexOf("?");
  const pathname = qIdx >= 0 ? rawPathname.slice(0, qIdx) : rawPathname;
  const query =
    searchParams ?? (qIdx >= 0 ? new URLSearchParams(rawPathname.slice(qIdx + 1)) : null);
  if (pathname === "/api/runs") return listAllRuns(options);
  if (!pathname.startsWith("/api/runs/")) return null;

  const parsedRoute = parseRunArtifactPath(pathname);
  if (!parsedRoute.ok) return parsedRoute.response;

  const dirCheck = resolveContainedRunDir(options.runArtifactsDir, parsedRoute.runId);
  if (dirCheck.kind === "escape") {
    return errorResponse(403, "FORBIDDEN_POLICY", "Forbidden (run path escapes artifacts root)");
  }
  const runDir = dirCheck.kind === "ok" ? dirCheck.realPath : null;
  const lifecycleEvents = collectLifecycleEventsForRun(parsedRoute.runId, runDir, options);

  if (parsedRoute.kind === "transcript") {
    return handleTranscriptRequest(
      parsedRoute.runId,
      runDir,
      lifecycleEvents,
      options,
      query?.get("tail") === "1",
    );
  }
  return handleResultRequest(parsedRoute.runId, runDir, lifecycleEvents, options);
}

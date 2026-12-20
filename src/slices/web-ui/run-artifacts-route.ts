/**
 * Read-only HTTP handlers for `/api/runs`, `/api/runs/:id/transcript`, and `/api/runs/:id/result`.
 */

import { existsSync, readdirSync } from "node:fs";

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

function listAllRuns(options: RunArtifactsOptions): RouteJsonResponse {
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

  const snapshotRuns = collectRunsFromSnapshot(options.getSnapshot?.());
  const discoveredIds = new Set<string>([...eventsByRun.keys(), ...snapshotRuns.keys()]);
  const dirMap = new Map<string, string>();
  if (options.runArtifactsDir && existsSync(options.runArtifactsDir)) {
    try {
      for (const entry of readdirSync(options.runArtifactsDir, {
        withFileTypes: true,
      })) {
        if (!RUN_ID_PATTERN.test(entry.name)) continue;
        const resolved = resolveContainedRunDir(options.runArtifactsDir, entry.name);
        if (resolved.kind === "ok") {
          discoveredIds.add(entry.name);
          dirMap.set(entry.name, resolved.realPath);
        }
      }
    } catch {
      void 0;
    }
  }

  const summaries: RunSummary[] = [];
  for (const runId of discoveredIds) {
    const runDir = dirMap.get(runId) ?? null;
    const events = collectLifecycleEventsForRun(
      runId,
      runDir,
      options,
      eventsByRun.get(runId) ?? [],
    );
    const localSummary = buildRunSummary(runId, runDir, events);
    const snapSummary = snapshotRuns.get(runId);
    if (localSummary && snapSummary) {
      summaries.push({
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
        deepLinks:
          localSummary.deepLinks && localSummary.deepLinks.length > 0
            ? localSummary.deepLinks
            : snapSummary.deepLinks,
      });
    } else if (localSummary) {
      summaries.push(localSummary);
    } else if (snapSummary) {
      summaries.push(snapSummary);
    }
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

/**
 * Handle `GET /api/runs`, `GET /api/runs/:id/transcript`, and `GET /api/runs/:id/result`.
 * Returns `null` when the pathname is not a `/api/runs` route.
 */
export function handleRunArtifactsRoute(
  pathname: string,
  options: RunArtifactsOptions,
): RouteJsonResponse | null {
  if (pathname === "/api/runs") return listAllRuns(options);
  if (!pathname.startsWith("/api/runs/")) return null;

  const suffixMatch = /^\/api\/runs\/(.+)\/(transcript|result)$/u.exec(pathname);
  if (!suffixMatch) {
    const rest = pathname.slice("/api/runs/".length);
    if (rest && !rest.includes("/") && !parseValidRunId(rest)) {
      return errorResponse(
        400,
        "BAD_REQUEST",
        "Invalid run ID",
        "Use GET /api/runs/:id/transcript or GET /api/runs/:id/result with an alphanumeric run ID.",
      );
    }
    return errorResponse(
      404,
      "NOT_FOUND",
      "Not Found",
      "Use GET /api/runs, GET /api/runs/:id/transcript, or GET /api/runs/:id/result.",
    );
  }

  const rawId = suffixMatch[1] ?? "";
  const kind = suffixMatch[2];
  if (rawId.includes("/")) return errorResponse(400, "BAD_REQUEST", "Invalid run ID");
  const runId = parseValidRunId(rawId);
  if (!runId) return errorResponse(400, "BAD_REQUEST", "Invalid run ID");

  const dirCheck = resolveContainedRunDir(options.runArtifactsDir, runId);
  if (dirCheck.kind === "escape") {
    return errorResponse(403, "FORBIDDEN_POLICY", "Forbidden (run path escapes artifacts root)");
  }
  const runDir = dirCheck.kind === "ok" ? dirCheck.realPath : null;
  const lifecycleEvents = collectLifecycleEventsForRun(runId, runDir, options);

  if (kind === "transcript") {
    if (!runDir && lifecycleEvents.length === 0) {
      return errorResponse(404, "NOT_FOUND", "Run not found");
    }
    let transcript: Record<string, unknown>[] = [];
    let truncated = false;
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
          const readRes = readBoundedUtf8(txCheck.realPath, maxBytes, false);
          const parsed = parseJsonlRecords(readRes.text, maxLines, {
            dropPartialTail: readRes.truncated,
          });
          transcript = parsed.records;
          truncated = readRes.truncated || parsed.truncatedByLines;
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
        transcript,
        lifecycleEvents,
        truncated,
        totalLines: transcript.length,
      }),
    };
  }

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
      const maxBytes = options.maxResultBytes ?? DEFAULT_MAX_RESULT_BYTES;
      let readRes: ReturnType<typeof readBoundedUtf8>;
      try {
        readRes = readBoundedUtf8(resCheck.realPath, maxBytes, false);
      } catch {
        return errorResponse(404, "NOT_FOUND", "Run result unreadable");
      }
      if (readRes.truncated) {
        return errorResponse(413, "PAYLOAD_TOO_LARGE", "Run result exceeds maximum size");
      }
      try {
        const parsed = JSON.parse(readRes.text) as unknown;
        if (!isPlainObject(parsed)) {
          return errorResponse(422, "UNPROCESSABLE_ENTITY", "Invalid run result payload");
        }
        result = parsed;
      } catch {
        return errorResponse(422, "UNPROCESSABLE_ENTITY", "Malformed run result JSON");
      }
    } else if (lifecycleEvents.length === 0) {
      return errorResponse(404, "NOT_FOUND", "Run result not found");
    }
  }

  return {
    status: 200,
    body: scrubSecrets({ schemaVersion: 1, runId, result, lifecycleEvents }),
  };
}

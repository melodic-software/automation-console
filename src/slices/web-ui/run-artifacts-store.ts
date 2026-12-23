import {
  closeSync,
  existsSync,
  fstatSync,
  openSync,
  readSync,
  realpathSync,
  statSync,
} from "node:fs";
import path from "node:path";

import { isPlainObject } from "../../shared/guards.ts";
import {
  extractDiscloseLimits,
  extractHarnessProblems,
  mergeHarnessProblemLists,
} from "../../shared/harness-problems.ts";
import { readModels } from "../../shared/kpi-types.ts";
import type {
  ChangeRef,
  DeepLinkRef,
  RunSummary,
  SseEventEnvelope,
  WorkItemRef,
} from "./console-types.ts";
import type { DashboardSnapshot } from "./render-cache.ts";

export const RUN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
export const DEFAULT_MAX_TRANSCRIPT_BYTES = 1024 * 1024;
export const DEFAULT_MAX_TRANSCRIPT_LINES = 2000;
export const DEFAULT_MAX_RESULT_BYTES = 512 * 1024;
const MAX_LIFECYCLE_READ_BYTES = 2 * 1024 * 1024;
const MAX_LIFECYCLE_READ_LINES = 100_000;

export interface RunArtifactsOptions {
  readonly runArtifactsDir?: string | undefined;
  readonly lifecycleEventsPath?: string | undefined;
  readonly maxTranscriptBytes?: number | undefined;
  readonly maxTranscriptLines?: number | undefined;
  readonly maxResultBytes?: number | undefined;
  readonly getBufferedEvents?: (() => readonly SseEventEnvelope[]) | undefined;
  readonly getSnapshot?: (() => DashboardSnapshot | null | undefined) | undefined;
  readonly readLifecycleEvents?:
    | ((filePath: string | undefined) => Record<string, unknown>[])
    | undefined;
}

export type ContainedPathResult =
  | { readonly kind: "ok"; readonly realPath: string }
  | { readonly kind: "missing" }
  | { readonly kind: "escape" };

function isInsideBase(baseReal: string, targetReal: string): boolean {
  const prefix = baseReal.endsWith(path.sep) ? baseReal : `${baseReal}${path.sep}`;
  return targetReal.startsWith(prefix);
}

export function parseValidRunId(rawSegment: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawSegment);
  } catch {
    return null;
  }
  if (
    decoded === "." ||
    decoded === ".." ||
    decoded.includes("/") ||
    decoded.includes("\\") ||
    decoded.includes("\0")
  ) {
    return null;
  }
  return RUN_ID_PATTERN.test(decoded) ? decoded : null;
}

function resolveContainedEntry(
  baseReal: string,
  name: string,
  type: "file" | "directory",
): ContainedPathResult {
  const candidate = path.join(baseReal, name);
  if (!existsSync(candidate)) return { kind: "missing" };
  try {
    const realPath = realpathSync(candidate);
    if (!isInsideBase(baseReal, realPath)) return { kind: "escape" };
    const stats = statSync(realPath);
    const matchesType = type === "file" ? stats.isFile() : stats.isDirectory();
    return matchesType ? { kind: "ok", realPath } : { kind: "missing" };
  } catch {
    return { kind: "missing" };
  }
}

export function resolveContainedRunDir(
  runArtifactsDir: string | undefined,
  runId: string,
): ContainedPathResult {
  if (!runArtifactsDir || !existsSync(runArtifactsDir)) return { kind: "missing" };
  try {
    return resolveContainedEntry(realpathSync(runArtifactsDir), runId, "directory");
  } catch {
    return { kind: "missing" };
  }
}

export function resolveContainedFile(runRealDir: string, fileName: string): ContainedPathResult {
  return resolveContainedEntry(runRealDir, fileName, "file");
}

export function readBoundedUtf8(
  filePath: string,
  maxBytes: number,
  fromTail = false,
): { readonly text: string; readonly truncated: boolean } {
  const fd = openSync(filePath, "r");
  try {
    const totalSize = fstatSync(fd).size;
    if (totalSize === 0) return { text: "", truncated: false };
    const truncated = totalSize > maxBytes;
    const toRead = Math.min(totalSize, maxBytes);
    const startOffset = fromTail && truncated ? totalSize - toRead : 0;
    const buf = Buffer.allocUnsafe(toRead);
    let offset = 0;
    while (offset < toRead) {
      const readBytes = readSync(fd, buf, offset, toRead - offset, startOffset + offset);
      if (readBytes <= 0) break;
      offset += readBytes;
    }
    return { text: buf.subarray(0, offset).toString("utf8"), truncated };
  } finally {
    try {
      closeSync(fd);
    } catch {
      void 0;
    }
  }
}

export function parseJsonlRecords(
  text: string,
  maxLines: number,
  options: {
    readonly dropPartialTail?: boolean;
    readonly dropPartialHead?: boolean;
  } = {},
): {
  readonly records: Record<string, unknown>[];
  readonly truncatedByLines: boolean;
} {
  const rawLines = text.split("\n");
  if (options.dropPartialHead && rawLines.length > 0) rawLines.shift();
  if (options.dropPartialTail && rawLines.length > 0) rawLines.pop();
  const records: Record<string, unknown>[] = [];
  let truncatedByLines = false;
  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (records.length >= maxLines) {
      truncatedByLines = true;
      break;
    }
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (isPlainObject(parsed)) records.push(parsed);
    } catch {
      records.push({ kind: "log", text: trimmed });
    }
  }
  return { records, truncatedByLines };
}

export function readLifecycleEventsFromFile(
  filePath: string | undefined,
): Record<string, unknown>[] {
  if (!filePath || !existsSync(filePath)) return [];
  try {
    if (!statSync(filePath).isFile()) return [];
    const { text, truncated } = readBoundedUtf8(filePath, MAX_LIFECYCLE_READ_BYTES, true);
    const { records } = parseJsonlRecords(text, MAX_LIFECYCLE_READ_LINES, {
      dropPartialHead: truncated,
    });
    return records.filter(
      (rec) => !("kind" in rec && Object.keys(rec).length === 2 && rec.kind === "log"),
    );
  } catch {
    return [];
  }
}

function readRunRefId(event: Record<string, unknown>): string | null {
  const id = isPlainObject(event.runRef) ? event.runRef.id : null;
  return typeof id === "string" ? id : null;
}

function readSharedEventsForRun(
  runId: string,
  options: RunArtifactsOptions,
): readonly Record<string, unknown>[] {
  const readLifecycle = options.readLifecycleEvents ?? readLifecycleEventsFromFile;
  return [
    ...readLifecycle(options.lifecycleEventsPath),
    ...(options.getBufferedEvents?.() ?? []).map((envelope) => envelope.data),
  ].filter((ev) => readRunRefId(ev) === runId);
}

export function collectLifecycleEventsForRun(
  runId: string,
  runDir: string | null,
  options: RunArtifactsOptions,
  pregroupedEvents?: readonly Record<string, unknown>[],
): Record<string, unknown>[] {
  const localFile = runDir ? resolveContainedFile(runDir, "lifecycle-event.v1.jsonl") : null;
  const localEvents =
    localFile?.kind === "ok" ? readLifecycleEventsFromFile(localFile.realPath) : [];
  const sharedEvents = pregroupedEvents ?? readSharedEventsForRun(runId, options);
  const seenEventIds = new Set<string>();
  return [...localEvents, ...sharedEvents].filter(({ eventId }) => {
    if (typeof eventId !== "string" || !eventId) return true;
    if (seenEventIds.has(eventId)) return false;
    seenEventIds.add(eventId);
    return true;
  });
}

function readRunModel(record: Record<string, unknown> | null): string | null {
  if (!record) return null;
  return readModels(record)[0] ?? readModels({ model: record.model })[0] ?? null;
}

function firstString(...values: readonly unknown[]): string | null {
  return values.find((value) => typeof value === "string") ?? null;
}

function firstNumber(...values: readonly unknown[]): number | null {
  return values.find((value) => typeof value === "number") ?? null;
}

function firstObject(...values: readonly unknown[]): Record<string, unknown> | null {
  return values.find(isPlainObject) ?? null;
}

function readRunResult(runDir: string, maxBytes: number): Record<string, unknown> | null {
  const resultFile = resolveContainedFile(runDir, "run-result.v1.json");
  if (resultFile.kind !== "ok") return null;
  try {
    const parsed = JSON.parse(readBoundedUtf8(resultFile.realPath, maxBytes).text) as unknown;
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function buildRunSummary(
  runId: string,
  runDir: string | null,
  events: readonly Record<string, unknown>[],
  maxResultBytes = DEFAULT_MAX_RESULT_BYTES,
): RunSummary | null {
  const resultObj = runDir ? readRunResult(runDir, maxResultBytes) : null;
  const hasTranscript =
    runDir !== null && resolveContainedFile(runDir, "canonical-transcript.v1.jsonl").kind === "ok";
  if (!resultObj && !hasTranscript && events.length === 0) return null;

  const latestEvent = events.at(-1);
  const latestRunRef = firstObject(latestEvent?.runRef);
  const latestMeta = firstObject(latestEvent?.dispatchMetadata);
  const costObj = firstObject(resultObj?.cost);
  const metaCostObj = firstObject(latestMeta?.cost);
  const model = readRunModel(resultObj) ?? readRunModel(latestMeta);

  const resultProblems = extractHarnessProblems(resultObj);
  const eventProblems = extractHarnessProblems(latestEvent);
  const harnessProblems = mergeHarnessProblemLists(resultProblems.entries, eventProblems.entries);
  const hasProblems = resultProblems.count !== undefined || eventProblems.count !== undefined;
  const harnessProblemsCount = hasProblems
    ? Math.max(harnessProblems?.length ?? 0, resultProblems.count ?? 0, eventProblems.count ?? 0)
    : undefined;
  const discloseLimits = extractDiscloseLimits(resultObj) ?? extractDiscloseLimits(latestEvent);

  return {
    runId,
    repository: firstString(latestEvent?.repository),
    stage: firstString(resultObj?.stage, latestEvent?.stage),
    status: firstString(resultObj?.status, latestEvent?.status),
    harness: firstString(resultObj?.harness, latestMeta?.harness),
    model,
    recordedAt: firstString(resultObj?.recordedAt, latestEvent?.timestamp),
    durationMs: firstNumber(resultObj?.durationMs, latestMeta?.durationMs, latestMeta?.duration_ms),
    costUsd: firstNumber(
      costObj?.amountUsd,
      latestMeta?.costUsd,
      latestMeta?.cost_usd,
      metaCostObj?.amountUsd,
    ),
    hasResult: resultObj !== null,
    hasTranscript,
    eventCount: events.length,
    workItemRef: firstObject(
      resultObj?.workItemRef,
      latestEvent?.workItemRef,
    ) as unknown as WorkItemRef | null,
    changeRef: firstObject(
      resultObj?.changeRef,
      latestEvent?.changeRef,
    ) as unknown as ChangeRef | null,
    runUrl: firstString(latestRunRef?.url),
    deepLinks: Array.isArray(latestEvent?.deepLinks)
      ? (latestEvent.deepLinks as readonly DeepLinkRef[])
      : [],
    ...(harnessProblemsCount === undefined ? {} : { harnessProblemsCount }),
    ...(harnessProblems === undefined ? {} : { harnessProblems }),
    ...(discloseLimits === undefined ? {} : { discloseLimits }),
  };
}

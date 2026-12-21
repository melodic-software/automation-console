/**
 * Pure boundary parsers for `lifecycle-event` and `canonical-transcript` records
 * matching canonical v1 JSON schemas. Zero Node builtins, zero I/O.
 */

import { compactObject } from "../guards.ts";
import {
  CANONICAL_TRANSCRIPT_KINDS,
  HARNESS_IDS,
  LIFECYCLE_EVENT_STATUSES,
  LIFECYCLE_EVENT_TYPES,
  STOP_REASONS,
} from "./domain-values.ts";
import {
  failParse,
  isRecord,
  parseChangeRef,
  parseDeepLinks,
  parseRunRef,
  parseUsageCounts,
  parseWorkItemRef,
  reqEnum,
  reqInt,
  reqStr,
  TRACEPARENT_RE,
} from "./telemetry-record-helpers.ts";
import { parseAgentExecutionResult } from "./telemetry-run-result.ts";
import type { CanonicalTranscriptEvent, LifecycleEvent } from "./telemetry-types.ts";

export { parseAgentExecutionResult };

const ROLES = new Set(["system", "user", "assistant", "tool"]);

/** Validate and normalize a `lifecycle-event.v1.jsonl` record. */
export function parseLifecycleEvent(raw: unknown): LifecycleEvent {
  const b = "lifecycle-event";
  if (!isRecord(raw)) failParse(b, "payload", "expected object");
  if (raw.schemaVersion !== 1) failParse(b, "schemaVersion", "expected 1");
  const traceparent = reqStr(raw, "traceparent", b);
  if (!TRACEPARENT_RE.test(traceparent)) {
    failParse(b, "traceparent", "expected W3C traceparent");
  }
  if (!isRecord(raw.dispatchMetadata)) {
    failParse(b, "dispatchMetadata", "expected object");
  }
  let humanActionRequired: LifecycleEvent["humanActionRequired"];
  if (raw.humanActionRequired !== undefined) {
    if (!isRecord(raw.humanActionRequired)) {
      failParse(b, "humanActionRequired", "expected object");
    }
    const tier = raw.humanActionRequired.tier;
    if (tier !== 2 && tier !== 3) {
      failParse(b, "humanActionRequired.tier", "expected 2 or 3");
    }
    humanActionRequired = Object.freeze({
      tier,
      kind: reqStr(raw.humanActionRequired, "kind", b),
      summary: reqStr(raw.humanActionRequired, "summary", b),
      ...(Array.isArray(raw.humanActionRequired.options)
        ? {
            options: Object.freeze(
              raw.humanActionRequired.options.filter(
                (o): o is string => typeof o === "string" && o.length > 0,
              ),
            ),
          }
        : {}),
      deepLinks: parseDeepLinks(
        raw.humanActionRequired.deepLinks,
        b,
        "humanActionRequired.deepLinks",
      ),
    });
  }
  return Object.freeze({
    schemaVersion: 1 as const,
    eventId: reqStr(raw, "eventId", b),
    eventType: reqEnum(raw.eventType, LIFECYCLE_EVENT_TYPES, b, "eventType"),
    timestamp: reqStr(raw, "timestamp", b),
    traceparent,
    repository: reqStr(raw, "repository", b),
    stage: reqStr(raw, "stage", b),
    status: reqEnum(raw.status, LIFECYCLE_EVENT_STATUSES, b, "status"),
    ...(raw.workItemRef === undefined ? {} : { workItemRef: parseWorkItemRef(raw.workItemRef, b) }),
    ...(raw.changeRef === undefined ? {} : { changeRef: parseChangeRef(raw.changeRef, b) }),
    runRef: parseRunRef(raw.runRef, b),
    ...(humanActionRequired === undefined ? {} : { humanActionRequired }),
    deepLinks: parseDeepLinks(raw.deepLinks, b, "deepLinks"),
    dispatchMetadata: Object.freeze({ ...raw.dispatchMetadata }),
  });
}

function parseTranscriptError(raw: unknown, boundary: string): CanonicalTranscriptEvent["error"] {
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) failParse(boundary, "error", "expected object");
  if (raw.code !== undefined && typeof raw.code !== "string") {
    failParse(boundary, "error.code", "expected string");
  }
  if (
    raw.status !== undefined &&
    (typeof raw.status !== "number" || !Number.isInteger(raw.status))
  ) {
    failParse(boundary, "error.status", "expected integer");
  }
  if (raw.message !== undefined && typeof raw.message !== "string") {
    failParse(boundary, "error.message", "expected string");
  }
  return Object.freeze({
    ...(raw.code === undefined ? {} : { code: raw.code }),
    ...(raw.status === undefined ? {} : { status: raw.status }),
    ...(raw.message === undefined ? {} : { message: raw.message }),
  });
}

function parseTranscriptRateLimit(
  raw: unknown,
  boundary: string,
): CanonicalTranscriptEvent["rateLimit"] {
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) failParse(boundary, "rateLimit", "expected object");
  return Object.freeze({
    window: reqStr(raw, "window", boundary),
    status: reqStr(raw, "status", boundary),
    ...(raw.utilization === undefined
      ? {}
      : { utilization: raw.utilization === null ? null : Number(raw.utilization) }),
    ...(raw.resetsAt === undefined
      ? {}
      : { resetsAt: raw.resetsAt === null ? null : String(raw.resetsAt) }),
  });
}

function readOptionalNullableNumber(raw: unknown): number | null | undefined {
  if (raw === undefined) return undefined;
  return raw === null ? null : Number(raw);
}

function readOptionalTranscriptFields(raw: Record<string, unknown>) {
  return compactObject({
    role: raw.role as CanonicalTranscriptEvent["role"] | undefined,
    turn: typeof raw.turn === "number" ? raw.turn : undefined,
    messageId: typeof raw.messageId === "string" ? raw.messageId : undefined,
    parentToolUseId:
      raw.parentToolUseId === undefined
        ? undefined
        : raw.parentToolUseId === null
          ? null
          : String(raw.parentToolUseId),
    model: typeof raw.model === "string" ? raw.model : undefined,
    toolName: typeof raw.toolName === "string" ? raw.toolName : undefined,
    toolUseId: typeof raw.toolUseId === "string" ? raw.toolUseId : undefined,
    text: typeof raw.text === "string" ? raw.text : undefined,
    isError: typeof raw.isError === "boolean" ? raw.isError : undefined,
    costUsd: readOptionalNullableNumber(raw.costUsd),
    durationMs: readOptionalNullableNumber(raw.durationMs),
  });
}

/** Validate and normalize a `canonical-transcript.v1.jsonl` event record. */
export function parseCanonicalTranscriptEvent(raw: unknown): CanonicalTranscriptEvent {
  const b = "canonical-transcript";
  if (!isRecord(raw)) failParse(b, "payload", "expected object");
  if (raw.schemaVersion !== 1) failParse(b, "schemaVersion", "expected 1");
  if (raw.role !== undefined && (typeof raw.role !== "string" || !ROLES.has(raw.role))) {
    failParse(b, "role", "invalid transcript role");
  }
  const usage = raw.usage === undefined ? undefined : parseUsageCounts(raw.usage, b);
  const stopReason =
    raw.stopReason === undefined
      ? undefined
      : reqEnum(raw.stopReason, STOP_REASONS, b, "stopReason");
  const error = parseTranscriptError(raw.error, b);
  const rateLimit = parseTranscriptRateLimit(raw.rateLimit, b);
  return Object.freeze({
    schemaVersion: 1 as const,
    sequence: reqInt(raw, "sequence", b, 0),
    timestamp: reqStr(raw, "timestamp", b),
    kind: reqEnum(raw.kind, CANONICAL_TRANSCRIPT_KINDS, b, "kind"),
    harness: reqEnum(raw.harness, HARNESS_IDS, b, "harness"),
    ...readOptionalTranscriptFields(raw),
    ...compactObject({ error, stopReason, usage, rateLimit }),
  });
}

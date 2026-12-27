import { parseTraceparent } from "#automation-config/trace-context";

import { compactObject, isPlainObject } from "../guards.ts";
import {
  CANONICAL_TRANSCRIPT_KINDS,
  HARNESS_IDS,
  LIFECYCLE_EVENT_STATUSES,
  LIFECYCLE_EVENT_TYPES,
  STOP_REASONS,
} from "./domain-values.ts";
import {
  failParse,
  optEnum,
  optNullableNumber,
  optNullableString,
  optParsed,
  optString,
  parseChangeRef,
  parseDeepLinks,
  parseRunRef,
  parseUsageCounts,
  parseWorkItemRef,
  reqEnum,
  reqInt,
  reqStr,
} from "./telemetry-record-helpers.ts";
import type { CanonicalTranscriptEvent, LifecycleEvent } from "./telemetry-types.ts";

const ROLES = new Set(["system", "user", "assistant", "tool"]);

export function parseLifecycleEvent(raw: unknown): LifecycleEvent {
  const b = "lifecycle-event";
  if (!isPlainObject(raw)) failParse(b, "payload", "expected object");
  if (raw.schemaVersion !== 1) failParse(b, "schemaVersion", "expected 1");
  const traceparent = reqStr(raw, "traceparent", b);
  if (parseTraceparent(traceparent)?.traceparent !== traceparent) {
    failParse(b, "traceparent", "expected W3C traceparent");
  }
  if (!isPlainObject(raw.dispatchMetadata)) {
    failParse(b, "dispatchMetadata", "expected object");
  }
  let humanActionRequired: LifecycleEvent["humanActionRequired"];
  if (raw.humanActionRequired !== undefined) {
    if (!isPlainObject(raw.humanActionRequired)) {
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
    ...compactObject({
      workItemRef: optParsed(raw.workItemRef, parseWorkItemRef, b),
      changeRef: optParsed(raw.changeRef, parseChangeRef, b),
    }),
    runRef: parseRunRef(raw.runRef, b),
    ...compactObject({ humanActionRequired }),
    deepLinks: parseDeepLinks(raw.deepLinks, b, "deepLinks"),
    dispatchMetadata: Object.freeze({ ...raw.dispatchMetadata }),
  });
}

function parseTranscriptError(raw: unknown, boundary: string): CanonicalTranscriptEvent["error"] {
  if (raw === undefined) return undefined;
  if (!isPlainObject(raw)) failParse(boundary, "error", "expected object");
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
  return Object.freeze(compactObject({ code: raw.code, status: raw.status, message: raw.message }));
}

function parseTranscriptRateLimit(
  raw: unknown,
  boundary: string,
): CanonicalTranscriptEvent["rateLimit"] {
  if (raw === undefined) return undefined;
  if (!isPlainObject(raw)) failParse(boundary, "rateLimit", "expected object");
  return Object.freeze({
    window: reqStr(raw, "window", boundary),
    status: reqStr(raw, "status", boundary),
    ...compactObject({
      utilization: optNullableNumber(raw.utilization, boundary, "rateLimit.utilization"),
      resetsAt: optNullableString(raw.resetsAt),
    }),
  });
}

function readOptionalTranscriptFields(raw: Record<string, unknown>, boundary: string) {
  return compactObject({
    role: raw.role as CanonicalTranscriptEvent["role"] | undefined,
    turn: typeof raw.turn === "number" ? raw.turn : undefined,
    messageId: optString(raw.messageId),
    parentToolUseId: optNullableString(raw.parentToolUseId),
    model: optString(raw.model),
    toolName: optString(raw.toolName),
    toolUseId: optString(raw.toolUseId),
    text: optString(raw.text),
    isError: typeof raw.isError === "boolean" ? raw.isError : undefined,
    costUsd: optNullableNumber(raw.costUsd, boundary, "costUsd"),
    durationMs: optNullableNumber(raw.durationMs, boundary, "durationMs"),
  });
}

export function parseCanonicalTranscriptEvent(raw: unknown): CanonicalTranscriptEvent {
  const b = "canonical-transcript";
  if (!isPlainObject(raw)) failParse(b, "payload", "expected object");
  if (raw.schemaVersion !== 1) failParse(b, "schemaVersion", "expected 1");
  if (raw.role !== undefined && (typeof raw.role !== "string" || !ROLES.has(raw.role))) {
    failParse(b, "role", "invalid transcript role");
  }
  const usage = optParsed(raw.usage, parseUsageCounts, b);
  const stopReason = optEnum(raw.stopReason, STOP_REASONS, b, "stopReason");
  const error = parseTranscriptError(raw.error, b);
  const rateLimit = parseTranscriptRateLimit(raw.rateLimit, b);
  return Object.freeze({
    schemaVersion: 1 as const,
    sequence: reqInt(raw, "sequence", b, 0),
    timestamp: reqStr(raw, "timestamp", b),
    kind: reqEnum(raw.kind, CANONICAL_TRANSCRIPT_KINDS, b, "kind"),
    harness: reqEnum(raw.harness, HARNESS_IDS, b, "harness"),
    ...readOptionalTranscriptFields(raw, b),
    ...compactObject({ error, stopReason, usage, rateLimit }),
  });
}

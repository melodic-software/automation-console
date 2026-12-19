/**
 * Pure OTLP `resourceSpans` attribute parsing and `lane-outcome` candidate extraction.
 * Zero Node builtins, zero I/O.
 */

import { sanitizeCredentialToken } from "./kpi-types.ts";
import {
  asObj,
  inferSpendCategory,
  normalizeOutcomeToken,
  readTrimmedStr,
} from "./telemetry-schema-records.ts";

const NANOS_PER_MS = 1_000_000n;
const MAX_ECMA_TIME_MS = 8.64e15;
const OTLP_ERROR_STATUS_CODE = 2;
const PLACEHOLDER_TOKENS = new Set(["unknown", "redacted", "none", "n/a", "run-unknown"]);

type OtlpAttrValue = string | number | boolean;

export interface OtlpSpanOutcomeCandidate {
  readonly record: Record<string, unknown>;
  readonly hasTelemetryMetrics: boolean;
  readonly hasAnyGenAiUsage: boolean;
  readonly isSyntheticFallback: boolean;
}

function parseUnixNanoMs(raw: unknown): number | null {
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw < 0) return null;
    const ms = Math.floor(raw / 1e6);
    return Math.abs(ms) <= MAX_ECMA_TIME_MS ? ms : null;
  }
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!/^\d{1,25}$/u.test(trimmed)) return null;
  try {
    const ms = Number(BigInt(trimmed) / NANOS_PER_MS);
    return Number.isFinite(ms) && Math.abs(ms) <= MAX_ECMA_TIME_MS ? ms : null;
  } catch {
    return null;
  }
}

function readOtlpAttrMap(attrs: unknown): Map<string, OtlpAttrValue> {
  const out = new Map<string, OtlpAttrValue>();
  if (!Array.isArray(attrs)) return out;
  for (const entry of attrs) {
    const rec = asObj(entry);
    if (!rec || typeof rec.key !== "string" || rec.key === "") continue;
    const val = asObj(rec.value);
    if (!val) continue;
    if (typeof val.stringValue === "string") out.set(rec.key, val.stringValue);
    else if (typeof val.intValue === "number" || typeof val.intValue === "string") {
      out.set(rec.key, val.intValue);
    } else if (typeof val.doubleValue === "number" || typeof val.doubleValue === "string") {
      out.set(rec.key, val.doubleValue);
    } else if (typeof val.boolValue === "boolean") {
      out.set(rec.key, val.boolValue);
    }
  }
  return out;
}

function readAttrStr(
  map: ReadonlyMap<string, OtlpAttrValue>,
  ...keys: string[]
): string | undefined {
  for (const key of keys) {
    const val = map.get(key);
    if (val === undefined) continue;
    const text = String(val).trim();
    if (text !== "") return text;
  }
  return undefined;
}

function readNonPlaceholderStr(
  map: ReadonlyMap<string, OtlpAttrValue>,
  ...keys: string[]
): string | undefined {
  for (const key of keys) {
    const val = readAttrStr(map, key);
    if (val !== undefined && !PLACEHOLDER_TOKENS.has(val.toLowerCase())) return val;
  }
  return undefined;
}

function readAttrNonNegNum(
  map: ReadonlyMap<string, OtlpAttrValue>,
  ...keys: string[]
): number | undefined {
  for (const key of keys) {
    const val = map.get(key);
    if (typeof val === "number" && Number.isFinite(val) && val >= 0) return val;
    if (typeof val === "string") {
      const trimmed = val.trim();
      if (trimmed !== "") {
        const parsed = Number(trimmed);
        if (Number.isFinite(parsed) && parsed >= 0) return parsed;
      }
    }
  }
  return undefined;
}

function readAttrPositiveInt(
  map: ReadonlyMap<string, OtlpAttrValue>,
  ...keys: string[]
): number | undefined {
  const num = readAttrNonNegNum(map, ...keys);
  return num !== undefined && num >= 1 ? Math.floor(num) : undefined;
}

function readAttrBool(
  map: ReadonlyMap<string, OtlpAttrValue>,
  ...keys: string[]
): boolean | undefined {
  for (const key of keys) {
    const val = map.get(key);
    if (typeof val === "boolean") return val;
    if (typeof val === "string") {
      const lower = val.trim().toLowerCase();
      if (lower === "true") return true;
      if (lower === "false") return false;
    }
  }
  return undefined;
}

function buildCandidateFromSpan(
  sp: Record<string, unknown>,
  resAttrs: ReadonlyMap<string, OtlpAttrValue>,
): OtlpSpanOutcomeCandidate {
  const attrs = readOtlpAttrMap(sp.attributes);
  const traceId = readTrimmedStr(sp.traceId);
  const spanId = readTrimmedStr(sp.spanId);
  const parentSpanId = readTrimmedStr(sp.parentSpanId);
  const repository =
    readNonPlaceholderStr(attrs, "automation.repository", "vcs.repository.name") ??
    readNonPlaceholderStr(resAttrs, "automation.repository", "vcs.repository.name");
  const runId = readNonPlaceholderStr(attrs, "automation.run_id", "cicd.pipeline.run.id");
  const runAttempt = readAttrPositiveInt(
    attrs,
    "automation.run_attempt",
    "automation.run.attempt",
    "cicd.pipeline.run.attempt",
  );
  const rawStage = readAttrStr(attrs, "automation.stage", "cicd.pipeline.stage");
  const lane =
    readAttrStr(attrs, "automation.lane", "automation.capability", "cicd.pipeline.task.name") ??
    rawStage ??
    "unknown";
  const stage = rawStage ?? lane;
  const legId = readAttrStr(attrs, "automation.leg_id");
  const shardId = readAttrStr(attrs, "automation.shard_id", "automation.partition_id");
  const entityKind = readAttrStr(attrs, "automation.entity.kind");
  const entityId = readAttrStr(attrs, "automation.entity.id");

  const input = readAttrNonNegNum(attrs, "gen_ai.usage.input_tokens");
  const output = readAttrNonNegNum(attrs, "gen_ai.usage.output_tokens");
  const cacheRead = readAttrNonNegNum(attrs, "gen_ai.usage.cache_read_input_tokens");
  const cacheCreation = readAttrNonNegNum(attrs, "gen_ai.usage.cache_creation_input_tokens");
  const hasAnyGenAiUsage =
    input !== undefined ||
    output !== undefined ||
    cacheRead !== undefined ||
    cacheCreation !== undefined;
  const hasPositiveTokens =
    (input ?? 0) > 0 || (output ?? 0) > 0 || (cacheRead ?? 0) > 0 || (cacheCreation ?? 0) > 0;
  const usage = hasAnyGenAiUsage
    ? Object.freeze({
        input: input ?? 0,
        output: output ?? 0,
        cacheRead: cacheRead ?? 0,
        ...(cacheCreation === undefined ? {} : { cacheCreation }),
      })
    : undefined;

  const costUsd = readAttrNonNegNum(attrs, "automation.cost_usd", "gen_ai.usage.cost_usd");
  const turns = readAttrNonNegNum(attrs, "automation.turns_used");
  const maxTurns = readAttrNonNegNum(attrs, "automation.max_turns");
  const rawModel = readAttrStr(attrs, "gen_ai.request.model", "gen_ai.response.model");
  const cleanModel = readNonPlaceholderStr(attrs, "gen_ai.request.model", "gen_ai.response.model");
  const models = cleanModel ? Object.freeze([cleanModel]) : undefined;
  const rawCred = readNonPlaceholderStr(
    attrs,
    "automation.credential_ref",
    "automation.credential",
  );
  const credential = rawCred ? (sanitizeCredentialToken(rawCred) ?? undefined) : undefined;

  const rawStatus = readAttrStr(attrs, "automation.status", "cicd.pipeline.task.run.result");
  const spStatus = asObj(sp.status);
  const outcome = rawStatus
    ? normalizeOutcomeToken(rawStatus)
    : spStatus?.code === OTLP_ERROR_STATUS_CODE
      ? "failure"
      : "success";
  const stopReason = readAttrStr(attrs, "automation.stop_reason");
  const failureClass = readAttrStr(attrs, "automation.failure_class");
  const handoff = readAttrBool(attrs, "automation.handoff");
  const handoffReason = readAttrStr(attrs, "automation.handoff_reason");
  const fallbackReason = readAttrStr(attrs, "automation.fallback_reason");

  const startMs = parseUnixNanoMs(sp.startTimeUnixNano);
  const endMs = parseUnixNanoMs(sp.endTimeUnixNano);
  const spanDurationMs =
    startMs !== null && endMs !== null && endMs >= startMs ? endMs - startMs : undefined;
  const durationMs = readAttrNonNegNum(attrs, "automation.duration_ms") ?? spanDurationMs;
  const recordedAt = endMs !== null && Number.isFinite(endMs) ? new Date(endMs).toISOString() : "";

  const explicitCategory = readAttrStr(attrs, "automation.spend_category");
  const spendCategory =
    explicitCategory === "automation" ||
    explicitCategory === "evals" ||
    explicitCategory === "maintenance"
      ? explicitCategory
      : inferSpendCategory({}, lane);

  const hasTelemetryMetrics =
    hasPositiveTokens ||
    (costUsd !== undefined && costUsd > 0) ||
    (turns !== undefined && turns > 0) ||
    (maxTurns !== undefined && maxTurns > 0) ||
    models !== undefined ||
    credential !== undefined;
  const isSyntheticFallback =
    !hasTelemetryMetrics &&
    rawModel !== undefined &&
    PLACEHOLDER_TOKENS.has(rawModel.toLowerCase());

  const record: Record<string, unknown> = Object.freeze({
    schemaVersion: 1 as const,
    kind: "lane-outcome",
    ...(repository ? { repository } : {}),
    ...(runId ? { runId } : {}),
    ...(runAttempt === undefined ? {} : { runAttempt }),
    ...(traceId ? { traceId } : {}),
    ...(spanId ? { spanId } : {}),
    ...(parentSpanId ? { parentSpanId } : {}),
    lane,
    stage,
    outcome,
    ...(outcome === "skip" ? { skipped: true } : {}),
    ...(legId ? { legId } : {}),
    ...(shardId ? { shardId } : {}),
    ...(credential ? { credential } : {}),
    ...(failureClass ? { failureClass } : {}),
    ...(stopReason ? { stopReason } : {}),
    ...(handoff === undefined ? {} : { handoff }),
    ...(handoffReason ? { handoffReason } : {}),
    ...(fallbackReason ? { fallbackReason } : {}),
    ...(durationMs === undefined ? {} : { durationMs }),
    ...(turns === undefined ? {} : { turns }),
    ...(maxTurns === undefined ? {} : { maxTurns }),
    ...(models ? { models } : {}),
    ...(costUsd === undefined ? {} : { costUsd }),
    ...(entityKind ? { entityKind } : {}),
    ...(entityId ? { entityId } : {}),
    ...(spendCategory ? { spendCategory } : {}),
    ...(usage ? { usage } : {}),
    ...(recordedAt ? { recordedAt } : {}),
  });

  return { record, hasTelemetryMetrics, hasAnyGenAiUsage, isSyntheticFallback };
}

/**
 * Extract normalized `lane-outcome` candidates from an OTLP `resourceSpans` payload.
 */
export function extractOtlpSpanOutcomes(
  rec: Record<string, unknown>,
): readonly OtlpSpanOutcomeCandidate[] {
  if (!Array.isArray(rec.resourceSpans)) return [];
  const out: OtlpSpanOutcomeCandidate[] = [];
  for (const rsEntry of rec.resourceSpans) {
    const rs = asObj(rsEntry);
    if (!rs || !Array.isArray(rs.scopeSpans)) continue;
    const resAttrs = readOtlpAttrMap(asObj(rs.resource)?.attributes);
    for (const ssEntry of rs.scopeSpans) {
      const ss = asObj(ssEntry);
      if (!ss || !Array.isArray(ss.spans)) continue;
      for (const spEntry of ss.spans) {
        const sp = asObj(spEntry);
        if (!sp) continue;
        out.push(buildCandidateFromSpan(sp, resAttrs));
      }
    }
  }
  return out;
}

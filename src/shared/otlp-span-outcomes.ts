/**
 * Pure OTLP `resourceSpans` attribute parsing and `lane-outcome` candidate extraction.
 * Zero Node builtins, zero I/O.
 */

import { sanitizeCredentialToken } from "./kpi-types.ts";
import { sanitizeEntityPair } from "./telemetry-entity.ts";
import {
  asObj,
  freezeCompactRecord,
  inferSpendCategory,
  normalizeOutcomeToken,
  readTrimmedStr,
} from "./telemetry-schema-records.ts";

const NANOS_PER_MS = 1_000_000n;
const MAX_ECMA_TIME_MS = 8.64e15;
export const OTLP_ERROR_STATUS_CODE = 2;
const PLACEHOLDER_TOKENS = new Set(["unknown", "redacted", "none", "n/a", "run-unknown"]);

type OtlpAttrValue = string | number | boolean;

export interface OtlpSpanOutcomeCandidate {
  readonly record: Record<string, unknown>;
  readonly hasTelemetryMetrics: boolean;
  readonly hasAnyGenAiUsage: boolean;
  readonly isSyntheticFallback: boolean;
}

export function parseUnixNanoMs(raw: unknown): number | null {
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

function readOtlpAttrValue(raw: unknown): OtlpAttrValue | undefined {
  const val = asObj(raw);
  if (!val) return undefined;
  if (typeof val.stringValue === "string") return val.stringValue;
  if (typeof val.intValue === "number" || typeof val.intValue === "string") return val.intValue;
  if (typeof val.doubleValue === "number" || typeof val.doubleValue === "string") {
    return val.doubleValue;
  }
  return typeof val.boolValue === "boolean" ? val.boolValue : undefined;
}

function readOtlpAttrMap(attrs: unknown): Map<string, OtlpAttrValue> {
  const out = new Map<string, OtlpAttrValue>();
  if (!Array.isArray(attrs)) return out;
  for (const entry of attrs) {
    const rec = asObj(entry);
    if (!rec || typeof rec.key !== "string" || rec.key === "") continue;
    const value = readOtlpAttrValue(rec.value);
    if (value !== undefined) out.set(rec.key, value);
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

function extractSpanUsage(attrs: ReadonlyMap<string, OtlpAttrValue>): {
  readonly usage: Record<string, number> | undefined;
  readonly hasAnyGenAiUsage: boolean;
  readonly hasPositiveTokens: boolean;
} {
  const input = readAttrNonNegNum(attrs, "gen_ai.usage.input_tokens");
  const output = readAttrNonNegNum(attrs, "gen_ai.usage.output_tokens");
  const cacheRead = readAttrNonNegNum(attrs, "gen_ai.usage.cache_read_input_tokens");
  const cacheCreation = readAttrNonNegNum(attrs, "gen_ai.usage.cache_creation_input_tokens");
  const reasoning = readAttrNonNegNum(
    attrs,
    "gen_ai.usage.reasoning_tokens",
    "automation.reasoning_tokens",
  );
  const hasAnyGenAiUsage =
    input !== undefined ||
    output !== undefined ||
    cacheRead !== undefined ||
    cacheCreation !== undefined ||
    reasoning !== undefined;
  const hasPositiveTokens =
    (input ?? 0) > 0 ||
    (output ?? 0) > 0 ||
    (cacheRead ?? 0) > 0 ||
    (cacheCreation ?? 0) > 0 ||
    (reasoning ?? 0) > 0;
  const usage = hasAnyGenAiUsage
    ? (freezeCompactRecord({
        input: input ?? 0,
        output: output ?? 0,
        cacheRead: cacheRead ?? 0,
        cacheCreation,
        reasoning,
      }) as Record<string, number>)
    : undefined;
  return { usage, hasAnyGenAiUsage, hasPositiveTokens };
}

function resolveSpanOutcome(
  sp: Record<string, unknown>,
  attrs: ReadonlyMap<string, OtlpAttrValue>,
): "success" | "failure" | "timeout" | "skip" | "cancellation" | "hold" {
  const rawStatus = readAttrStr(attrs, "automation.status", "cicd.pipeline.task.run.result");
  if (rawStatus) return normalizeOutcomeToken(rawStatus);
  return asObj(sp.status)?.code === OTLP_ERROR_STATUS_CODE ? "failure" : "success";
}

function resolveSpanTiming(
  sp: Record<string, unknown>,
  attrs: ReadonlyMap<string, OtlpAttrValue>,
): { readonly durationMs: number | undefined; readonly recordedAt: string | undefined } {
  const startMs = parseUnixNanoMs(sp.startTimeUnixNano);
  const endMs = parseUnixNanoMs(sp.endTimeUnixNano);
  const spanDurationMs =
    startMs !== null && endMs !== null && endMs >= startMs ? endMs - startMs : undefined;
  const attrDurationMs = readAttrNonNegNum(attrs, "automation.duration_ms");
  const durationMs =
    attrDurationMs !== undefined && attrDurationMs > 0
      ? attrDurationMs
      : spanDurationMs !== undefined && spanDurationMs > 0
        ? spanDurationMs
        : (attrDurationMs ?? spanDurationMs);
  const recordedAt =
    endMs !== null && Number.isFinite(endMs) ? new Date(endMs).toISOString() : undefined;
  return { durationMs, recordedAt };
}

function resolveSpanSpendCategory(
  attrs: ReadonlyMap<string, OtlpAttrValue>,
  lane: string,
): "automation" | "evals" | "maintenance" | undefined {
  const explicit = readAttrStr(attrs, "automation.spend_category");
  if (explicit === "automation" || explicit === "evals" || explicit === "maintenance") {
    return explicit;
  }
  return inferSpendCategory({}, lane);
}

function hasPositiveValue(value: number | undefined): boolean {
  return value !== undefined && value > 0;
}

function buildCandidateFromSpan(
  sp: Record<string, unknown>,
  resAttrs: ReadonlyMap<string, OtlpAttrValue>,
): OtlpSpanOutcomeCandidate {
  const attrs = readOtlpAttrMap(sp.attributes);
  const rawStage = readAttrStr(attrs, "automation.stage", "cicd.pipeline.stage");
  const lane =
    readAttrStr(attrs, "automation.lane", "automation.capability", "cicd.pipeline.task.name") ??
    rawStage ??
    "unknown";
  const stage = rawStage ?? lane;
  const { usage, hasAnyGenAiUsage, hasPositiveTokens } = extractSpanUsage(attrs);
  const costUsd = readAttrNonNegNum(attrs, "automation.cost_usd", "gen_ai.usage.cost_usd");
  const turns = readAttrNonNegNum(attrs, "automation.turns_used");
  const maxTurns = readAttrNonNegNum(attrs, "automation.max_turns");
  const rawModel = readAttrStr(attrs, "gen_ai.response.model", "gen_ai.request.model");
  const cleanModel = readNonPlaceholderStr(attrs, "gen_ai.response.model", "gen_ai.request.model");
  const models = cleanModel ? Object.freeze([cleanModel]) : undefined;
  const rawCred = readNonPlaceholderStr(
    attrs,
    "automation.credential_ref",
    "automation.credential",
  );
  const credential = rawCred ? sanitizeCredentialToken(rawCred) || undefined : undefined;
  const credentialKind = readAttrStr(attrs, "automation.credential_kind")?.toLowerCase();
  const harness = readAttrStr(attrs, "automation.harness");
  const syntheticAttr = readAttrBool(attrs, "automation.synthetic");
  const fallbackReason = readAttrStr(attrs, "automation.fallback_reason");
  const outcome = resolveSpanOutcome(sp, attrs);
  const { durationMs, recordedAt } = resolveSpanTiming(sp, attrs);

  const hasTelemetryMetrics =
    hasPositiveTokens ||
    hasPositiveValue(costUsd) ||
    hasPositiveValue(turns) ||
    hasPositiveValue(maxTurns) ||
    models !== undefined ||
    credential !== undefined;
  const isSyntheticFallback =
    Boolean(syntheticAttr) ||
    (!hasTelemetryMetrics &&
      rawModel !== undefined &&
      PLACEHOLDER_TOKENS.has(rawModel.toLowerCase()));

  const runId = readNonPlaceholderStr(attrs, "automation.run_id", "cicd.pipeline.run.id");
  const entity = sanitizeEntityPair(
    readAttrStr(attrs, "automation.entity.kind"),
    readAttrStr(attrs, "automation.entity.id"),
    runId,
  );
  const record = freezeCompactRecord({
    schemaVersion: 1 as const,
    kind: "lane-outcome",
    repository:
      readNonPlaceholderStr(attrs, "automation.repository", "vcs.repository.name") ??
      readNonPlaceholderStr(resAttrs, "automation.repository", "vcs.repository.name"),
    runId,
    runAttempt: readAttrPositiveInt(
      attrs,
      "automation.run_attempt",
      "automation.run.attempt",
      "cicd.pipeline.run.attempt",
    ),
    traceId: readTrimmedStr(sp.traceId),
    spanId: readTrimmedStr(sp.spanId),
    parentSpanId: readTrimmedStr(sp.parentSpanId),
    lane,
    stage,
    harness,
    synthetic: syntheticAttr ? true : undefined,
    outcome,
    skipped: outcome === "skip" ? true : undefined,
    legId: readAttrStr(attrs, "automation.leg_id"),
    shardId: readAttrStr(attrs, "automation.shard_id", "automation.partition_id"),
    credential,
    credentialKind,
    failureClass: readAttrStr(attrs, "automation.failure_class"),
    stopReason: readAttrStr(attrs, "automation.stop_reason"),
    handoff: readAttrBool(attrs, "automation.handoff"),
    handoffReason: readAttrStr(attrs, "automation.handoff_reason") ?? fallbackReason,
    fallbackReason,
    durationMs,
    turns,
    maxTurns,
    models,
    costUsd,
    costSource:
      readAttrStr(attrs, "automation.cost_source", "gen_ai.usage.cost_source") ??
      (credentialKind === "oauth-token" ? "subscription-included" : undefined),
    entityKind: entity.entityKind,
    entityId: entity.entityId,
    headSha: readAttrStr(attrs, "automation.head_sha", "vcs.change.head_sha"),
    spendCategory: resolveSpanSpendCategory(attrs, lane),
    usage,
    recordedAt,
  });

  return { record, hasTelemetryMetrics, hasAnyGenAiUsage, isSyntheticFallback };
}

function collectSpansFromScope(
  scopeEntry: unknown,
  resAttrs: ReadonlyMap<string, OtlpAttrValue>,
  out: OtlpSpanOutcomeCandidate[],
): void {
  const spans = asObj(scopeEntry)?.spans;
  if (!Array.isArray(spans)) return;
  for (const spEntry of spans) {
    const sp = asObj(spEntry);
    if (sp) out.push(buildCandidateFromSpan(sp, resAttrs));
  }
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
      collectSpansFromScope(ssEntry, resAttrs, out);
    }
  }
  return out;
}

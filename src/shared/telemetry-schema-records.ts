/**
 * Normalizers for canonical `run-result` and `lifecycle-event` records
 * into console `lane-outcome` telemetry objects.
 * Zero Node builtins, zero I/O.
 */

import { extractDiscloseLimits, extractHarnessProblems } from "./harness-problems.ts";
import { sanitizeCredentialToken } from "./kpi-types.ts";
import { resolveSpendCategory } from "./taxonomy-resolver.ts";
import { resolveEntityFromRefs } from "./telemetry-entity.ts";
import {
  asObj,
  buildCompactRecord,
  freezeCompactRecord,
  readNonNegNum,
  readTrimmedStr,
  readUsageFromSources,
} from "./telemetry-usage.ts";

export {
  asObj,
  buildCompactRecord,
  freezeCompactRecord,
  readNonNegNum,
  readTrimmedStr,
  readUsageFromSources,
};

const TERMINAL_LIFECYCLE_TOKENS = new Set([
  "pass",
  "passed",
  "success",
  "ok",
  "completed",
  "fail",
  "failed",
  "error",
  "errored",
  "failure",
  "handed-off",
  "hold",
  "timeout",
  "timed_out",
  "skip",
  "skipped",
  "cancelled",
  "cancellation",
  "canceled",
]);

const TRACEPARENT_HEX_PATTERN = /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/iu;

export function normalizeOutcomeToken(
  raw: "success" | "failure" | "timeout" | "skip" | "skipped" | "cancellation" | "cancelled",
): "success" | "failure" | "timeout" | "skip" | "cancellation";
export function normalizeOutcomeToken(
  raw: unknown,
): "success" | "failure" | "timeout" | "skip" | "cancellation" | "hold";
export function normalizeOutcomeToken(
  raw: unknown,
): "success" | "failure" | "timeout" | "skip" | "cancellation" | "hold" {
  const norm = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (
    norm === "pass" ||
    norm === "passed" ||
    norm === "success" ||
    norm === "ok" ||
    norm === "completed"
  ) {
    return "success";
  }
  if (norm === "skip" || norm === "skipped") return "skip";
  if (norm === "hold") return "hold";
  if (norm === "cancelled" || norm === "cancellation" || norm === "canceled") {
    return "cancellation";
  }
  if (norm === "timeout" || norm === "timed_out") return "timeout";
  return "failure";
}

function parseTraceIds(traceparent: unknown): {
  readonly traceId?: string | undefined;
  readonly spanId?: string | undefined;
} {
  if (typeof traceparent !== "string") return {};
  const match = TRACEPARENT_HEX_PATTERN.exec(traceparent.trim().toLowerCase());
  if (!match) return {};
  return { traceId: match[2], spanId: match[3] };
}

export function normalizeCredentialField(rec: Record<string, unknown>): string | undefined {
  const raw = rec.credential;
  if (typeof raw === "string") {
    return sanitizeCredentialToken(raw) ?? undefined;
  }
  const obj = asObj(raw);
  if (obj) {
    return (
      sanitizeCredentialToken(obj.secret) ??
      sanitizeCredentialToken(obj.role) ??
      sanitizeCredentialToken(obj.kind) ??
      undefined
    );
  }
  return (
    sanitizeCredentialToken(rec.credentialSecretName) ??
    sanitizeCredentialToken(rec.credential_secret_name) ??
    sanitizeCredentialToken(rec.credentialRef) ??
    undefined
  );
}

export function normalizeCredentialKindField(rec: Record<string, unknown>): string | undefined {
  const obj = asObj(rec.credential);
  return readTrimmedStr(rec.credentialKind, rec.credential_kind, obj?.kind)?.toLowerCase();
}

export function normalizeModelsField(rec: Record<string, unknown>): readonly string[] | undefined {
  const seen = new Set<string>();
  const source = Array.isArray(rec.models)
    ? rec.models
    : Array.isArray(rec.modelsUsed)
      ? rec.modelsUsed
      : null;
  if (source !== null) {
    for (const item of source) {
      if (typeof item === "string" && item.trim() !== "") seen.add(item.trim());
    }
  } else if (typeof rec.model === "string" && rec.model.trim() !== "") {
    seen.add(rec.model.trim());
  }
  return seen.size > 0 ? Object.freeze([...seen].slice(0, 8)) : undefined;
}

export function inferSpendCategory(
  rec: Record<string, unknown>,
  lane: string,
): "evals" | "maintenance" | undefined {
  if (rec.spendCategory !== undefined || rec.category !== undefined) {
    return undefined;
  }
  const cat = resolveSpendCategory({ lane });
  return cat === "automation" ? undefined : cat;
}

function readPartitionShardId(rec: Record<string, unknown>): string | undefined {
  const partition = asObj(rec.partition);
  const idx =
    typeof partition?.index === "number" && Number.isInteger(partition.index)
      ? String(partition.index)
      : undefined;
  return readTrimmedStr(partition?.id, idx, rec.shardId, rec.shard);
}

function buildRunResultUsage(usage: Record<string, unknown> | null): Record<string, number> {
  return freezeCompactRecord({
    input: readNonNegNum(usage?.inputTokens, usage?.input) ?? 0,
    output: readNonNegNum(usage?.outputTokens, usage?.output) ?? 0,
    cacheRead: readNonNegNum(usage?.cacheReadTokens, usage?.cacheRead) ?? 0,
    cacheCreation: readNonNegNum(
      usage?.cacheWriteTokens,
      usage?.cacheCreation,
      usage?.cacheCreationTokens,
    ),
    reasoning: readNonNegNum(usage?.reasoningTokens, usage?.reasoning, usage?.reasoning_tokens),
  }) as Record<string, number>;
}

export function normalizeRunResultRecord(rec: Record<string, unknown>): Record<string, unknown> {
  const cost = asObj(rec.cost);
  const traceIds = parseTraceIds(rec.traceparent);
  const lane = readTrimmedStr(rec.capability, rec.stage) ?? "unknown";
  const stage = readTrimmedStr(rec.stage) ?? lane;
  const workItemRef = asObj(rec.workItemRef);
  const changeRef = asObj(rec.changeRef);
  const entity = resolveEntityFromRefs({ changeRef, workItemRef, runId: rec.runId });
  const outcome = normalizeOutcomeToken(rec.status);
  const credentialKind = normalizeCredentialKindField(rec);
  const explicitCostSource = readTrimmedStr(cost?.source, rec.costSource, rec.cost_source);
  const fallbackReason = readTrimmedStr(rec.fallbackReason, asObj(rec.fallback)?.reason);
  const problems = extractHarnessProblems(rec);
  const discloseLimits = extractDiscloseLimits(rec);

  const out = buildCompactRecord({
    schemaVersion: 1 as const,
    kind: "lane-outcome",
    repository: readTrimmedStr(rec.repository),
    runAttempt: typeof rec.runAttempt === "number" ? rec.runAttempt : undefined,
    traceId: readTrimmedStr(rec.traceId, traceIds.traceId),
    spanId: readTrimmedStr(rec.spanId, traceIds.spanId),
    parentSpanId: readTrimmedStr(rec.parentSpanId),
    lane,
    stage,
    harness: readTrimmedStr(rec.harness),
    outcome,
    skipped: outcome === "skip" ? true : undefined,
    legId: readTrimmedStr(rec.legId),
    shardId: readPartitionShardId(rec),
    credential: normalizeCredentialField(rec),
    credentialKind,
    failureClass: readTrimmedStr(rec.failureClass),
    stopReason: readTrimmedStr(rec.stopReason),
    handoff: typeof rec.handoff === "boolean" ? rec.handoff : undefined,
    handoffReason: readTrimmedStr(rec.handoffReason, fallbackReason),
    fallbackReason,
    durationMs: readNonNegNum(rec.durationMs),
    turns: readNonNegNum(rec.turnsUsed),
    maxTurns: readNonNegNum(rec.maxTurns),
    models: normalizeModelsField(rec),
    costUsd: readNonNegNum(cost?.amountUsd, rec.costUsd),
    costSource:
      explicitCostSource ??
      (credentialKind === "oauth-token" ? "subscription-included" : undefined),
    entityKind: entity.entityKind,
    entityId: entity.entityId,
    headSha: readTrimmedStr(changeRef?.headSha, rec.headSha),
    spendCategory: inferSpendCategory(rec, lane),
    usage: buildRunResultUsage(asObj(rec.usage)),
    harnessProblems: problems.entries,
    harnessProblemsCount: problems.count,
    discloseLimits,
    recordedAt: readTrimmedStr(rec.recordedAt),
  });
  out.runId = rec.runId;
  return Object.freeze(out);
}

function readExplicitSpendCategory(
  ...values: unknown[]
): "automation" | "evals" | "maintenance" | undefined {
  for (const val of values) {
    if (val === "automation" || val === "evals" || val === "maintenance") return val;
  }
  return undefined;
}

function buildLifecycleSharedFields(
  rec: Record<string, unknown>,
  meta: Record<string, unknown>,
  lane: string,
  stage: string,
): Record<string, unknown> {
  const runRef = asObj(rec.runRef);
  const workItemRef = asObj(rec.workItemRef);
  const changeRef = asObj(rec.changeRef);
  const traceIds = parseTraceIds(rec.traceparent);
  const category =
    readExplicitSpendCategory(meta.spendCategory, meta.category, rec.spendCategory, rec.category) ??
    inferSpendCategory(rec, lane);
  const resolvedRunId = meta.runId ?? runRef?.id;
  const entity = resolveEntityFromRefs({
    metaKind: meta.entityKind,
    metaId: meta.entityId,
    changeRef,
    workItemRef,
    runId: resolvedRunId,
  });
  const shared = buildCompactRecord({
    schemaVersion: 1 as const,
    repository: readTrimmedStr(rec.repository),
    traceId: traceIds.traceId,
    spanId: traceIds.spanId,
    parentSpanId:
      typeof meta.parentSpanId === "string" && meta.parentSpanId ? meta.parentSpanId : undefined,
    runAttempt: typeof runRef?.attempt === "number" ? runRef.attempt : undefined,
    lane,
    stage,
    harness: readTrimmedStr(meta.harness, rec.harness),
    legId: readTrimmedStr(meta.legId),
    shardId: readTrimmedStr(meta.partitionId, meta.shardId),
    entityKind: entity.entityKind,
    entityId: entity.entityId,
    headSha: readTrimmedStr(changeRef?.headSha, meta.headSha, meta.head_sha),
    spendCategory: category,
    recordedAt: readTrimmedStr(rec.timestamp) ?? "",
  });
  if (resolvedRunId !== undefined) {
    shared.runId = resolvedRunId;
  }
  return shared;
}

function buildTerminalLifecycleOutcome(
  rec: Record<string, unknown>,
  meta: Record<string, unknown>,
  sharedFields: Record<string, unknown>,
  rawOutcome: string | undefined,
  rawOutcomeLower: string,
): Record<string, unknown> {
  const outcome = rawOutcomeLower === "handed-off" ? "failure" : normalizeOutcomeToken(rawOutcome);
  const handoff =
    rawOutcomeLower === "handed-off"
      ? true
      : typeof meta.handoff === "boolean"
        ? meta.handoff
        : undefined;
  const credentialKind = normalizeCredentialKindField(meta) ?? normalizeCredentialKindField(rec);
  const explicitCostSource = readTrimmedStr(
    meta.costSource,
    meta.cost_source,
    asObj(meta.cost)?.source,
    rec.costSource,
    rec.cost_source,
  );
  const fallbackReason = readTrimmedStr(
    meta.fallbackReason,
    meta.fallback_reason,
    asObj(meta.fallback)?.reason,
    asObj(rec.fallback)?.reason,
  );
  const problems = extractHarnessProblems(rec);
  const discloseLimits = extractDiscloseLimits(rec);
  return freezeCompactRecord({
    ...sharedFields,
    kind: "lane-outcome",
    outcome,
    skipped: outcome === "skip" ? true : undefined,
    credential: normalizeCredentialField(meta) ?? normalizeCredentialField(rec),
    credentialKind,
    failureClass: readTrimmedStr(meta.failureClass, meta.failure_class),
    handoff,
    handoffReason: readTrimmedStr(meta.handoffReason, meta.handoff_reason, fallbackReason),
    fallbackReason,
    stopReason: readTrimmedStr(meta.stopReason, meta.stop_reason),
    durationMs: readNonNegNum(meta.durationMs, meta.duration_ms),
    turns: readNonNegNum(meta.turns, meta.turnsUsed, meta.turns_used, meta.num_turns),
    maxTurns: readNonNegNum(meta.maxTurns, meta.max_turns),
    models: normalizeModelsField(meta) ?? normalizeModelsField(rec),
    costUsd: readNonNegNum(
      meta.costUsd,
      meta.cost_usd,
      asObj(meta.cost)?.amountUsd,
      asObj(meta.tokenUsage)?.costUsd,
      asObj(meta.usage)?.costUsd,
      rec.costUsd,
    ),
    costSource:
      explicitCostSource ??
      (credentialKind === "oauth-token" ? "subscription-included" : undefined),
    usage: readUsageFromSources([asObj(meta.usage), asObj(meta.tokenUsage)], meta, true),
    harnessProblems: problems.entries,
    harnessProblemsCount: problems.count,
    discloseLimits,
  });
}

export function normalizeLifecycleEventRecord(
  rec: Record<string, unknown>,
): Record<string, unknown> {
  const meta = asObj(rec.dispatchMetadata) ?? {};
  const lane = readTrimmedStr(meta.capability, meta.lane, rec.stage) ?? "unknown";
  const stage = readTrimmedStr(rec.stage) ?? lane;
  const rawOutcome = readTrimmedStr(meta.outcome, rec.status);
  const rawOutcomeLower = rawOutcome?.toLowerCase() ?? "";
  const sharedFields = buildLifecycleSharedFields(rec, meta, lane, stage);

  if (!TERMINAL_LIFECYCLE_TOKENS.has(rawOutcomeLower)) {
    return freezeCompactRecord({
      ...sharedFields,
      kind: "lifecycle-event",
      eventType: readTrimmedStr(rec.eventType),
      status: rawOutcome ?? "unknown",
    });
  }
  return buildTerminalLifecycleOutcome(rec, meta, sharedFields, rawOutcome, rawOutcomeLower);
}

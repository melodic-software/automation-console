/**
 * Normalizers for canonical `run-result` and `lifecycle-event` records
 * into console `lane-outcome` telemetry objects.
 * Zero Node builtins, zero I/O.
 */

import { sanitizeCredentialToken } from "./kpi-types.ts";

const AI_MAINTENANCE_LANES = new Set([
  "upstream-apply-changelog",
  "run-mutation-tests",
  "mutation-testing",
  "tidy-code",
  "code-tidying",
  "scan-architecture",
  "architecture-scanning",
  "measure-skill-edit",
  "file-demotion-issues",
  "analyze-telemetry",
  "telemetry-analysis",
]);

const AI_EVAL_LANES = new Set(["pr-run-plugin-evals"]);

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
  "timeout",
  "timed_out",
  "skip",
  "skipped",
  "cancelled",
  "cancellation",
  "canceled",
]);

const TRACEPARENT_HEX_PATTERN = /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/iu;

export function asObj(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function readNonNegNum(...values: unknown[]): number | undefined {
  for (const val of values) {
    if (typeof val === "number" && Number.isFinite(val) && val >= 0) return val;
  }
  return undefined;
}

export function readTrimmedStr(...values: unknown[]): string | undefined {
  for (const val of values) {
    if (typeof val === "string" && val.trim() !== "") return val.trim();
  }
  return undefined;
}

export function normalizeOutcomeToken(
  raw: unknown,
): "success" | "failure" | "timeout" | "skip" | "cancellation" {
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
  const lower = lane.trim().toLowerCase();
  if (AI_EVAL_LANES.has(lower)) return "evals";
  if (AI_MAINTENANCE_LANES.has(lower)) return "maintenance";
  return undefined;
}

export function buildCompactRecord(fields: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}

export function freezeCompactRecord(fields: Record<string, unknown>): Record<string, unknown> {
  return Object.freeze(buildCompactRecord(fields));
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
  }) as Record<string, number>;
}

export function normalizeRunResultRecord(rec: Record<string, unknown>): Record<string, unknown> {
  const cost = asObj(rec.cost);
  const traceIds = parseTraceIds(rec.traceparent);
  const lane = readTrimmedStr(rec.capability, rec.stage) ?? "unknown";
  const stage = readTrimmedStr(rec.stage) ?? lane;
  const workItemRef = asObj(rec.workItemRef);
  const changeRef = asObj(rec.changeRef);
  const outcome = normalizeOutcomeToken(rec.status);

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
    outcome,
    skipped: outcome === "skip" ? true : undefined,
    legId: readTrimmedStr(rec.legId),
    shardId: readPartitionShardId(rec),
    credential: normalizeCredentialField(rec),
    failureClass: readTrimmedStr(rec.failureClass),
    stopReason: readTrimmedStr(rec.stopReason),
    handoff: typeof rec.handoff === "boolean" ? rec.handoff : undefined,
    handoffReason: readTrimmedStr(rec.handoffReason),
    durationMs: readNonNegNum(rec.durationMs),
    turns: readNonNegNum(rec.turnsUsed),
    maxTurns: readNonNegNum(rec.maxTurns),
    models: normalizeModelsField(rec),
    costUsd: readNonNegNum(cost?.amountUsd, rec.costUsd),
    entityKind: changeRef ? "pr" : workItemRef ? "issue" : undefined,
    entityId: readTrimmedStr(changeRef?.id, workItemRef?.id),
    spendCategory: inferSpendCategory(rec, lane),
    usage: buildRunResultUsage(asObj(rec.usage)),
    recordedAt: readTrimmedStr(rec.recordedAt),
  });
  out.runId = rec.runId;
  return Object.freeze(out);
}

function readFirstNonNegKey(
  obj: Record<string, unknown> | null,
  keys: readonly string[],
): number | undefined {
  if (!obj) return undefined;
  for (const key of keys) {
    const val = readNonNegNum(obj[key]);
    if (val !== undefined) return val;
  }
  return undefined;
}

function pickUsageField(
  usageObjects: readonly (Record<string, unknown> | null)[],
  flatSource: Record<string, unknown> | null,
  nestedKeys: readonly string[],
): number | undefined {
  for (const src of usageObjects) {
    const val = readFirstNonNegKey(src, nestedKeys);
    if (val !== undefined) return val;
  }
  return readFirstNonNegKey(flatSource, nestedKeys.slice(1));
}

export function readUsageFromSources(
  usageObjects: readonly (Record<string, unknown> | null)[],
  flatSource: Record<string, unknown> | null = null,
  requireNumeric = false,
): Record<string, number> | undefined {
  const input = pickUsageField(usageObjects, flatSource, ["input", "inputTokens", "input_tokens"]);
  const output = pickUsageField(usageObjects, flatSource, [
    "output",
    "outputTokens",
    "output_tokens",
  ]);
  const cacheRead = pickUsageField(usageObjects, flatSource, [
    "cacheRead",
    "cacheReadTokens",
    "cache_read_input_tokens",
  ]);
  const cacheCreation = pickUsageField(usageObjects, flatSource, [
    "cacheCreation",
    "cacheCreationTokens",
    "cacheWriteTokens",
    "cache_creation_input_tokens",
  ]);
  const hasNumeric =
    input !== undefined ||
    output !== undefined ||
    cacheRead !== undefined ||
    cacheCreation !== undefined;
  if (!hasNumeric && (requireNumeric || usageObjects.every((s) => s === null))) return undefined;
  return freezeCompactRecord({
    input: input ?? 0,
    output: output ?? 0,
    cacheRead: cacheRead ?? 0,
    cacheCreation,
  }) as Record<string, number>;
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
    legId: readTrimmedStr(meta.legId),
    shardId: readTrimmedStr(meta.partitionId, meta.shardId),
    entityKind: readTrimmedStr(
      meta.entityKind,
      changeRef ? "pr" : workItemRef ? "issue" : undefined,
    ),
    entityId: readTrimmedStr(meta.entityId, changeRef?.id, workItemRef?.id),
    spendCategory: category,
    recordedAt: readTrimmedStr(rec.timestamp) ?? "",
  });
  if (runRef?.id !== undefined || meta.runId !== undefined) {
    shared.runId = meta.runId ?? runRef?.id;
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
  return freezeCompactRecord({
    ...sharedFields,
    kind: "lane-outcome",
    outcome,
    skipped: outcome === "skip" ? true : undefined,
    credential: normalizeCredentialField(meta) ?? normalizeCredentialField(rec),
    failureClass: readTrimmedStr(meta.failureClass, meta.failure_class),
    handoff,
    handoffReason: readTrimmedStr(meta.handoffReason, meta.handoff_reason),
    fallbackReason: readTrimmedStr(meta.fallbackReason, meta.fallback_reason),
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
    usage: readUsageFromSources([asObj(meta.usage), asObj(meta.tokenUsage)], meta, true),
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

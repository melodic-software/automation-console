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

export function normalizeRunResultRecord(rec: Record<string, unknown>): Record<string, unknown> {
  const usage = asObj(rec.usage);
  const cost = asObj(rec.cost);
  const traceIds = parseTraceIds(rec.traceparent);
  const lane = readTrimmedStr(rec.capability, rec.stage) ?? "unknown";
  const stage = readTrimmedStr(rec.stage) ?? lane;
  const input = readNonNegNum(usage?.inputTokens, usage?.input) ?? 0;
  const output = readNonNegNum(usage?.outputTokens, usage?.output) ?? 0;
  const cacheRead = readNonNegNum(usage?.cacheReadTokens, usage?.cacheRead) ?? 0;
  const cacheCreation = readNonNegNum(
    usage?.cacheWriteTokens,
    usage?.cacheCreation,
    usage?.cacheCreationTokens,
  );
  const costUsd = readNonNegNum(cost?.amountUsd, rec.costUsd);
  const credential = normalizeCredentialField(rec);
  const models = normalizeModelsField(rec);
  const category = inferSpendCategory(rec, lane);
  const workItemRef = asObj(rec.workItemRef);
  const changeRef = asObj(rec.changeRef);
  const partition = asObj(rec.partition);
  const legId = readTrimmedStr(rec.legId);
  const shardId = readTrimmedStr(
    partition?.id,
    typeof partition?.index === "number" && Number.isInteger(partition.index)
      ? String(partition.index)
      : undefined,
    rec.shardId,
    rec.shard,
  );
  const outcome = normalizeOutcomeToken(rec.status);
  const entityKind = changeRef ? "pr" : workItemRef ? "issue" : undefined;
  const entityId = readTrimmedStr(changeRef?.id, workItemRef?.id);
  const traceId = readTrimmedStr(rec.traceId, traceIds.traceId);
  const spanId = readTrimmedStr(rec.spanId, traceIds.spanId);
  const parentSpanId = readTrimmedStr(rec.parentSpanId);
  const failureClass = readTrimmedStr(rec.failureClass);
  const stopReason = readTrimmedStr(rec.stopReason);
  const handoffReason = readTrimmedStr(rec.handoffReason);
  const durationMs = readNonNegNum(rec.durationMs);
  const turns = readNonNegNum(rec.turnsUsed);
  const maxTurns = readNonNegNum(rec.maxTurns);
  const recordedAt = readTrimmedStr(rec.recordedAt);
  const repository = readTrimmedStr(rec.repository);

  return Object.freeze({
    schemaVersion: 1 as const,
    kind: "lane-outcome",
    ...(repository ? { repository } : {}),
    runId: rec.runId,
    ...(typeof rec.runAttempt === "number" ? { runAttempt: rec.runAttempt } : {}),
    ...(traceId ? { traceId } : {}),
    ...(spanId ? { spanId } : {}),
    ...(parentSpanId ? { parentSpanId } : {}),
    lane,
    stage,
    outcome,
    ...(outcome === "skip" ? { skipped: true } : {}),
    ...(legId ? { legId } : {}),
    ...(shardId ? { shardId } : {}),
    ...(credential === undefined ? {} : { credential }),
    ...(failureClass ? { failureClass } : {}),
    ...(stopReason ? { stopReason } : {}),
    ...(typeof rec.handoff === "boolean" ? { handoff: rec.handoff } : {}),
    ...(handoffReason ? { handoffReason } : {}),
    ...(durationMs === undefined ? {} : { durationMs }),
    ...(turns === undefined ? {} : { turns }),
    ...(maxTurns === undefined ? {} : { maxTurns }),
    ...(models ? { models } : {}),
    ...(costUsd === undefined ? {} : { costUsd }),
    ...(entityKind ? { entityKind } : {}),
    ...(entityId ? { entityId } : {}),
    ...(category ? { spendCategory: category } : {}),
    usage: Object.freeze({
      input,
      output,
      cacheRead,
      ...(cacheCreation === undefined ? {} : { cacheCreation }),
    }),
    ...(recordedAt ? { recordedAt } : {}),
  });
}

export function readUsageFromSources(
  usageObjects: readonly (Record<string, unknown> | null)[],
  flatSource: Record<string, unknown> | null = null,
  requireNumeric = false,
): Record<string, number> | undefined {
  const pick = (nestedKeys: readonly string[], flatKeys: readonly string[]): number | undefined => {
    for (const src of usageObjects) {
      if (!src) continue;
      for (const key of nestedKeys) {
        const val = readNonNegNum(src[key]);
        if (val !== undefined) return val;
      }
    }
    if (flatSource) {
      for (const key of flatKeys) {
        const val = readNonNegNum(flatSource[key]);
        if (val !== undefined) return val;
      }
    }
    return undefined;
  };
  const input = pick(["input", "inputTokens", "input_tokens"], ["inputTokens", "input_tokens"]);
  const output = pick(
    ["output", "outputTokens", "output_tokens"],
    ["outputTokens", "output_tokens"],
  );
  const cacheRead = pick(
    ["cacheRead", "cacheReadTokens", "cache_read_input_tokens"],
    ["cacheReadTokens", "cache_read_input_tokens"],
  );
  const cacheCreation = pick(
    ["cacheCreation", "cacheCreationTokens", "cacheWriteTokens", "cache_creation_input_tokens"],
    ["cacheCreationTokens", "cacheWriteTokens", "cache_creation_input_tokens"],
  );
  const hasNumeric =
    input !== undefined ||
    output !== undefined ||
    cacheRead !== undefined ||
    cacheCreation !== undefined;
  if (!hasNumeric && (requireNumeric || usageObjects.every((s) => s === null))) return undefined;
  return Object.freeze({
    input: input ?? 0,
    output: output ?? 0,
    cacheRead: cacheRead ?? 0,
    ...(cacheCreation === undefined ? {} : { cacheCreation }),
  });
}

function readExplicitSpendCategory(
  ...values: unknown[]
): "automation" | "evals" | "maintenance" | undefined {
  for (const val of values) {
    if (val === "automation" || val === "evals" || val === "maintenance") return val;
  }
  return undefined;
}

export function normalizeLifecycleEventRecord(
  rec: Record<string, unknown>,
): Record<string, unknown> {
  const meta = asObj(rec.dispatchMetadata) ?? {};
  const runRef = asObj(rec.runRef);
  const workItemRef = asObj(rec.workItemRef);
  const changeRef = asObj(rec.changeRef);
  const traceIds = parseTraceIds(rec.traceparent);
  const lane = readTrimmedStr(meta.capability, meta.lane, rec.stage) ?? "unknown";
  const stage = readTrimmedStr(rec.stage) ?? lane;
  const eventType = readTrimmedStr(rec.eventType);
  const rawOutcome = readTrimmedStr(meta.outcome, rec.status);
  const rawOutcomeLower = rawOutcome?.toLowerCase() ?? "";
  const isTerminal = TERMINAL_LIFECYCLE_TOKENS.has(rawOutcomeLower);
  const outcome = rawOutcomeLower === "handed-off" ? "failure" : normalizeOutcomeToken(rawOutcome);
  const category =
    readExplicitSpendCategory(meta.spendCategory, meta.category, rec.spendCategory, rec.category) ??
    inferSpendCategory(rec, lane);
  const entityKind = readTrimmedStr(
    meta.entityKind,
    changeRef ? "pr" : workItemRef ? "issue" : undefined,
  );
  const entityId = readTrimmedStr(meta.entityId, changeRef?.id, workItemRef?.id);
  const legId = readTrimmedStr(meta.legId);
  const shardId = readTrimmedStr(meta.partitionId, meta.shardId);
  const failureClass = readTrimmedStr(meta.failureClass, meta.failure_class);
  const handoffReason = readTrimmedStr(meta.handoffReason, meta.handoff_reason);
  const fallbackReason = readTrimmedStr(meta.fallbackReason, meta.fallback_reason);
  const stopReason = readTrimmedStr(meta.stopReason, meta.stop_reason);
  const repository = readTrimmedStr(rec.repository);
  const sharedFields = {
    schemaVersion: 1 as const,
    ...(repository ? { repository } : {}),
    ...(traceIds.traceId ? { traceId: traceIds.traceId } : {}),
    ...(traceIds.spanId ? { spanId: traceIds.spanId } : {}),
    ...(typeof meta.parentSpanId === "string" && meta.parentSpanId
      ? { parentSpanId: meta.parentSpanId }
      : {}),
    ...(runRef?.id !== undefined || meta.runId !== undefined
      ? { runId: meta.runId ?? runRef?.id }
      : {}),
    ...(typeof runRef?.attempt === "number" ? { runAttempt: runRef.attempt } : {}),
    lane,
    stage,
    ...(legId ? { legId } : {}),
    ...(shardId ? { shardId } : {}),
    ...(entityKind ? { entityKind } : {}),
    ...(entityId ? { entityId } : {}),
    ...(category ? { spendCategory: category } : {}),
    recordedAt: readTrimmedStr(rec.timestamp) ?? "",
  };

  if (!isTerminal) {
    return Object.freeze({
      ...sharedFields,
      kind: "lifecycle-event",
      ...(eventType ? { eventType } : {}),
      status: rawOutcome ?? "unknown",
    });
  }

  const isHandoff =
    rawOutcomeLower === "handed-off" || (typeof meta.handoff === "boolean" && meta.handoff);
  const usage = readUsageFromSources([asObj(meta.usage), asObj(meta.tokenUsage)], meta, true);
  const costUsd = readNonNegNum(
    meta.costUsd,
    meta.cost_usd,
    asObj(meta.cost)?.amountUsd,
    asObj(meta.tokenUsage)?.costUsd,
    asObj(meta.usage)?.costUsd,
    rec.costUsd,
  );
  const turns = readNonNegNum(meta.turns, meta.turnsUsed, meta.turns_used, meta.num_turns);
  const maxTurns = readNonNegNum(meta.maxTurns, meta.max_turns);
  const durationMs = readNonNegNum(meta.durationMs, meta.duration_ms);
  const models = normalizeModelsField(meta) ?? normalizeModelsField(rec);
  const credential = normalizeCredentialField(meta) ?? normalizeCredentialField(rec);

  return Object.freeze({
    ...sharedFields,
    kind: "lane-outcome",
    outcome,
    ...(outcome === "skip" ? { skipped: true } : {}),
    ...(credential === undefined ? {} : { credential }),
    ...(failureClass ? { failureClass } : {}),
    ...(typeof meta.handoff === "boolean" || isHandoff ? { handoff: isHandoff } : {}),
    ...(handoffReason ? { handoffReason } : {}),
    ...(fallbackReason ? { fallbackReason } : {}),
    ...(stopReason ? { stopReason } : {}),
    ...(durationMs === undefined ? {} : { durationMs }),
    ...(turns === undefined ? {} : { turns }),
    ...(maxTurns === undefined ? {} : { maxTurns }),
    ...(models ? { models } : {}),
    ...(costUsd === undefined ? {} : { costUsd }),
    ...(usage ? { usage } : {}),
  });
}

import { compactObject } from "../guards.ts";
import {
  AGENT_RUN_STATUSES,
  COST_SOURCES,
  EFFORT_LEVELS,
  FAILURE_CLASSES,
  HARNESS_IDS,
  isJudgedStageId,
  REMEDIATION_KINDS,
  ROUTING_ENFORCEMENTS,
  STOP_REASONS,
  WORK_TYPES,
} from "./domain-values.ts";
import {
  failParse,
  GIT_SHA_RE,
  isRecord,
  parseChangeRef,
  parseUsageCounts,
  parseWorkItemRef,
  reqEnum,
  reqInt,
  reqStr,
  SHA256_RE,
} from "./telemetry-record-helpers.ts";
import type {
  AgentExecutionArtifacts,
  AgentExecutionPartition,
  AgentExecutionResult,
  AgentUsage,
  DeliveryMetrics,
  DiscloseLimitsConfig,
  JudgeProvenance,
  RecoveryMetrics,
  ReworkMetrics,
} from "./telemetry-types.ts";

const HANDOFF_REASONS = new Set(["credit-stop", "limit-stop", "auth"]);
const DELIVERY_OUTCOMES = new Set(["success", "failure", "rolled-back", "aborted"]);

function optStr(obj: Readonly<Record<string, unknown>>, key: string): string | undefined {
  return typeof obj[key] === "string" && obj[key].trim() !== "" ? obj[key] : undefined;
}

function parseOptionalPartition(raw: unknown): AgentExecutionPartition | undefined {
  if (!isRecord(raw)) return undefined;
  const { index, count } = raw;
  if (typeof index !== "number" || !Number.isInteger(index) || index < 0) return undefined;
  if (typeof count !== "number" || !Number.isInteger(count) || count < 1) return undefined;
  const id = optStr(raw, "id");
  return Object.freeze({ index, count, ...(id === undefined ? {} : { id }) });
}

function parseOptionalDiscloseLimits(raw: unknown): DiscloseLimitsConfig | undefined {
  if (!isRecord(raw)) return undefined;
  const maxTurns = typeof raw.maxTurns === "boolean" ? raw.maxTurns : undefined;
  const timeoutMs =
    typeof raw.timeoutMs === "number" && Number.isFinite(raw.timeoutMs) && raw.timeoutMs >= 0
      ? raw.timeoutMs
      : undefined;
  const notice = optStr(raw, "notice");
  return Object.freeze({
    ...(maxTurns === undefined ? {} : { maxTurns }),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(notice === undefined ? {} : { notice }),
  });
}

function parseOptionalDelivery(raw: unknown): DeliveryMetrics | undefined {
  if (!isRecord(raw)) return undefined;
  const outcome =
    typeof raw.outcome === "string" && DELIVERY_OUTCOMES.has(raw.outcome)
      ? (raw.outcome as DeliveryMetrics["outcome"])
      : undefined;
  const out: Record<string, unknown> = {};
  for (const k of [
    "firstCommitAt",
    "workItemAdmittedAt",
    "mergedAt",
    "releasedAt",
    "headSha",
    "target",
    "revertsSha",
    "fixesSha",
  ] as const) {
    const val = optStr(raw, k);
    if (val !== undefined) out[k] = val;
  }
  if (outcome !== undefined) out.outcome = outcome;
  return Object.keys(out).length > 0 ? Object.freeze(out as DeliveryMetrics) : undefined;
}

function parseOptionalRecovery(raw: unknown): RecoveryMetrics | undefined {
  if (!isRecord(raw)) return undefined;
  const incidentDetectedAt = optStr(raw, "incidentDetectedAt");
  const restoredAt = optStr(raw, "restoredAt");
  if (incidentDetectedAt === undefined && restoredAt === undefined) return undefined;
  return Object.freeze({
    ...(incidentDetectedAt === undefined ? {} : { incidentDetectedAt }),
    ...(restoredAt === undefined ? {} : { restoredAt }),
  });
}

function parseOptionalRework(raw: unknown): ReworkMetrics | undefined {
  if (!isRecord(raw)) return undefined;
  const revisionCount =
    typeof raw.revisionCount === "number" &&
    Number.isInteger(raw.revisionCount) &&
    raw.revisionCount >= 0
      ? raw.revisionCount
      : undefined;
  const unblockRounds =
    typeof raw.unblockRounds === "number" &&
    Number.isInteger(raw.unblockRounds) &&
    raw.unblockRounds >= 0
      ? raw.unblockRounds
      : undefined;
  const reverted = typeof raw.reverted === "boolean" ? raw.reverted : undefined;
  if (revisionCount === undefined && unblockRounds === undefined && reverted === undefined) {
    return undefined;
  }
  return Object.freeze({
    ...(revisionCount === undefined ? {} : { revisionCount }),
    ...(unblockRounds === undefined ? {} : { unblockRounds }),
    ...(reverted === undefined ? {} : { reverted }),
  });
}

function parseOptionalArtifacts(raw: unknown): AgentExecutionArtifacts | undefined {
  if (!isRecord(raw)) return undefined;
  const out: Record<string, string> = {};
  for (const k of [
    "structuredOutputPath",
    "transcriptPath",
    "sealedTranscriptPath",
    "otelPath",
    "sealedOtelPath",
    "patchPath",
  ] as const) {
    const val = optStr(raw, k);
    if (val !== undefined) out[k] = val;
  }
  return Object.keys(out).length > 0 ? Object.freeze(out as AgentExecutionArtifacts) : undefined;
}

function parseJudgeProvenance(raw: unknown, b: string): JudgeProvenance {
  if (!isRecord(raw)) failParse(b, "judgeProvenance", "expected object");
  const catalogSha = reqStr(raw, "catalogSha", b);
  if (!GIT_SHA_RE.test(catalogSha)) {
    failParse(b, "judgeProvenance.catalogSha", "invalid SHA");
  }
  const rubricHash = reqStr(raw, "rubricHash", b);
  if (!SHA256_RE.test(rubricHash)) {
    failParse(b, "judgeProvenance.rubricHash", "invalid sha256");
  }
  return Object.freeze({
    catalogSha,
    resolvedModelId: reqStr(raw, "resolvedModelId", b),
    rubricHash,
  });
}

function parseRunUsage(raw: unknown, b: string): AgentUsage {
  if (!isRecord(raw)) failParse(b, "usage", "expected object");
  const cw = raw.contextWindowTokens;
  if (cw !== null && (typeof cw !== "number" || !Number.isInteger(cw) || cw < 0)) {
    failParse(b, "usage.contextWindowTokens", "expected integer >= 0 or null");
  }
  return Object.freeze({
    ...parseUsageCounts(raw, b),
    contextWindowTokens: cw,
  });
}

function optionalNumber(value: unknown): number | undefined {
  return typeof value === "number" ? value : undefined;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function optionalBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function optionalEnum<T extends string>(
  raw: unknown,
  allowed: readonly T[],
  boundary: string,
  field: string,
): T | undefined {
  return raw === undefined ? undefined : reqEnum(raw, allowed, boundary, field);
}

function parseCostAmount(amountUsd: unknown, b: string): number | null {
  if (
    amountUsd !== null &&
    (typeof amountUsd !== "number" || !Number.isFinite(amountUsd) || amountUsd < 0)
  ) {
    failParse(b, "cost.amountUsd", "expected non-negative number or null");
  }
  return amountUsd;
}

function parseHandoffReason(raw: unknown, b: string): AgentExecutionResult["handoffReason"] {
  if (raw === undefined) return undefined;
  if (typeof raw !== "string" || !HANDOFF_REASONS.has(raw)) {
    failParse(b, "handoffReason", "invalid handoffReason");
  }
  return raw as AgentExecutionResult["handoffReason"];
}

function parseModelsUsed(raw: unknown): readonly string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const models = raw.filter((m): m is string => typeof m === "string" && m.trim() !== "");
  return models.length > 0 ? Object.freeze(models) : undefined;
}

function parseHarnessProblems(raw: unknown): readonly string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return Object.freeze(raw.filter((p): p is string => typeof p === "string"));
}

function parseResetsAt(raw: unknown): string | null | undefined {
  return raw === undefined || raw === null ? raw : String(raw);
}

function parseRouting(
  routing: Readonly<Record<string, unknown>>,
  b: string,
): AgentExecutionResult["routing"] {
  return Object.freeze({
    workType: reqEnum(routing.workType, WORK_TYPES, b, "routing.workType"),
    ...compactObject({
      effort: optionalEnum(routing.effort, EFFORT_LEVELS, b, "routing.effort"),
    }),
    enforcement: reqEnum(routing.enforcement, ROUTING_ENFORCEMENTS, b, "routing.enforcement"),
    ...compactObject({ catalogSha: optionalString(routing.catalogSha) }),
  });
}

export function parseAgentExecutionResult(raw: unknown): AgentExecutionResult {
  const b = "agent-execution-result";
  if (!isRecord(raw)) failParse(b, "payload", "expected object");
  if (raw.schemaVersion !== 1) failParse(b, "schemaVersion", "expected 1");
  const stage = reqStr(raw, "stage", b);
  const status = reqEnum(raw.status, AGENT_RUN_STATUSES, b, "status");
  const { routing, cost } = raw;
  if (!isRecord(routing)) failParse(b, "routing", "expected object");
  if (!isRecord(cost)) failParse(b, "cost", "expected object");
  const amountUsd = parseCostAmount(cost.amountUsd, b);
  if (isJudgedStageId(stage) && status !== "skip" && raw.judgeProvenance === undefined) {
    failParse(b, "judgeProvenance", `required for judged stage "${stage}"`);
  }
  const judgeProvenance =
    raw.judgeProvenance === undefined ? undefined : parseJudgeProvenance(raw.judgeProvenance, b);
  const handoffReason = parseHandoffReason(raw.handoffReason, b);

  return Object.freeze({
    schemaVersion: 1 as const,
    runId: reqStr(raw, "runId", b),
    ...compactObject({
      runAttempt: optionalNumber(raw.runAttempt),
      traceId: optionalString(raw.traceId),
      spanId: optionalString(raw.spanId),
      traceparent: optionalString(raw.traceparent),
      capability: optionalString(raw.capability),
    }),
    stage,
    ...compactObject({ partition: parseOptionalPartition(raw.partition) }),
    status,
    ...compactObject({
      failureClass: optionalEnum(raw.failureClass, FAILURE_CLASSES, b, "failureClass"),
    }),
    harness: reqEnum(raw.harness, HARNESS_IDS, b, "harness"),
    provider: reqStr(raw, "provider", b),
    model: reqStr(raw, "model", b, true),
    ...compactObject({ modelsUsed: parseModelsUsed(raw.modelsUsed) }),
    routing: parseRouting(routing, b),
    stopReason: reqEnum(raw.stopReason, STOP_REASONS, b, "stopReason"),
    usage: parseRunUsage(raw.usage, b),
    cost: Object.freeze({
      amountUsd,
      source: reqEnum(cost.source, COST_SOURCES, b, "cost.source"),
    }),
    durationMs: reqInt(raw, "durationMs", b, 0),
    turnsUsed: reqInt(raw, "turnsUsed", b, 0),
    ...compactObject({
      maxTurns: optionalNumber(raw.maxTurns),
      resetsAt: parseResetsAt(raw.resetsAt),
      handoff: optionalBoolean(raw.handoff),
      handoffReason,
      harnessProblems: parseHarnessProblems(raw.harnessProblems),
      discloseLimits: parseOptionalDiscloseLimits(raw.discloseLimits),
      remediationKind: optionalEnum(raw.remediationKind, REMEDIATION_KINDS, b, "remediationKind"),
      judgeProvenance,
      workItemRef: raw.workItemRef === undefined ? undefined : parseWorkItemRef(raw.workItemRef, b),
      changeRef: raw.changeRef === undefined ? undefined : parseChangeRef(raw.changeRef, b),
      delivery: parseOptionalDelivery(raw.delivery),
      recovery: parseOptionalRecovery(raw.recovery),
      rework: parseOptionalRework(raw.rework),
      artifacts: parseOptionalArtifacts(raw.artifacts),
    }),
    recordedAt: reqStr(raw, "recordedAt", b),
  });
}

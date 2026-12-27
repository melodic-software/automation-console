import { compactObject, isPlainObject, optionalNumber } from "../guards.ts";
import {
  normalizeHarnessProblemList,
  normalizeStructuredHarnessProblemList,
} from "../harness-problem-types.ts";
import { readNonNegNum } from "../telemetry-usage.ts";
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
  optEnum,
  optNullableString,
  optParsed,
  optString,
  parseChangeRef,
  parseUsageCounts,
  parseWorkItemRef,
  reqEnum,
  reqInt,
  reqNullableNumber,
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

function optInt(raw: unknown, min = 0): number | undefined {
  return typeof raw === "number" && Number.isInteger(raw) && raw >= min ? raw : undefined;
}

function optBoolean(raw: unknown): boolean | undefined {
  return typeof raw === "boolean" ? raw : undefined;
}

function freezeUnlessEmpty<T extends object>(fields: T): T | undefined {
  return Object.keys(fields).length > 0 ? Object.freeze(fields) : undefined;
}

function parseOptionalPartition(raw: unknown): AgentExecutionPartition | undefined {
  if (!isPlainObject(raw)) return undefined;
  const index = optInt(raw.index);
  const count = optInt(raw.count, 1);
  if (index === undefined || count === undefined) return undefined;
  return Object.freeze({ index, count, ...compactObject({ id: optStr(raw, "id") }) });
}

function parseOptionalDiscloseLimits(raw: unknown): DiscloseLimitsConfig | undefined {
  if (!isPlainObject(raw)) return undefined;
  return freezeUnlessEmpty(
    compactObject({
      maxTurns: optBoolean(raw.maxTurns),
      timeoutMs: readNonNegNum(raw.timeoutMs),
      startedAt: optStr(raw, "startedAt"),
      deadlineAt: optStr(raw, "deadlineAt"),
      notice: optStr(raw, "notice"),
    }),
  );
}

function parseOptionalDelivery(raw: unknown): DeliveryMetrics | undefined {
  if (!isPlainObject(raw)) return undefined;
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
  return freezeUnlessEmpty(out as DeliveryMetrics);
}

function parseOptionalRecovery(raw: unknown): RecoveryMetrics | undefined {
  if (!isPlainObject(raw)) return undefined;
  return freezeUnlessEmpty(
    compactObject({
      incidentDetectedAt: optStr(raw, "incidentDetectedAt"),
      restoredAt: optStr(raw, "restoredAt"),
    }),
  );
}

function parseOptionalRework(raw: unknown): ReworkMetrics | undefined {
  if (!isPlainObject(raw)) return undefined;
  return freezeUnlessEmpty(
    compactObject({
      revisionCount: optInt(raw.revisionCount),
      unblockRounds: optInt(raw.unblockRounds),
      reverted: optBoolean(raw.reverted),
    }),
  );
}

function parseOptionalArtifacts(raw: unknown): AgentExecutionArtifacts | undefined {
  if (!isPlainObject(raw)) return undefined;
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
  return freezeUnlessEmpty(out as AgentExecutionArtifacts);
}

function parseJudgeProvenance(raw: unknown, b: string): JudgeProvenance {
  if (!isPlainObject(raw)) failParse(b, "judgeProvenance", "expected object");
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
  if (!isPlainObject(raw)) failParse(b, "usage", "expected object");
  const cw = raw.contextWindowTokens;
  if (cw !== null && (typeof cw !== "number" || !Number.isInteger(cw) || cw < 0)) {
    failParse(b, "usage.contextWindowTokens", "expected integer >= 0 or null");
  }
  return Object.freeze({
    ...parseUsageCounts(raw, b),
    contextWindowTokens: cw,
  });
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
  return normalizeHarnessProblemList(raw);
}

function parseRouting(
  routing: Readonly<Record<string, unknown>>,
  b: string,
): AgentExecutionResult["routing"] {
  return Object.freeze({
    workType: reqEnum(routing.workType, WORK_TYPES, b, "routing.workType"),
    ...compactObject({
      effort: optEnum(routing.effort, EFFORT_LEVELS, b, "routing.effort"),
    }),
    enforcement: reqEnum(routing.enforcement, ROUTING_ENFORCEMENTS, b, "routing.enforcement"),
    ...compactObject({ catalogSha: optString(routing.catalogSha) }),
  });
}

export function parseAgentExecutionResult(raw: unknown): AgentExecutionResult {
  const b = "agent-execution-result";
  if (!isPlainObject(raw)) failParse(b, "payload", "expected object");
  if (raw.schemaVersion !== 1) failParse(b, "schemaVersion", "expected 1");
  const stage = reqStr(raw, "stage", b);
  const status = reqEnum(raw.status, AGENT_RUN_STATUSES, b, "status");
  const { routing, cost } = raw;
  if (!isPlainObject(routing)) failParse(b, "routing", "expected object");
  if (!isPlainObject(cost)) failParse(b, "cost", "expected object");
  const amountUsd = reqNullableNumber(cost.amountUsd, b, "cost.amountUsd");
  if (isJudgedStageId(stage) && status !== "skip" && raw.judgeProvenance === undefined) {
    failParse(b, "judgeProvenance", `required for judged stage "${stage}"`);
  }
  const judgeProvenance = optParsed(raw.judgeProvenance, parseJudgeProvenance, b);
  const handoffReason = parseHandoffReason(raw.handoffReason, b);

  return Object.freeze({
    schemaVersion: 1 as const,
    runId: reqStr(raw, "runId", b),
    ...compactObject({
      runAttempt: optionalNumber(raw.runAttempt),
      traceId: optString(raw.traceId),
      spanId: optString(raw.spanId),
      traceparent: optString(raw.traceparent),
      capability: optString(raw.capability),
    }),
    stage,
    ...compactObject({ partition: parseOptionalPartition(raw.partition) }),
    status,
    ...compactObject({
      failureClass: optEnum(raw.failureClass, FAILURE_CLASSES, b, "failureClass"),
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
      resetsAt: optNullableString(raw.resetsAt),
      handoff: optBoolean(raw.handoff),
      handoffReason,
      harnessProblems: parseHarnessProblems(raw.harnessProblems),
      structuredHarnessProblems: normalizeStructuredHarnessProblemList(raw.harnessProblems),
      discloseLimits: parseOptionalDiscloseLimits(raw.discloseLimits),
      remediationKind: optEnum(raw.remediationKind, REMEDIATION_KINDS, b, "remediationKind"),
      judgeProvenance,
      workItemRef: optParsed(raw.workItemRef, parseWorkItemRef, b),
      changeRef: optParsed(raw.changeRef, parseChangeRef, b),
      delivery: parseOptionalDelivery(raw.delivery),
      recovery: parseOptionalRecovery(raw.recovery),
      rework: parseOptionalRework(raw.rework),
      artifacts: parseOptionalArtifacts(raw.artifacts),
    }),
    recordedAt: reqStr(raw, "recordedAt", b),
  });
}

/**
 * Pure boundary parser for `agent-execution-result` (`run-result.v1.json`) records.
 * Zero Node builtins, zero I/O.
 */

import {
  AGENT_RUN_STATUSES,
  CAPABILITY_TIERS,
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

/** Validate and normalize an `agent-execution-result` (`run-result.v1.json`) record. */
export function parseAgentExecutionResult(raw: unknown): AgentExecutionResult {
  const b = "agent-execution-result";
  if (!isRecord(raw)) failParse(b, "payload", "expected object");
  if (raw.schemaVersion !== 1) failParse(b, "schemaVersion", "expected 1");
  const stage = reqStr(raw, "stage", b);
  const status = reqEnum(raw.status, AGENT_RUN_STATUSES, b, "status");
  if (!isRecord(raw.routing)) failParse(b, "routing", "expected object");
  if (!isRecord(raw.cost)) failParse(b, "cost", "expected object");
  const amountUsd = raw.cost.amountUsd;
  if (
    amountUsd !== null &&
    (typeof amountUsd !== "number" || !Number.isFinite(amountUsd) || amountUsd < 0)
  ) {
    failParse(b, "cost.amountUsd", "expected non-negative number or null");
  }
  if (isJudgedStageId(stage) && status !== "skip" && raw.judgeProvenance === undefined) {
    failParse(b, "judgeProvenance", `required for judged stage "${stage}"`);
  }
  const judgeProvenance =
    raw.judgeProvenance === undefined ? undefined : parseJudgeProvenance(raw.judgeProvenance, b);
  let handoffReason: AgentExecutionResult["handoffReason"];
  if (raw.handoffReason !== undefined) {
    if (typeof raw.handoffReason !== "string" || !HANDOFF_REASONS.has(raw.handoffReason)) {
      failParse(b, "handoffReason", "invalid handoffReason");
    }
    handoffReason = raw.handoffReason as AgentExecutionResult["handoffReason"];
  }

  const partition = parseOptionalPartition(raw.partition);
  const modelsUsed = Array.isArray(raw.modelsUsed)
    ? Object.freeze(
        raw.modelsUsed.filter((m): m is string => typeof m === "string" && m.trim() !== ""),
      )
    : undefined;
  const discloseLimits = parseOptionalDiscloseLimits(raw.discloseLimits);
  const delivery = parseOptionalDelivery(raw.delivery);
  const recovery = parseOptionalRecovery(raw.recovery);
  const rework = parseOptionalRework(raw.rework);
  const artifacts = parseOptionalArtifacts(raw.artifacts);

  return Object.freeze({
    schemaVersion: 1 as const,
    runId: reqStr(raw, "runId", b),
    ...(typeof raw.runAttempt === "number" ? { runAttempt: raw.runAttempt } : {}),
    ...(typeof raw.traceId === "string" ? { traceId: raw.traceId } : {}),
    ...(typeof raw.spanId === "string" ? { spanId: raw.spanId } : {}),
    ...(typeof raw.traceparent === "string" ? { traceparent: raw.traceparent } : {}),
    ...(typeof raw.capability === "string" ? { capability: raw.capability } : {}),
    stage,
    ...(partition === undefined ? {} : { partition }),
    status,
    ...(raw.failureClass === undefined
      ? {}
      : {
          failureClass: reqEnum(raw.failureClass, FAILURE_CLASSES, b, "failureClass"),
        }),
    harness: reqEnum(raw.harness, HARNESS_IDS, b, "harness"),
    provider: reqStr(raw, "provider", b),
    model: reqStr(raw, "model", b, true),
    ...(modelsUsed && modelsUsed.length > 0 ? { modelsUsed } : {}),
    routing: Object.freeze({
      workType: reqEnum(raw.routing.workType, WORK_TYPES, b, "routing.workType"),
      capabilityTier: reqEnum(
        raw.routing.capabilityTier,
        CAPABILITY_TIERS,
        b,
        "routing.capabilityTier",
      ),
      ...(raw.routing.effort === undefined
        ? {}
        : {
            effort: reqEnum(raw.routing.effort, EFFORT_LEVELS, b, "routing.effort"),
          }),
      enforcement: reqEnum(raw.routing.enforcement, ROUTING_ENFORCEMENTS, b, "routing.enforcement"),
      ...(typeof raw.routing.catalogSha === "string" ? { catalogSha: raw.routing.catalogSha } : {}),
    }),
    stopReason: reqEnum(raw.stopReason, STOP_REASONS, b, "stopReason"),
    usage: parseRunUsage(raw.usage, b),
    cost: Object.freeze({
      amountUsd,
      source: reqEnum(raw.cost.source, COST_SOURCES, b, "cost.source"),
    }),
    durationMs: reqInt(raw, "durationMs", b, 0),
    turnsUsed: reqInt(raw, "turnsUsed", b, 0),
    ...(typeof raw.maxTurns === "number" ? { maxTurns: raw.maxTurns } : {}),
    ...(raw.resetsAt === undefined
      ? {}
      : { resetsAt: raw.resetsAt === null ? null : String(raw.resetsAt) }),
    ...(typeof raw.handoff === "boolean" ? { handoff: raw.handoff } : {}),
    ...(handoffReason === undefined ? {} : { handoffReason }),
    ...(Array.isArray(raw.harnessProblems)
      ? {
          harnessProblems: Object.freeze(
            raw.harnessProblems.filter((p): p is string => typeof p === "string"),
          ),
        }
      : {}),
    ...(discloseLimits === undefined ? {} : { discloseLimits }),
    ...(raw.remediationKind === undefined
      ? {}
      : {
          remediationKind: reqEnum(raw.remediationKind, REMEDIATION_KINDS, b, "remediationKind"),
        }),
    ...(judgeProvenance === undefined ? {} : { judgeProvenance }),
    ...(raw.workItemRef === undefined ? {} : { workItemRef: parseWorkItemRef(raw.workItemRef, b) }),
    ...(raw.changeRef === undefined ? {} : { changeRef: parseChangeRef(raw.changeRef, b) }),
    ...(delivery === undefined ? {} : { delivery }),
    ...(recovery === undefined ? {} : { recovery }),
    ...(rework === undefined ? {} : { rework }),
    ...(artifacts === undefined ? {} : { artifacts }),
    recordedAt: reqStr(raw, "recordedAt", b),
  });
}

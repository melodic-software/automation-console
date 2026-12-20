/**
 * Normalization of structured schema telemetry (`run-result`, `lifecycle-event`, `otel`)
 * and artifact JSONL records into canonical console `lane-outcome` events.
 * Zero Node builtins, zero I/O.
 */

import { sanitizeEntityPair } from "./telemetry-entity.ts";
import {
  asObj,
  inferSpendCategory,
  normalizeCredentialField,
  normalizeCredentialKindField,
  normalizeLifecycleEventRecord,
  normalizeModelsField,
  normalizeOutcomeToken,
  normalizeRunResultRecord,
  readNonNegNum,
  readTrimmedStr,
  readUsageFromSources,
} from "./telemetry-schema-records.ts";

export { normalizeOutcomeToken };

const NON_OUTCOME_EVENT_KINDS = new Set([
  "lifecycle-event",
  "e2e-lead-time",
  "pr-ci-hold",
  "merge-queue",
  "concurrency-sample",
  "pr-merge",
  "perf-check",
  "runner-queue-wait",
  "main-branch-ci",
  "main-branch-ci-coverage",
  "main-branch-coverage",
  "kpi-rollup",
]);

function readNormalizedUsage(
  rec: Record<string, unknown>,
  existingUsage: Record<string, unknown> | null,
  tokenUsage: Record<string, unknown> | null,
) {
  return readUsageFromSources(
    [existingUsage, tokenUsage],
    rec,
    existingUsage === null && tokenUsage === null,
  );
}

/**
 * Normalize schema JSON/JSONL records (`run-result`, `lifecycle-event`, `otel`)
 * and artifact telemetry into canonical console records.
 */
export function normalizeConsoleTelemetryRecord(
  rec: Record<string, unknown>,
): Record<string, unknown> {
  if (Array.isArray(rec.resourceSpans)) return rec;
  if (typeof rec.kind === "string" && NON_OUTCOME_EVENT_KINDS.has(rec.kind)) {
    return rec;
  }
  if (
    rec.schemaVersion === 1 &&
    typeof rec.runId === "string" &&
    typeof rec.stage === "string" &&
    asObj(rec.usage) !== null &&
    asObj(rec.cost) !== null
  ) {
    return normalizeRunResultRecord(rec);
  }
  if (
    typeof rec.eventType === "string" &&
    typeof rec.traceparent === "string" &&
    asObj(rec.runRef) !== null
  ) {
    return normalizeLifecycleEventRecord(rec);
  }

  const tokenUsage = asObj(rec.tokenUsage);
  const existingUsage = asObj(rec.usage);
  const isOutcomeLike =
    rec.kind === "lane-outcome" ||
    tokenUsage !== null ||
    existingUsage !== null ||
    rec.credential !== undefined;
  if (!isOutcomeLike) return rec;

  const usage = readNormalizedUsage(rec, existingUsage, tokenUsage);
  const costUsd = readNonNegNum(rec.costUsd, rec.cost_usd, tokenUsage?.costUsd);
  const credentialKind = normalizeCredentialKindField(rec);
  const costSource =
    readTrimmedStr(
      rec.costSource,
      rec.cost_source,
      asObj(rec.cost)?.source,
      tokenUsage?.costSource,
    ) ?? (credentialKind === "oauth-token" ? "subscription-included" : undefined);
  const credential = normalizeCredentialField(rec);
  const harness = readTrimmedStr(rec.harness);
  const stopReason = readTrimmedStr(rec.stopReason, rec.stop_reason);
  const fallbackReason = readTrimmedStr(
    rec.fallbackReason,
    rec.fallback_reason,
    asObj(rec.fallback)?.reason,
  );
  const failureClass = readTrimmedStr(rec.failureClass, rec.failure_class, rec.class);
  const handoffReason = readTrimmedStr(rec.handoffReason, rec.handoff_reason, fallbackReason);
  const githubCalls = readNonNegNum(rec.githubCalls, rec.github_calls);
  const shellFailed = readNonNegNum(rec.shellFailed, rec.shell_failed);
  const turns = readNonNegNum(rec.turns, rec.num_turns, rec.turnsUsed);
  const maxTurns = readNonNegNum(rec.maxTurns, rec.max_turns);
  const models = normalizeModelsField(rec);
  const laneStr = readTrimmedStr(rec.lane, rec.capability, rec.stage) ?? "";
  const inferredCategory = inferSpendCategory(rec, laneStr);
  const sanitizedEntity = sanitizeEntityPair(
    readTrimmedStr(rec.entityKind),
    readTrimmedStr(rec.entityId) ??
      (typeof rec.entityId === "number" ? String(rec.entityId) : undefined),
    rec.runId,
  );

  const next: Record<string, unknown> = { ...rec };
  delete next.credential;
  delete next.entityKind;
  delete next.entityId;
  next.kind = typeof rec.kind === "string" ? rec.kind : "lane-outcome";
  if (usage !== undefined) next.usage = usage;
  if (costUsd !== undefined) next.costUsd = costUsd;
  if (costSource !== undefined) next.costSource = costSource;
  if (credential !== undefined) next.credential = credential;
  if (credentialKind !== undefined) next.credentialKind = credentialKind;
  if (harness !== undefined) next.harness = harness;
  if (stopReason !== undefined) next.stopReason = stopReason;
  if (fallbackReason !== undefined) next.fallbackReason = fallbackReason;
  if (failureClass !== undefined) next.failureClass = failureClass;
  if (typeof rec.handoff === "boolean") next.handoff = rec.handoff;
  if (handoffReason !== undefined) next.handoffReason = handoffReason;
  if (githubCalls !== undefined) next.githubCalls = githubCalls;
  if (shellFailed !== undefined) next.shellFailed = shellFailed;
  if (rec.windows !== undefined) next.windows = rec.windows;
  if (turns !== undefined) next.turns = turns;
  if (maxTurns !== undefined) next.maxTurns = maxTurns;
  if (models !== undefined) next.models = models;
  if (inferredCategory !== undefined) next.spendCategory = inferredCategory;
  if (sanitizedEntity.entityKind !== undefined) next.entityKind = sanitizedEntity.entityKind;
  if (sanitizedEntity.entityId !== undefined) next.entityId = sanitizedEntity.entityId;
  return Object.freeze(next);
}

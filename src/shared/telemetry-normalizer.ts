/**
 * Normalization of structured schema telemetry (`run-result`, `lifecycle-event`, `otel`)
 * and artifact JSONL records into canonical console `lane-outcome` events.
 * Zero Node builtins, zero I/O.
 */

import { compactObject } from "./guards.ts";
import { extractDiscloseLimits, extractHarnessProblems } from "./harness-problems.ts";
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
  "pr-devex-latency",
  "pr-review-rounds",
  "release-deployment",
  "silent-revert",
  "eval-baseline",
  "pr-ci-hold",
  "merge-queue",
  "concurrency-sample",
  "pr-merge",
  "perf-check",
  "runner-queue-wait",
  "runner-billing",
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

function isRunResultPayload(rec: Record<string, unknown>): boolean {
  return (
    rec.schemaVersion === 1 &&
    typeof rec.runId === "string" &&
    typeof rec.stage === "string" &&
    asObj(rec.usage) !== null &&
    asObj(rec.cost) !== null
  );
}

function isLifecycleEventPayload(rec: Record<string, unknown>): boolean {
  return (
    typeof rec.eventType === "string" &&
    typeof rec.traceparent === "string" &&
    asObj(rec.runRef) !== null
  );
}

function normalizeOutcomeLikeRecord(
  rec: Record<string, unknown>,
  existingUsage: Record<string, unknown> | null,
  tokenUsage: Record<string, unknown> | null,
): Record<string, unknown> {
  const credentialKind = normalizeCredentialKindField(rec);
  const costSource =
    readTrimmedStr(
      rec.costSource,
      rec.cost_source,
      asObj(rec.cost)?.source,
      tokenUsage?.costSource,
    ) ?? (credentialKind === "oauth-token" ? "subscription-included" : undefined);
  const fallbackReason = readTrimmedStr(
    rec.fallbackReason,
    rec.fallback_reason,
    asObj(rec.fallback)?.reason,
  );
  const laneStr = readTrimmedStr(rec.lane, rec.capability, rec.stage) ?? "";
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
  const problems = extractHarnessProblems(rec);
  const discloseLimits = extractDiscloseLimits(rec);
  return Object.freeze({
    ...next,
    kind: typeof rec.kind === "string" ? rec.kind : "lane-outcome",
    ...compactObject({
      usage: readNormalizedUsage(rec, existingUsage, tokenUsage),
      costUsd: readNonNegNum(rec.costUsd, rec.cost_usd, tokenUsage?.costUsd),
      costSource,
      credential: normalizeCredentialField(rec),
      credentialKind,
      harness: readTrimmedStr(rec.harness),
      stopReason: readTrimmedStr(rec.stopReason, rec.stop_reason),
      fallbackReason,
      failureClass: readTrimmedStr(rec.failureClass, rec.failure_class, rec.class),
      handoff: typeof rec.handoff === "boolean" ? rec.handoff : undefined,
      handoffReason: readTrimmedStr(rec.handoffReason, rec.handoff_reason, fallbackReason),
      githubCalls: readNonNegNum(rec.githubCalls, rec.github_calls),
      shellFailed: readNonNegNum(rec.shellFailed, rec.shell_failed),
      windows: rec.windows,
      turns: readNonNegNum(rec.turns, rec.num_turns, rec.turnsUsed),
      maxTurns: readNonNegNum(rec.maxTurns, rec.max_turns),
      models: normalizeModelsField(rec),
      spendCategory: inferSpendCategory(rec, laneStr),
      entityKind: sanitizedEntity.entityKind,
      entityId: sanitizedEntity.entityId,
      harnessProblems: problems.entries,
      harnessProblemsCount: problems.count,
      discloseLimits,
    }),
  });
}

function isEvalBaselinePayload(rec: Record<string, unknown>): boolean {
  const kind = readTrimmedStr(rec.kind)?.toLowerCase() ?? "";
  if (kind === "eval-result" || kind === "eval-summary" || kind === "eval-baseline") return true;
  const metrics = asObj(rec.metrics);
  const src = metrics ?? rec;
  const hasScore = typeof src.recall === "number" || typeof src.precision === "number";
  const hasEvalShape =
    typeof src.baselinePass === "boolean" ||
    typeof rec.baselinePass === "boolean" ||
    typeof src.casesEvaluated === "number" ||
    typeof rec.casesEvaluated === "number";
  return hasScore && hasEvalShape;
}

function normalizeEvalBaselineRecord(rec: Record<string, unknown>): Record<string, unknown> {
  const metrics = asObj(rec.metrics);
  const src = metrics ?? rec;
  const recall = readNonNegNum(src.recall, rec.recall);
  const precision = readNonNegNum(src.precision, rec.precision);
  const baselinePass =
    typeof rec.baselinePass === "boolean"
      ? rec.baselinePass
      : typeof src.baselinePass === "boolean"
        ? src.baselinePass
        : typeof rec.passed === "boolean"
          ? rec.passed
          : undefined;
  const casesEvaluated = readNonNegNum(
    rec.casesEvaluated,
    src.casesEvaluated,
    rec.totalCases,
    src.totalCases,
    rec.cases,
  );
  const lastRunAt = readTrimmedStr(
    rec.lastRunAt,
    rec.runAt,
    rec.evaluatedAt,
    rec.recordedAt,
    rec.generatedAt,
  );
  return Object.freeze({
    kind: "eval-baseline",
    ...compactObject({
      repository: readTrimmedStr(rec.repository, rec.repo),
      suite: readTrimmedStr(rec.suite, rec.workflow, rec.lane) ?? "eval-review-pipeline",
      runId:
        readTrimmedStr(rec.runId) ??
        (typeof rec.runId === "number" ? String(rec.runId) : undefined),
      recall,
      precision,
      baselinePass,
      casesEvaluated,
      lastRunAt,
      recordedAt: lastRunAt,
    }),
  });
}

/**
 * Normalize schema JSON/JSONL records (`run-result`, `lifecycle-event`, `otel`, `eval-baseline`)
 * and artifact telemetry into canonical console records.
 */
export function normalizeConsoleTelemetryRecord(
  rec: Record<string, unknown>,
): Record<string, unknown> {
  if (Array.isArray(rec.resourceSpans)) return rec;
  if (typeof rec.kind === "string" && NON_OUTCOME_EVENT_KINDS.has(rec.kind)) return rec;
  if (isRunResultPayload(rec)) return normalizeRunResultRecord(rec);
  if (isLifecycleEventPayload(rec)) return normalizeLifecycleEventRecord(rec);
  if (isEvalBaselinePayload(rec)) return normalizeEvalBaselineRecord(rec);

  const tokenUsage = asObj(rec.tokenUsage);
  const existingUsage = asObj(rec.usage);
  const isOutcomeLike =
    rec.kind === "lane-outcome" ||
    tokenUsage !== null ||
    existingUsage !== null ||
    rec.credential !== undefined;
  return isOutcomeLike ? normalizeOutcomeLikeRecord(rec, existingUsage, tokenUsage) : rec;
}

/**
 * Synthetic OTLP span synthesis for completed GitHub Actions workflow runs
 * lacking a richer uploaded OTel telemetry artifact.
 */

import {
  buildAutomationSpanAttributes,
  buildOtlpSpanRecord,
  deriveTraceContext,
  HARNESS_IDS,
  type HarnessId,
  inferWorkTypeForStage,
} from "../../shared/contracts/index.ts";
import { isDeterministicCheckWorkflow } from "../../shared/taxonomy-resolver.ts";

const HARNESS_SET: ReadonlySet<string> = new Set(HARNESS_IDS);
const NANOS_PER_MS = 1_000_000n;

function resolveSyntheticHarness(raw: string | undefined): HarnessId {
  const norm = raw?.trim().toLowerCase() ?? "";
  if (HARNESS_SET.has(norm)) return norm as HarnessId;
  if (norm === "claude") return "claude-code";
  if (norm === "codex") return "codex-cli";
  if (norm === "gemini") return "gemini-cli";
  return "claude-code";
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function extractEntityFromRun(run: Record<string, unknown>, stage: string, repoKey: string) {
  const prs = Array.isArray(run.pull_requests) ? run.pull_requests : [];
  for (const prEntry of prs) {
    const pr = asRecord(prEntry);
    if (typeof pr?.number === "number" && Number.isFinite(pr.number)) {
      return {
        entityKind: "pr",
        entityId: String(pr.number),
        correlateEntity: true,
      };
    }
  }
  const branch = typeof run.head_branch === "string" ? run.head_branch : "";
  const title = typeof run.display_title === "string" ? run.display_title : "";
  const match = /(?:issue[-/]|#)(\d+)\b/iu.exec(branch) ?? /#(\d+)\b/u.exec(title);
  if (match?.[1]) {
    const kind =
      stage === "pr-pipeline" || stage === "unblock" || stage === "merge" ? "pr" : "issue";
    return { entityKind: kind, entityId: match[1], correlateEntity: true };
  }
  return {
    entityKind: stage === "sweep" ? "sweep" : "repo",
    entityId: repoKey,
    correlateEntity: false,
  };
}

function mapOutcomeToSpanStatus(
  outcome: "success" | "failure" | "timeout" | "skip" | "cancellation",
): "pass" | "fail" | "skip" | "cancelled" {
  if (outcome === "success") return "pass";
  if (outcome === "skip") return "skip";
  if (outcome === "cancellation") return "cancelled";
  return "fail";
}

/**
 * Build a deterministic synthetic OTLP span record for a GitHub Actions workflow run.
 */
export function buildSyntheticRunSpan(input: {
  readonly run: Record<string, unknown>;
  readonly mapped: {
    readonly stage: string;
    readonly lane: string;
    readonly capability?: string;
    readonly usesAgentInference?: boolean;
  };
  readonly repoKey: string;
  readonly outcome: "success" | "failure" | "timeout" | "skip" | "cancellation";
  readonly startMs: number | null;
  readonly endMs: number | null;
  readonly observedAt: string;
  readonly defaultHarness?: string;
}) {
  const { run, mapped, repoKey, outcome, startMs, endMs, observedAt } = input;
  const runId = run.id as number;
  const entity = extractEntityFromRun(run, mapped.stage, repoKey);
  const attempt = typeof run.run_attempt === "number" && run.run_attempt >= 1 ? run.run_attempt : 1;
  const spanCtx = deriveTraceContext({
    runId: `${repoKey}:${runId}`,
    runAttempt: attempt,
    stage: `${mapped.stage}:${mapped.lane}`,
  });
  const traceId = entity.correlateEntity
    ? deriveTraceContext({
        runId: `${repoKey}#${entity.entityKind}#${entity.entityId}`,
        runAttempt: 1,
        stage: "lifecycle",
      }).traceId
    : spanCtx.traceId;
  const traceparent = `00-${traceId}-${spanCtx.spanId}-${spanCtx.traceFlags}`;
  const effEndMs = endMs ?? Date.parse(observedAt);
  const effStartMs = startMs !== null && startMs <= effEndMs ? startMs : effEndMs;
  const durationMs = Math.max(0, Math.round(effEndMs - effStartMs));
  const capability = mapped.capability ?? mapped.lane;
  const isError = outcome === "failure" || outcome === "timeout";
  const isDeterministic =
    !(mapped.usesAgentInference ?? true) ||
    isDeterministicCheckWorkflow(capability) ||
    isDeterministicCheckWorkflow(mapped.lane);
  const spanStatus = mapOutcomeToSpanStatus(outcome);
  const baseAttrs = isDeterministic
    ? Object.freeze({
        "automation.stage": mapped.stage,
        "automation.lane": mapped.lane,
        "automation.capability": capability,
        "automation.status": spanStatus,
        "automation.run_id": String(runId),
        "automation.duration_ms": durationMs,
        "automation.repository": repoKey,
        "automation.entity.kind": entity.entityKind,
        "automation.entity.id": entity.entityId,
      })
    : buildAutomationSpanAttributes({
        capability,
        stage: mapped.stage,
        harness: resolveSyntheticHarness(input.defaultHarness),
        provider: "unknown",
        workType: inferWorkTypeForStage(capability),
        capabilityTier: "balanced",
        routingEnforcement: "catalog-enforced",
        stopReason: isError ? "unknown-error" : "completed",
        status: spanStatus,
        runId: String(runId),
        model: "unknown",
        turnsUsed: 0,
        durationMs,
        inputTokens: 0,
        outputTokens: 0,
        entityKind: entity.entityKind,
        entityId: entity.entityId,
        repository: repoKey,
      });
  return buildOtlpSpanRecord({
    traceparent,
    spanName: `${mapped.lane} (${repoKey})`,
    startTimeUnixNano: String(BigInt(Math.max(0, Math.round(effStartMs))) * NANOS_PER_MS),
    endTimeUnixNano: String(BigInt(Math.max(0, Math.round(effEndMs))) * NANOS_PER_MS),
    statusCode: isError ? "ERROR" : "OK",
    attributes: Object.freeze({
      ...baseAttrs,
      "automation.lane": mapped.lane,
      "automation.repository": repoKey,
      "automation.synthetic": true,
      "cicd.pipeline.run.attempt": attempt,
      "automation.entity.kind": entity.entityKind,
      "automation.entity.id": entity.entityId,
    }),
  });
}

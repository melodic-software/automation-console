import { compactObject } from "./guards.ts";
import { normalizeHarnessProblemList } from "./harness-problems.ts";
import { sanitizeClosedTokenKey, sanitizeCredentialToken } from "./kpi-types.ts";
import { normalizeOutcomeToken } from "./telemetry-normalizer.ts";

interface ConsoleOutcomeUsage {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheCreation?: number | undefined;
}

export interface ConsoleOutcomeEvent {
  readonly schemaVersion: 1;
  readonly kind: "lane-outcome";
  readonly recordedAt: string;
  readonly lane: string;
  readonly stage: string;
  readonly legId?: string | undefined;
  readonly outcome: "success" | "failure" | "timeout" | "skip" | "cancellation";
  readonly failureClass?: string | undefined;
  readonly handoff?: boolean | undefined;
  readonly handoffReason?: string | undefined;
  readonly fallbackReason?: string | undefined;
  readonly stopReason?: string | undefined;
  readonly credential?: string | undefined;
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId?: string | undefined;
  readonly runId?: number | string | undefined;
  readonly runAttempt?: number | undefined;
  readonly entityKind?: string | undefined;
  readonly entityId?: string | undefined;
  readonly durationMs?: number | undefined;
  readonly turns?: number | undefined;
  readonly maxTurns?: number | undefined;
  readonly effort?: string | undefined;
  readonly models?: readonly string[] | undefined;
  readonly usage?: ConsoleOutcomeUsage | undefined;
  readonly costUsd?: number | undefined;
  readonly harnessProblems?: readonly string[] | number | undefined;
  readonly harnessProblemsCount?: number | undefined;
}

export interface ConsoleOutcomeEventInput {
  readonly lane: string;
  readonly stage: string;
  readonly legId?: string | null | undefined;
  readonly outcome:
    | "success"
    | "failure"
    | "timeout"
    | "skip"
    | "skipped"
    | "cancellation"
    | "cancelled";
  readonly failureClass?: string | null | undefined;
  readonly handoff?: boolean | null | undefined;
  readonly handoffReason?: string | null | undefined;
  readonly fallbackReason?: string | null | undefined;
  readonly stopReason?: string | null | undefined;
  readonly credential?: string | null | undefined;
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId?: string | null | undefined;
  readonly runId?: number | string | null | undefined;
  readonly runAttempt?: number | string | null | undefined;
  readonly entityKind?: string | null | undefined;
  readonly entityId?: string | number | null | undefined;
  readonly durationMs?: number | null | undefined;
  readonly turns?: number | null | undefined;
  readonly maxTurns?: number | null | undefined;
  readonly effort?: string | null | undefined;
  readonly models?: readonly string[] | undefined;
  readonly inputTokens?: number | null | undefined;
  readonly outputTokens?: number | null | undefined;
  readonly cacheReadTokens?: number | null | undefined;
  readonly cacheCreationTokens?: number | null | undefined;
  readonly costUsd?: number | null | undefined;
  readonly harnessProblems?: readonly string[] | number | null | undefined;
  readonly harnessProblemsCount?: number | null | undefined;
  readonly recordedAt: string;
}

function buildHarnessProblemFields(
  rawProblems: ConsoleOutcomeEventInput["harnessProblems"],
  rawCount: number | null | undefined,
): {
  readonly harnessProblems?: readonly string[] | number;
  readonly harnessProblemsCount?: number;
} {
  const explicitCount =
    typeof rawCount === "number" && Number.isSafeInteger(rawCount) && rawCount >= 0
      ? rawCount
      : undefined;
  if (Array.isArray(rawProblems)) {
    const normalized = normalizeHarnessProblemList(rawProblems) ?? Object.freeze([]);
    const count = Math.max(normalized.length, explicitCount ?? 0);
    return {
      harnessProblems: normalized,
      ...(count > 0 || explicitCount !== undefined ? { harnessProblemsCount: count } : {}),
    };
  }
  if (typeof rawProblems === "number" && Number.isSafeInteger(rawProblems) && rawProblems >= 0) {
    return {
      harnessProblems: rawProblems,
      ...(explicitCount === undefined
        ? {}
        : { harnessProblemsCount: Math.max(rawProblems, explicitCount) }),
    };
  }
  return explicitCount === undefined ? {} : { harnessProblemsCount: explicitCount };
}

function normalizeRunIdValue(raw: number | string | null | undefined): number | string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === "number") return raw;
  return /^\d+$/u.test(raw) ? Number(raw) : raw;
}

function buildUsageField(input: ConsoleOutcomeEventInput): ConsoleOutcomeUsage | undefined {
  const hasUsage =
    typeof input.inputTokens === "number" ||
    typeof input.outputTokens === "number" ||
    typeof input.cacheReadTokens === "number" ||
    typeof input.cacheCreationTokens === "number";
  if (!hasUsage) return undefined;
  return Object.freeze({
    input: input.inputTokens ?? 0,
    output: input.outputTokens ?? 0,
    cacheRead: input.cacheReadTokens ?? 0,
    ...(typeof input.cacheCreationTokens === "number"
      ? { cacheCreation: input.cacheCreationTokens }
      : {}),
  });
}

function buildOptionalOutcomeMetadata(
  input: ConsoleOutcomeEventInput,
): Partial<ConsoleOutcomeEvent> {
  const legId = typeof input.legId === "string" ? input.legId.trim() : "";
  const runId = normalizeRunIdValue(input.runId);
  return compactObject({
    legId: legId || undefined,
    failureClass: input.failureClass || undefined,
    handoff: typeof input.handoff === "boolean" ? input.handoff : undefined,
    handoffReason: sanitizeClosedTokenKey(input.handoffReason) || undefined,
    fallbackReason: sanitizeClosedTokenKey(input.fallbackReason) || undefined,
    stopReason: sanitizeClosedTokenKey(input.stopReason) || undefined,
    credential: sanitizeCredentialToken(input.credential) || undefined,
    parentSpanId: input.parentSpanId || undefined,
    runId,
    runAttempt: input.runAttempt == null ? undefined : Number(input.runAttempt),
    entityKind: input.entityKind || undefined,
    entityId: input.entityId == null ? undefined : String(input.entityId),
    effort: sanitizeClosedTokenKey(input.effort) || undefined,
  });
}

function buildOptionalOutcomeMetrics(
  input: ConsoleOutcomeEventInput,
): Partial<ConsoleOutcomeEvent> {
  const usage = buildUsageField(input);
  return {
    ...(typeof input.durationMs === "number" ? { durationMs: input.durationMs } : {}),
    ...(typeof input.turns === "number" ? { turns: input.turns } : {}),
    ...(typeof input.maxTurns === "number" ? { maxTurns: input.maxTurns } : {}),
    ...(Array.isArray(input.models) && input.models.length > 0
      ? { models: Object.freeze(input.models.slice(0, 8)) }
      : {}),
    ...(usage ? { usage } : {}),
    ...(typeof input.costUsd === "number" ? { costUsd: input.costUsd } : {}),
    ...buildHarnessProblemFields(input.harnessProblems, input.harnessProblemsCount),
  };
}

export function buildConsoleOutcomeEvent(input: ConsoleOutcomeEventInput): ConsoleOutcomeEvent {
  return Object.freeze({
    schemaVersion: 1 as const,
    kind: "lane-outcome" as const,
    recordedAt: input.recordedAt,
    lane: input.lane,
    stage: input.stage,
    outcome: normalizeOutcomeToken(input.outcome),
    traceId: input.traceId,
    spanId: input.spanId,
    ...buildOptionalOutcomeMetadata(input),
    ...buildOptionalOutcomeMetrics(input),
  });
}

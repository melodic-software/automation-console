import { compactObject } from "./guards.ts";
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
  readonly harnessProblems?: number | undefined;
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
  readonly harnessProblems?: number | null | undefined;
  readonly recordedAt: string;
}

function normalizeRunIdValue(raw: number | string | null | undefined): number | string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === "number") return raw;
  return /^\d+$/u.test(raw) ? Number(raw) : raw;
}

function presentText(raw: string | null | undefined): string | undefined {
  return raw || undefined;
}

function presentToken(raw: unknown): string | undefined {
  return sanitizeClosedTokenKey(raw) ?? undefined;
}

function presentNumber(raw: number | null | undefined): number | undefined {
  return typeof raw === "number" ? raw : undefined;
}

function presentModels(models: readonly string[] | undefined): readonly string[] | undefined {
  return Array.isArray(models) && models.length > 0 ? Object.freeze(models.slice(0, 8)) : undefined;
}

function presentCount(raw: number | null | undefined): number | undefined {
  const count = presentNumber(raw);
  return count !== undefined && Number.isSafeInteger(count) && count >= 0 ? count : undefined;
}

function buildOutcomeUsage(input: ConsoleOutcomeEventInput): ConsoleOutcomeUsage | undefined {
  const { inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens } = input;
  const reported = [inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens];
  if (!reported.some((tokens) => typeof tokens === "number")) return undefined;
  return Object.freeze({
    input: inputTokens ?? 0,
    output: outputTokens ?? 0,
    cacheRead: cacheReadTokens ?? 0,
    ...compactObject({ cacheCreation: presentNumber(cacheCreationTokens) }),
  });
}

export function buildConsoleOutcomeEvent(input: ConsoleOutcomeEventInput): ConsoleOutcomeEvent {
  const { runAttempt, entityId } = input;
  return Object.freeze({
    schemaVersion: 1 as const,
    kind: "lane-outcome" as const,
    recordedAt: input.recordedAt,
    lane: input.lane,
    stage: input.stage,
    ...compactObject({ legId: presentText(input.legId?.trim()) }),
    outcome: normalizeOutcomeToken(input.outcome),
    ...compactObject({
      failureClass: presentText(input.failureClass),
      handoff: input.handoff ?? undefined,
      handoffReason: presentToken(input.handoffReason),
      fallbackReason: presentToken(input.fallbackReason),
      stopReason: presentToken(input.stopReason),
      credential: presentText(sanitizeCredentialToken(input.credential)),
    }),
    traceId: input.traceId,
    spanId: input.spanId,
    ...compactObject({
      parentSpanId: presentText(input.parentSpanId),
      runId: normalizeRunIdValue(input.runId),
      runAttempt: runAttempt === undefined || runAttempt === null ? undefined : Number(runAttempt),
      entityKind: presentText(input.entityKind),
      entityId: entityId === undefined || entityId === null ? undefined : String(entityId),
      durationMs: presentNumber(input.durationMs),
      turns: presentNumber(input.turns),
      maxTurns: presentNumber(input.maxTurns),
      effort: presentToken(input.effort),
      models: presentModels(input.models),
      usage: buildOutcomeUsage(input),
      costUsd: presentNumber(input.costUsd),
      harnessProblems: presentCount(input.harnessProblems),
    }),
  });
}

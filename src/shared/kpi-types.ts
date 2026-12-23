import { SECRET_LIKE_PATTERN } from "./contracts/telemetry.ts";
import type { EnterpriseActionsSpendSummary } from "./enterprise-actions-spend.ts";
import type {
  ComputedKpiPostMergeRevert,
  KpiDevExLatency,
  KpiEvalBaselines,
  KpiPostMergeRevert,
  KpiReviewRounds,
} from "./kpi-devex-types.ts";
import type { KpiSpendCategory } from "./registry-types.ts";
import { resolveSpendCategory } from "./taxonomy-resolver.ts";

export * from "./kpi-devex-types.ts";
export type { KpiSpendCategory };

export interface KpiCategorySpend {
  readonly costUsd: number;
  readonly runs: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheCreationTokens: number;
}

export interface KpiSpendByCategory {
  readonly automation: KpiCategorySpend;
  readonly evals: KpiCategorySpend;
  readonly maintenance: KpiCategorySpend;
}

export interface KpiLaneSpend {
  readonly lane: string;
  readonly category: KpiSpendCategory;
  readonly costUsd: number;
  readonly runs: number;
  readonly failedRuns: number;
  readonly maxTurnsCount: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheCreationTokens: number;
}

export interface KpiCredentialSpend {
  readonly costUsd: number;
  readonly runs: number;
  readonly handoffs: number;
}

export interface KpiModelSpend {
  readonly costUsd: number;
  readonly runs: number;
}

export interface KpiRunnerOsBilling {
  readonly totalMs: number;
  readonly runs: number;
}

export interface KpiRunnerBillingSummary {
  readonly totalBillableMs: number;
  readonly runCount: number;
  readonly byOs: Readonly<Record<string, KpiRunnerOsBilling>>;
}

export interface SpendBreakdownSummary {
  readonly totalCostUsd: number;
  readonly meteredCostUsd?: number;
  readonly subscriptionIncludedCostUsd?: number;
  readonly totalInputTokens: number;
  readonly totalOutputTokens: number;
  readonly totalCacheReadTokens: number;
  readonly totalCacheCreationTokens: number;
  readonly totalReasoningTokens?: number;
  readonly spendByCategory: KpiSpendByCategory;
  readonly spendByLane: readonly KpiLaneSpend[];
  readonly spendByCredential: Readonly<Record<string, KpiCredentialSpend>>;
  readonly spendByModel: Readonly<Record<string, KpiModelSpend>>;
  readonly runnerBilling?: KpiRunnerBillingSummary | undefined;
  readonly enterpriseActionsSpend?: EnterpriseActionsSpendSummary | undefined;
}

export interface KpiRepoWasteEntry {
  readonly count: number;
  readonly costUsd: number;
}

export interface KpiWasteSummary {
  readonly maxTurnsCount: number;
  readonly maxTurnsCostUsd: number;
  readonly fallbackHandoffCount: number;
  readonly fallbackCostUsd: number;
  readonly failedRunCostUsd: number;
  readonly handoffReasons: Readonly<Record<string, number>>;
  readonly maxTurnsByRepo?: Readonly<Record<string, KpiRepoWasteEntry>> | undefined;
}

export interface KpiSpendBreakdowns {
  readonly spendByCategory: KpiSpendByCategory;
  readonly spendByLane: readonly KpiLaneSpend[];
  readonly spendByCredential: Readonly<Record<string, KpiCredentialSpend>>;
  readonly spendByModel: Readonly<Record<string, KpiModelSpend>>;
  readonly wasteSummary: KpiWasteSummary;
}

export interface SpendRecordMetrics {
  readonly workflowRunKey: string | null;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheCreationTokens: number;
  readonly costUsd: number;
}

export interface KpiRollup {
  readonly schemaVersion: 1;
  readonly generatedAt: string;
  readonly e2eLeadTime: {
    readonly count: number;
    readonly p50Ms: number | null;
    readonly p90Ms: number | null;
    readonly minMs: number | null;
    readonly maxMs: number | null;
  };
  readonly workflowSkipRepeat: {
    readonly totalRuns: number;
    readonly skippedRuns: number;
    readonly skipRate: number;
    readonly repeatRuns: number;
    readonly repeatRate: number;
  };
  readonly prCiHoldChurn: {
    readonly totalPrs: number;
    readonly ciHoldEvents: number;
    readonly rechecksAfterHold: number;
    readonly churnRate: number;
  };
  readonly mergeQueue: {
    readonly enqueuedCount: number;
    readonly evictedCount: number;
    readonly evictionRate: number;
    readonly residencyP50Ms: number | null;
    readonly residencyP90Ms: number | null;
  };
  readonly concurrencySaturation: {
    readonly samples: number;
    readonly maxActiveSlots: number;
    readonly maxConcurrent: number;
    readonly avgUtilization: number;
    readonly saturatedCount: number;
    readonly saturationRate: number;
  };
  readonly tokenUsage: {
    readonly totalInputTokens: number;
    readonly totalOutputTokens: number;
    readonly totalCacheReadTokens: number;
    readonly totalCacheCreationTokens?: number | undefined;
    readonly totalReasoningTokens?: number | undefined;
    readonly peakLegTokens: number;
    readonly peakRunTokens: number;
    readonly peakContextTokens?: number | undefined;
    readonly totalCostUsd: number;
    readonly meteredCostUsd?: number | undefined;
    readonly subscriptionIncludedCostUsd?: number | undefined;
  };
  readonly autonomousMerge: {
    readonly totalMerges: number;
    readonly autonomousMerges: number;
    readonly humanAssistedMerges: number;
    readonly autonomousMergeShare: number;
    readonly laneEligibleMerges: number;
    readonly laneEligibleAutonomousMerges: number;
    readonly laneEligibleManualMerges: number;
    readonly humanAuthoredMerges: number;
    readonly laneEligibleAutonomousMergeShare: number;
  };
  readonly postMergeRevert: KpiPostMergeRevert;
  readonly perfBudget: {
    readonly checksCount: number;
    readonly budgetBreaches: number;
    readonly maxDurationMs: number | null;
    readonly p95DurationMs: number | null;
    readonly budgetMs: number;
  };
  readonly devexLatency?: KpiDevExLatency | undefined;
  readonly reviewRounds?: KpiReviewRounds | undefined;
  readonly evalBaselines?: KpiEvalBaselines | undefined;
  readonly spendByCategory?: KpiSpendByCategory | undefined;
  readonly spendByLane?: readonly KpiLaneSpend[] | undefined;
  readonly spendByCredential?: Readonly<Record<string, KpiCredentialSpend>> | undefined;
  readonly spendByModel?: Readonly<Record<string, KpiModelSpend>> | undefined;
  readonly wasteSummary?: KpiWasteSummary | undefined;
  readonly runnerBilling?: KpiRunnerBillingSummary | undefined;
}

export interface ComputedKpiRollup extends KpiRollup {
  readonly tokenUsage: KpiRollup["tokenUsage"] & {
    readonly totalCacheCreationTokens: number;
    readonly totalReasoningTokens: number;
    readonly meteredCostUsd: number;
    readonly subscriptionIncludedCostUsd: number;
  };
  readonly postMergeRevert: ComputedKpiPostMergeRevert;
  readonly devexLatency: KpiDevExLatency;
  readonly reviewRounds: KpiReviewRounds;
  readonly evalBaselines: KpiEvalBaselines;
  readonly spendByCategory: KpiSpendByCategory;
  readonly spendByLane: readonly KpiLaneSpend[];
  readonly spendByCredential: Readonly<Record<string, KpiCredentialSpend>>;
  readonly spendByModel: Readonly<Record<string, KpiModelSpend>>;
  readonly wasteSummary: KpiWasteSummary;
}

const SAFE_CREDENTIAL_PATTERN = /^[A-Za-z][A-Za-z0-9_.-]{0,99}$/u;
const CLOSED_TOKEN_PATTERN = /^[a-z0-9][a-z0-9_:-]{0,63}$/iu;

export function roundUsd(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

export function ratio(numerator: number, denominator: number): number {
  if (denominator <= 0) return 0;
  return Math.round((numerator / denominator) * 10_000) / 10_000;
}

export function maxOf(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  let best = values[0] as number;
  for (let i = 1; i < values.length; i += 1) {
    const v = values[i] as number;
    if (v > best) best = v;
  }
  return best;
}

export function sanitizeCredentialToken(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!SAFE_CREDENTIAL_PATTERN.test(trimmed)) return null;
  if (SECRET_LIKE_PATTERN.test(trimmed)) {
    return null;
  }
  return trimmed;
}

export function sanitizeClosedTokenKey(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return CLOSED_TOKEN_PATTERN.test(trimmed) ? trimmed : null;
}

export function classifySpendCategory(
  lane: string,
  stage = "",
  explicitCategory?: unknown,
): KpiSpendCategory {
  return resolveSpendCategory({ lane, stage, explicitCategory });
}

export function readCredentialName(ev: Record<string, unknown>): string | null {
  const rawCred = ev.credential;
  if (typeof rawCred === "string") {
    const safe = sanitizeCredentialToken(rawCred);
    if (safe) return safe;
  } else if (rawCred !== null && typeof rawCred === "object" && !Array.isArray(rawCred)) {
    const obj = rawCred as Record<string, unknown>;
    const safe =
      sanitizeCredentialToken(obj.secret) ??
      sanitizeCredentialToken(obj.role) ??
      sanitizeCredentialToken(obj.kind);
    if (safe) return safe;
  }
  return (
    sanitizeCredentialToken(ev.credentialSecretName) ??
    sanitizeCredentialToken(ev.credential_secret_name) ??
    sanitizeCredentialToken(ev.credentialRef)
  );
}

const SYNTHETIC_MODEL_NAMES = new Set(["<synthetic>", "synthetic", "best", "auto", "default"]);

function addRealModel(out: Set<string>, raw: unknown): void {
  if (typeof raw !== "string") return;
  const trimmed = raw.trim();
  if (trimmed !== "" && !SYNTHETIC_MODEL_NAMES.has(trimmed.toLowerCase())) out.add(trimmed);
}

export function readModels(ev: Record<string, unknown>): string[] {
  const out = new Set<string>();
  const source = Array.isArray(ev.models)
    ? ev.models
    : Array.isArray(ev.modelsUsed)
      ? ev.modelsUsed
      : null;
  if (source === null) {
    addRealModel(out, ev.model);
  } else {
    for (const item of source) addRealModel(out, item);
  }
  return [...out];
}

export function readLowerToken(value: unknown): string {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

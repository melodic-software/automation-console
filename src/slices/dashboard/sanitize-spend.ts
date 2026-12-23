import {
  type ComputedKpiRollup,
  type KpiCategorySpend,
  type KpiCredentialSpend,
  type KpiLaneSpend,
  type KpiModelSpend,
  type KpiRunnerBillingSummary,
  type KpiRunnerOsBilling,
  type KpiSpendByCategory,
  type KpiSpendCategory,
  type KpiWasteSummary,
  roundUsd,
  sanitizeCredentialToken,
} from "../../shared/kpi-types.ts";
import type { SpendBreakdownSummary } from "../../shared/types.ts";
import { asRecord, collectByKey, collectRecords, nonNegInt, nonNegNum } from "./coerce.ts";

const VALID_CATEGORIES = new Set<KpiSpendCategory>(["automation", "evals", "maintenance"]);

const trimKey = (key: string): string => key.trim();

function nonNegUsd(value: unknown): number {
  return roundUsd(nonNegNum(value));
}

function sanitizeCategorySpend(raw: unknown): KpiCategorySpend {
  const c = asRecord(raw);
  return Object.freeze({
    costUsd: nonNegUsd(c.costUsd),
    runs: nonNegInt(c.runs),
    inputTokens: nonNegInt(c.inputTokens),
    outputTokens: nonNegInt(c.outputTokens),
    cacheReadTokens: nonNegInt(c.cacheReadTokens),
    cacheCreationTokens: nonNegInt(c.cacheCreationTokens),
  });
}

function sanitizeSpendByCategory(raw: unknown): KpiSpendByCategory {
  const obj = asRecord(raw);
  return Object.freeze({
    automation: sanitizeCategorySpend(obj.automation),
    evals: sanitizeCategorySpend(obj.evals),
    maintenance: sanitizeCategorySpend(obj.maintenance),
  });
}

function sanitizeSpendByLane(raw: unknown): readonly KpiLaneSpend[] {
  return collectRecords<KpiLaneSpend>(
    raw,
    (r) => {
      const lane = typeof r.lane === "string" ? r.lane.trim() : "";
      if (!lane) return null;
      const rawCat =
        typeof r.category === "string" ? (r.category.trim() as KpiSpendCategory) : "automation";
      const category: KpiSpendCategory = VALID_CATEGORIES.has(rawCat) ? rawCat : "automation";
      return {
        lane,
        category,
        costUsd: nonNegUsd(r.costUsd),
        runs: nonNegInt(r.runs),
        failedRuns: nonNegInt(r.failedRuns),
        maxTurnsCount: nonNegInt(r.maxTurnsCount),
        inputTokens: nonNegInt(r.inputTokens),
        outputTokens: nonNegInt(r.outputTokens),
        cacheReadTokens: nonNegInt(r.cacheReadTokens),
        cacheCreationTokens: nonNegInt(r.cacheCreationTokens),
      };
    },
    (a, b) => b.costUsd - a.costUsd || b.runs - a.runs || a.lane.localeCompare(b.lane),
  );
}

function sanitizeSpendByCredential(raw: unknown): Readonly<Record<string, KpiCredentialSpend>> {
  return collectByKey(raw, sanitizeCredentialToken, (value) => {
    const rec = asRecord(value);
    return {
      costUsd: nonNegUsd(rec.costUsd),
      runs: nonNegInt(rec.runs),
      handoffs: nonNegInt(rec.handoffs),
    };
  });
}

function sanitizeSpendByModel(raw: unknown): Readonly<Record<string, KpiModelSpend>> {
  return collectByKey(raw, trimKey, (value) => {
    const rec = asRecord(value);
    return { costUsd: nonNegUsd(rec.costUsd), runs: nonNegInt(rec.runs) };
  });
}

function sanitizeWasteSummary(raw: unknown): KpiWasteSummary {
  const w = asRecord(raw);
  const handoffReasons = collectByKey(w.handoffReasons, trimKey, (value) => {
    const count = nonNegInt(value);
    return count > 0 ? count : null;
  });
  const maxTurnsByRepo = collectByKey(
    w.maxTurnsByRepo,
    trimKey,
    (value) => {
      const rec = asRecord(value);
      const count = nonNegInt(rec.count);
      return count > 0 ? { count, costUsd: nonNegUsd(rec.costUsd) } : null;
    },
    (a, b) => b[1].count - a[1].count || b[1].costUsd - a[1].costUsd || a[0].localeCompare(b[0]),
  );

  return Object.freeze({
    maxTurnsCount: nonNegInt(w.maxTurnsCount),
    maxTurnsCostUsd: nonNegUsd(w.maxTurnsCostUsd),
    fallbackHandoffCount: nonNegInt(w.fallbackHandoffCount),
    fallbackCostUsd: nonNegUsd(w.fallbackCostUsd),
    failedRunCostUsd: nonNegUsd(w.failedRunCostUsd),
    handoffReasons,
    ...(Object.keys(maxTurnsByRepo).length > 0 ? { maxTurnsByRepo } : {}),
  });
}

function sanitizeRunnerBilling(raw: unknown): KpiRunnerBillingSummary | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = asRecord(raw);
  const runCount = nonNegInt(r.runCount);
  const rawByOs = asRecord(r.byOs);
  const osEntries: [string, KpiRunnerOsBilling][] = [];
  let sumOsMs = 0;
  for (const [key, val] of Object.entries(rawByOs)) {
    const cleanKey = key.trim().toUpperCase();
    if (!cleanKey) continue;
    const rec = asRecord(val);
    const totalMs = nonNegInt(rec.totalMs);
    const runs = nonNegInt(rec.runs);
    if (totalMs > 0 || runs > 0) {
      sumOsMs += totalMs;
      osEntries.push([cleanKey, Object.freeze({ totalMs, runs })]);
    }
  }
  const totalBillableMs = Math.max(sumOsMs, nonNegInt(r.totalBillableMs));
  if (runCount === 0 && totalBillableMs === 0) return undefined;
  osEntries.sort((a, b) => b[1].totalMs - a[1].totalMs || a[0].localeCompare(b[0]));
  return Object.freeze({
    totalBillableMs,
    runCount,
    byOs: Object.freeze(Object.fromEntries(osEntries)),
  });
}

export function sanitizeSpendBreakdowns(rawRollup: Record<string, unknown>) {
  const runnerBilling = sanitizeRunnerBilling(rawRollup.runnerBilling);
  return Object.freeze({
    spendByCategory: sanitizeSpendByCategory(rawRollup.spendByCategory),
    spendByLane: sanitizeSpendByLane(rawRollup.spendByLane),
    spendByCredential: sanitizeSpendByCredential(rawRollup.spendByCredential),
    spendByModel: sanitizeSpendByModel(rawRollup.spendByModel),
    wasteSummary: sanitizeWasteSummary(rawRollup.wasteSummary),
    ...(runnerBilling === undefined ? {} : { runnerBilling }),
  });
}

export function buildSanitizedSpendBreakdown(rollup: ComputedKpiRollup): SpendBreakdownSummary {
  return Object.freeze({
    totalCostUsd: rollup.tokenUsage.totalCostUsd,
    meteredCostUsd: rollup.tokenUsage.meteredCostUsd,
    subscriptionIncludedCostUsd: rollup.tokenUsage.subscriptionIncludedCostUsd,
    totalInputTokens: rollup.tokenUsage.totalInputTokens,
    totalOutputTokens: rollup.tokenUsage.totalOutputTokens,
    totalCacheReadTokens: rollup.tokenUsage.totalCacheReadTokens,
    totalCacheCreationTokens: rollup.tokenUsage.totalCacheCreationTokens,
    totalReasoningTokens: rollup.tokenUsage.totalReasoningTokens,
    spendByCategory: rollup.spendByCategory,
    spendByLane: rollup.spendByLane,
    spendByCredential: rollup.spendByCredential,
    spendByModel: rollup.spendByModel,
    ...(rollup.runnerBilling === undefined ? {} : { runnerBilling: rollup.runnerBilling }),
  });
}

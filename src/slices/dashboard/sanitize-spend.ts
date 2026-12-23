/**
 * Strict boundary coercion for spend and waste KPI breakdowns in dashboard snapshots.
 * Zero I/O. Coerces all numerics to non-negative finite values and strips raw secret-like
 * credential keys so untrusted JSON can never leak secrets or `NaN`/`undefined`.
 */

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
import { asRecord, nonNegInt, nonNegNum } from "./coerce.ts";

const VALID_CATEGORIES = new Set<KpiSpendCategory>(["automation", "evals", "maintenance"]);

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
  if (!Array.isArray(raw)) return Object.freeze([]);
  const out: KpiLaneSpend[] = [];
  for (const entry of raw) {
    const r = asRecord(entry);
    const lane = typeof r.lane === "string" ? r.lane.trim() : "";
    if (!lane) continue;
    const rawCat =
      typeof r.category === "string" ? (r.category.trim() as KpiSpendCategory) : "automation";
    const category: KpiSpendCategory = VALID_CATEGORIES.has(rawCat) ? rawCat : "automation";
    out.push(
      Object.freeze({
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
      }),
    );
  }
  out.sort((a, b) => b.costUsd - a.costUsd || b.runs - a.runs || a.lane.localeCompare(b.lane));
  return Object.freeze(out);
}

function sanitizeSpendByCredential(raw: unknown): Readonly<Record<string, KpiCredentialSpend>> {
  const obj = asRecord(raw);
  const entries: [string, KpiCredentialSpend][] = [];
  for (const [key, val] of Object.entries(obj)) {
    const safeKey = sanitizeCredentialToken(key);
    if (!safeKey) continue;
    const rec = asRecord(val);
    entries.push([
      safeKey,
      Object.freeze({
        costUsd: nonNegUsd(rec.costUsd),
        runs: nonNegInt(rec.runs),
        handoffs: nonNegInt(rec.handoffs),
      }),
    ]);
  }
  entries.sort(([a], [b]) => a.localeCompare(b));
  return Object.freeze(Object.fromEntries(entries));
}

function sanitizeSpendByModel(raw: unknown): Readonly<Record<string, KpiModelSpend>> {
  const obj = asRecord(raw);
  const entries: [string, KpiModelSpend][] = [];
  for (const [key, val] of Object.entries(obj)) {
    const model = key.trim();
    if (!model) continue;
    const rec = asRecord(val);
    entries.push([
      model,
      Object.freeze({
        costUsd: nonNegUsd(rec.costUsd),
        runs: nonNegInt(rec.runs),
      }),
    ]);
  }
  entries.sort(([a], [b]) => a.localeCompare(b));
  return Object.freeze(Object.fromEntries(entries));
}

function sanitizeWasteSummary(raw: unknown): KpiWasteSummary {
  const w = asRecord(raw);
  const rawReasons = asRecord(w.handoffReasons);
  const reasonEntries: [string, number][] = [];
  for (const [key, val] of Object.entries(rawReasons)) {
    const cleanKey = key.trim();
    if (!cleanKey) continue;
    const count = nonNegInt(val);
    if (count > 0) reasonEntries.push([cleanKey, count]);
  }
  reasonEntries.sort(([a], [b]) => a.localeCompare(b));

  const rawByRepo = asRecord(w.maxTurnsByRepo);
  const repoEntries: [string, { readonly count: number; readonly costUsd: number }][] = [];
  for (const [repoKey, val] of Object.entries(rawByRepo)) {
    const cleanRepo = repoKey.trim();
    if (!cleanRepo) continue;
    const rec = asRecord(val);
    const count = nonNegInt(rec.count);
    if (count > 0) {
      repoEntries.push([cleanRepo, Object.freeze({ count, costUsd: nonNegUsd(rec.costUsd) })]);
    }
  }
  repoEntries.sort(
    (a, b) => b[1].count - a[1].count || b[1].costUsd - a[1].costUsd || a[0].localeCompare(b[0]),
  );

  return Object.freeze({
    maxTurnsCount: nonNegInt(w.maxTurnsCount),
    maxTurnsCostUsd: nonNegUsd(w.maxTurnsCostUsd),
    fallbackHandoffCount: nonNegInt(w.fallbackHandoffCount),
    fallbackCostUsd: nonNegUsd(w.fallbackCostUsd),
    failedRunCostUsd: nonNegUsd(w.failedRunCostUsd),
    handoffReasons: Object.freeze(Object.fromEntries(reasonEntries)),
    ...(repoEntries.length > 0
      ? { maxTurnsByRepo: Object.freeze(Object.fromEntries(repoEntries)) }
      : {}),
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

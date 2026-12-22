/**
 * Pure stateful accumulator for FIG D eval-review-pipeline baselines and
 * FIG E revert/fix-forward finalization helpers. Zero Node builtins, zero I/O.
 */

import type {
  ComputedKpiPostMergeRevert,
  KpiEvalBaselineSuite,
  KpiEvalBaselines,
  KpiRepoRevertRework,
  KpiRevertTrendBucket,
} from "./kpi-devex-types.ts";

export interface RepoRevertBucket {
  totalMerges: number;
  explicitReverts: number;
  labeledReverts: number;
  silentReverts: number;
  revertedMerges: number;
  fixForwardMerges: number;
}

interface EvalSuiteBucket {
  readonly suite: string;
  readonly repository: string;
  recall: number | null;
  precision: number | null;
  baselinePass: boolean | null;
  casesEvaluated: number;
  lastRunAt: string | null;
  runCount: number;
}

interface ParsedEvalSample {
  readonly key: string;
  readonly suite: string;
  readonly repository: string;
  readonly recall: number | null;
  readonly precision: number | null;
  readonly baselinePass: boolean | null;
  readonly casesEvaluated: number;
  readonly lastRunAt: string | null;
}

function ratio4(numerator: number, denominator: number): number {
  if (denominator <= 0) return 0;
  return Math.round((numerator / denominator) * 10_000) / 10_000;
}

function per1k(numerator: number, denominator: number): number {
  if (denominator <= 0) return 0;
  return Math.round((numerator / denominator) * 100_000) / 100;
}

export function readNonNegFinite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function readUnitRatio(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) return null;
  return Math.round(value * 10_000) / 10_000;
}

export function readTrimmed(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function readRepoName(ev: Record<string, unknown>): string {
  const raw = readTrimmed(ev.repository) || readTrimmed(ev.repo);
  return raw && raw.toLowerCase() !== "unknown" ? raw : "unknown";
}

function extractEvalPayload(ev: Record<string, unknown>): Record<string, unknown> | null {
  if (ev.kind === "eval-baseline") return ev;
  const nested = ev.evalMetrics ?? ev.evalBaseline;
  if (nested && typeof nested === "object" && !Array.isArray(nested)) {
    return { ...ev, ...(nested as Record<string, unknown>) };
  }
  const hasEvalMetrics =
    typeof ev.recall === "number" ||
    typeof ev.precision === "number" ||
    typeof ev.baselinePass === "boolean" ||
    typeof ev.casesEvaluated === "number";
  return hasEvalMetrics ? ev : null;
}

function toRepoRevertEntry(repository: string, b: RepoRevertBucket): KpiRepoRevertRework {
  const totalReverts = b.revertedMerges + b.silentReverts;
  return Object.freeze({
    repository,
    totalMerges: b.totalMerges,
    explicitReverts: b.explicitReverts,
    labeledReverts: b.labeledReverts,
    silentReverts: b.silentReverts,
    totalReverts,
    revertRate: ratio4(totalReverts, b.totalMerges),
    revertRatePer1k: per1k(totalReverts, b.totalMerges),
    fixForwardMerges: b.fixForwardMerges,
    fixForwardRate: ratio4(b.fixForwardMerges, b.totalMerges),
  });
}

function toWindowRevertEntry(win: string, b: RepoRevertBucket): KpiRevertTrendBucket {
  const totalReverts = b.revertedMerges + b.silentReverts;
  return Object.freeze({
    window: win,
    totalMerges: b.totalMerges,
    totalReverts,
    explicitReverts: b.explicitReverts,
    labeledReverts: b.labeledReverts,
    silentReverts: b.silentReverts,
    revertRatePer1k: per1k(totalReverts, b.totalMerges),
    fixForwardMerges: b.fixForwardMerges,
    fixForwardRate: ratio4(b.fixForwardMerges, b.totalMerges),
  });
}

/** Finalize org-wide, per-repo, and monthly trend revert/fix-forward metrics. */
export function finalizeRevertBuckets(
  totals: RepoRevertBucket,
  revertsByRepo: ReadonlyMap<string, RepoRevertBucket>,
  revertsByWindow: ReadonlyMap<string, RepoRevertBucket>,
): ComputedKpiPostMergeRevert {
  const byRepo = [...revertsByRepo.entries()]
    .map(([repo, b]) => toRepoRevertEntry(repo, b))
    .sort(
      (a, b) =>
        b.totalReverts - a.totalReverts ||
        b.fixForwardRate - a.fixForwardRate ||
        a.repository.localeCompare(b.repository),
    );
  const byWindow = [...revertsByWindow.entries()]
    .map(([win, b]) => toWindowRevertEntry(win, b))
    .sort((a, b) => a.window.localeCompare(b.window));
  const totalReverts = totals.revertedMerges + totals.silentReverts;
  return Object.freeze({
    totalMerges: totals.totalMerges,
    revertedMerges: totalReverts,
    revertRate: ratio4(totalReverts, totals.totalMerges),
    explicitReverts: totals.explicitReverts,
    labeledReverts: totals.labeledReverts,
    silentReverts: totals.silentReverts,
    revertRatePer1k: per1k(totalReverts, totals.totalMerges),
    fixForwardMerges: totals.fixForwardMerges,
    fixForwardRate: ratio4(totals.fixForwardMerges, totals.totalMerges),
    byRepo: Object.freeze(byRepo),
    byWindow: Object.freeze(byWindow),
  });
}

function resolveBaselinePass(payload: Record<string, unknown>): boolean | null {
  if (typeof payload.baselinePass === "boolean") return payload.baselinePass;
  return typeof payload.passed === "boolean" ? payload.passed : null;
}

function parseEvalSample(ev: Record<string, unknown>): ParsedEvalSample | null {
  const payload = extractEvalPayload(ev);
  if (!payload) return null;
  const repository = readRepoName(payload);
  const suite =
    readTrimmed(payload.suite) ||
    readTrimmed(payload.lane) ||
    readTrimmed(payload.workflow) ||
    "eval-review-pipeline";
  const casesRaw = readNonNegFinite(payload.casesEvaluated ?? payload.totalCases ?? payload.cases);
  const runAt =
    readTrimmed(payload.lastRunAt ?? payload.runAt ?? payload.evaluatedAt ?? payload.recordedAt) ||
    null;
  return {
    key: `${repository}:${suite}`,
    suite,
    repository,
    recall: readUnitRatio(payload.recall),
    precision: readUnitRatio(payload.precision),
    baselinePass: resolveBaselinePass(payload),
    casesEvaluated: casesRaw === null ? 0 : Math.trunc(casesRaw),
    lastRunAt: runAt,
  };
}

function mergeEvalSuite(prev: EvalSuiteBucket, sample: ParsedEvalSample): void {
  prev.runCount += 1;
  if (prev.lastRunAt && (sample.lastRunAt === null || sample.lastRunAt < prev.lastRunAt)) return;
  if (sample.recall !== null) prev.recall = sample.recall;
  if (sample.precision !== null) prev.precision = sample.precision;
  if (sample.baselinePass !== null) prev.baselinePass = sample.baselinePass;
  if (sample.casesEvaluated > 0) prev.casesEvaluated = sample.casesEvaluated;
  if (sample.lastRunAt !== null) prev.lastRunAt = sample.lastRunAt;
}

function weightedAverage(
  suites: readonly KpiEvalBaselineSuite[],
  pick: (s: KpiEvalBaselineSuite) => number | null,
): number | null {
  let num = 0;
  let den = 0;
  for (const s of suites) {
    const val = pick(s);
    if (val === null) continue;
    const weight = s.casesEvaluated > 0 ? s.casesEvaluated : 1;
    num += val * weight;
    den += weight;
  }
  return den > 0 ? ratio4(num, den) : null;
}

function summarizeEvalSuites(suites: readonly KpiEvalBaselineSuite[]): KpiEvalBaselines {
  let casesEvaluated = 0;
  let runCount = 0;
  let failingSuites = 0;
  let hasPassFlag = false;
  let lastRunAt: string | null = null;
  for (const s of suites) {
    casesEvaluated += s.casesEvaluated;
    runCount += s.runCount;
    if (s.baselinePass !== null) {
      hasPassFlag = true;
      if (!s.baselinePass) failingSuites += 1;
    }
    if (s.lastRunAt && (!lastRunAt || s.lastRunAt > lastRunAt)) lastRunAt = s.lastRunAt;
  }
  return Object.freeze({
    recall: weightedAverage(suites, (s) => s.recall),
    precision: weightedAverage(suites, (s) => s.precision),
    baselinePass: hasPassFlag ? failingSuites === 0 : null,
    casesEvaluated,
    lastRunAt,
    runCount,
    failingSuites,
    suites: Object.freeze(suites),
  });
}

/** Create a pure stateful accumulator for `eval-review-pipeline` / OTel eval baseline records. */
export function createEvalBaselineAccumulator() {
  const evalSuites = new Map<string, EvalSuiteBucket>();

  function record(ev: Record<string, unknown>): void {
    const sample = parseEvalSample(ev);
    if (!sample) return;
    const prev = evalSuites.get(sample.key);
    if (!prev) {
      evalSuites.set(sample.key, {
        suite: sample.suite,
        repository: sample.repository,
        recall: sample.recall,
        precision: sample.precision,
        baselinePass: sample.baselinePass,
        casesEvaluated: sample.casesEvaluated,
        lastRunAt: sample.lastRunAt,
        runCount: 1,
      });
      return;
    }
    mergeEvalSuite(prev, sample);
  }

  function finalize(): KpiEvalBaselines {
    const suites = [...evalSuites.values()]
      .sort((a, b) => a.repository.localeCompare(b.repository) || a.suite.localeCompare(b.suite))
      .map((s) => Object.freeze({ ...s }));
    return summarizeEvalSuites(suites);
  }

  return { record, finalize };
}

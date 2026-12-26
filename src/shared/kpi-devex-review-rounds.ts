import { readNonNegFinite, readRepoName, readTrimmed } from "./kpi-devex-evals.ts";
import type { KpiRepoReviewRounds, KpiReviewRounds } from "./kpi-devex-types.ts";
import { maxOf } from "./kpi-types.ts";
import { readCleanId } from "./telemetry-reconciler-merge.ts";

type PercentileFn = (values: readonly number[], p: number) => number | null;

export const REVIEW_ROUND_LANES: ReadonlySet<string> = new Set([
  "code-review",
  "pull-request-review",
  "review-pull-request",
  "on-pull-request-review",
  "pr-review",
]);

interface FallbackReviewSignal {
  readonly headSha: string;
  readonly runId: string;
}

interface FallbackPrReviewBucket {
  readonly repo: string;
  readonly signals: FallbackReviewSignal[];
}

export function readPrKey(ev: Record<string, unknown>, repo: string): string | null {
  const raw = ev.prNumber ?? ev.entityId;
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return `${repo}#${Math.trunc(raw)}`;
  }
  if (typeof raw === "string" && /^\d+$/u.test(raw.trim())) {
    return `${repo}#${raw.trim()}`;
  }
  return null;
}

function isFallbackReviewRoundOutcome(ev: Record<string, unknown>): boolean {
  if (ev.kind !== "lane-outcome") return false;
  if (readTrimmed(ev.entityKind).toLowerCase() !== "pr") return false;
  const outcome = readTrimmed(ev.outcome).toLowerCase();
  const isSkipped = typeof ev.skipped === "boolean" && ev.skipped;
  if (isSkipped || outcome === "skip" || outcome === "skipped") return false;
  return (
    REVIEW_ROUND_LANES.has(readTrimmed(ev.lane).toLowerCase()) ||
    REVIEW_ROUND_LANES.has(readTrimmed(ev.stage).toLowerCase())
  );
}

function resolveFallbackIterationKey(
  signal: FallbackReviewSignal,
  runIdToSha: ReadonlyMap<string, string>,
): string | null {
  const sha = signal.headSha || (signal.runId ? (runIdToSha.get(signal.runId) ?? "") : "");
  if (sha) return `sha:${sha}`;
  return signal.runId ? `run:${signal.runId}` : null;
}

function countDistinctFallbackRounds(
  signals: readonly FallbackReviewSignal[],
  runIdToSha: ReadonlyMap<string, string>,
): number {
  const keys = new Set<string>();
  for (const signal of signals) {
    const key = resolveFallbackIterationKey(signal, runIdToSha);
    if (key !== null) keys.add(key);
  }
  return keys.size;
}

export function createReviewRoundsAccumulator() {
  const explicitAll: number[] = [];
  const explicitByRepo = new Map<string, number[]>();
  const seenExplicitPrs = new Set<string>();
  const mergedPrKeys = new Set<string>();
  const fallbackByPr = new Map<string, FallbackPrReviewBucket>();
  const runIdToSha = new Map<string, string>();
  let hasMergeOrExplicitEvents = false;

  function recordExplicit(ev: Record<string, unknown>): void {
    const rounds = readNonNegFinite(ev.reviewRounds ?? ev.review_rounds);
    if (rounds === null) return;
    hasMergeOrExplicitEvents = true;
    const repo = readRepoName(ev);
    const prKey = readPrKey(ev, repo);
    if (prKey) {
      if (seenExplicitPrs.has(prKey)) return;
      seenExplicitPrs.add(prKey);
    }
    const clean = Math.round(rounds);
    explicitAll.push(clean);
    const list = explicitByRepo.get(repo) ?? [];
    list.push(clean);
    explicitByRepo.set(repo, list);
  }

  function recordMergedPr(ev: Record<string, unknown>): void {
    hasMergeOrExplicitEvents = true;
    const prKey = readPrKey(ev, readRepoName(ev));
    if (prKey) mergedPrKeys.add(prKey);
  }

  function recordOutcomeFallback(ev: Record<string, unknown>): void {
    const headSha = (readTrimmed(ev.headSha) || readTrimmed(ev.head_sha)).toLowerCase();
    const runId = readCleanId(ev.runId);
    if (runId !== "" && headSha !== "" && !runIdToSha.has(runId)) {
      runIdToSha.set(runId, headSha);
    }
    if (!isFallbackReviewRoundOutcome(ev)) return;
    const repo = readRepoName(ev);
    const prKey = readPrKey(ev, repo);
    if (!prKey || (headSha === "" && runId === "")) return;
    let bucket = fallbackByPr.get(prKey);
    if (!bucket) {
      bucket = { repo, signals: [] };
      fallbackByPr.set(prKey, bucket);
    }
    bucket.signals.push({ headSha, runId });
  }

  function appendFallbackSamples(all: number[], byRepoSamples: Map<string, number[]>): void {
    for (const [prKey, entry] of fallbackByPr) {
      if (seenExplicitPrs.has(prKey)) continue;
      if (hasMergeOrExplicitEvents && !mergedPrKeys.has(prKey)) continue;
      const rounds = countDistinctFallbackRounds(entry.signals, runIdToSha);
      if (rounds <= 0) continue;
      all.push(rounds);
      const list = byRepoSamples.get(entry.repo) ?? [];
      list.push(rounds);
      byRepoSamples.set(entry.repo, list);
    }
  }

  function finalize(percentile: PercentileFn): KpiReviewRounds {
    const all = [...explicitAll];
    const byRepoSamples = new Map<string, number[]>();
    for (const [repo, samples] of explicitByRepo) {
      byRepoSamples.set(repo, [...samples]);
    }
    appendFallbackSamples(all, byRepoSamples);
    const byRepo: KpiRepoReviewRounds[] = [];
    for (const [repository, samples] of byRepoSamples) {
      if (repository === "unknown" || samples.length === 0) continue;
      byRepo.push(
        Object.freeze({
          repository,
          prCount: samples.length,
          reviewRoundsP50: percentile(samples, 50),
          reviewRoundsP95: percentile(samples, 95),
          maxReviewRounds: maxOf(samples),
        }),
      );
    }
    byRepo.sort(
      (a, b) =>
        (b.reviewRoundsP95 ?? -1) - (a.reviewRoundsP95 ?? -1) ||
        b.prCount - a.prCount ||
        a.repository.localeCompare(b.repository),
    );
    return Object.freeze({
      prCount: all.length,
      reviewRoundsP50: percentile(all, 50),
      reviewRoundsP95: percentile(all, 95),
      maxReviewRounds: maxOf(all),
      byRepo: Object.freeze(byRepo),
    });
  }

  return { recordExplicit, recordMergedPr, recordOutcomeFallback, finalize };
}

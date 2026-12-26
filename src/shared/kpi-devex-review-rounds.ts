import { readNonNegFinite, readRepoName, readTrimmed } from "./kpi-devex-evals.ts";
import type { KpiRepoReviewRounds, KpiReviewRounds } from "./kpi-devex-types.ts";
import { maxOf } from "./kpi-types.ts";
import { readAttemptStr } from "./telemetry-entity.ts";
import { readCleanId } from "./telemetry-reconciler-merge.ts";

type PercentileFn = (values: readonly number[], p: number) => number | null;

const REVIEW_ROUND_LANES = new Set([
  "pull-request-review",
  "review-pull-request",
  "on-pull-request-review",
  "pr-review",
]);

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

export function createReviewRoundsAccumulator() {
  const explicitAll: number[] = [];
  const explicitByRepo = new Map<string, number[]>();
  const seenExplicitPrs = new Set<string>();
  const fallbackRunsByPr = new Map<string, { readonly repo: string; readonly runs: Set<string> }>();

  function recordExplicit(ev: Record<string, unknown>): void {
    const rounds = readNonNegFinite(ev.reviewRounds ?? ev.review_rounds);
    if (rounds === null) return;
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

  function recordOutcomeFallback(ev: Record<string, unknown>): void {
    if (!isFallbackReviewRoundOutcome(ev)) return;
    const repo = readRepoName(ev);
    const prKey = readPrKey(ev, repo);
    const runId = readCleanId(ev.runId);
    if (!prKey || runId === "") return;
    let bucket = fallbackRunsByPr.get(prKey);
    if (!bucket) {
      bucket = { repo, runs: new Set<string>() };
      fallbackRunsByPr.set(prKey, bucket);
    }
    bucket.runs.add(`${runId}:${readAttemptStr(ev)}`);
  }

  function finalize(percentile: PercentileFn): KpiReviewRounds {
    const all = [...explicitAll];
    const byRepoSamples = new Map<string, number[]>();
    for (const [repo, samples] of explicitByRepo) {
      byRepoSamples.set(repo, [...samples]);
    }
    for (const [prKey, entry] of fallbackRunsByPr) {
      if (seenExplicitPrs.has(prKey) || entry.runs.size === 0) continue;
      const rounds = entry.runs.size;
      all.push(rounds);
      const list = byRepoSamples.get(entry.repo) ?? [];
      list.push(rounds);
      byRepoSamples.set(entry.repo, list);
    }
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

  return { recordExplicit, recordOutcomeFallback, finalize };
}

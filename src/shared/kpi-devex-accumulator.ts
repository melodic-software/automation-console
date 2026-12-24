import {
  createEvalBaselineAccumulator,
  finalizeRevertBuckets,
  type RepoRevertBucket,
  readNonNegFinite,
  readRepoName,
  readTrimmed,
} from "./kpi-devex-evals.ts";
import {
  type ComputedKpiPostMergeRevert,
  hasRevertedLabel,
  isExplicitRevertTitle,
  isFixForwardTitle,
  type KpiDevExLatency,
  type KpiEvalBaselines,
  type KpiLatencyPhaseStats,
  type KpiRepoReviewRounds,
  type KpiReviewRounds,
} from "./kpi-devex-types.ts";
import { maxOf } from "./kpi-types.ts";
import { readCleanId } from "./telemetry-reconciler-merge.ts";

type PercentileFn = (values: readonly number[], p: number) => number | null;

function readPrKey(ev: Record<string, unknown>, repo: string): string | null {
  const raw = ev.prNumber ?? ev.entityId;
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return `${repo}#${Math.trunc(raw)}`;
  }
  if (typeof raw === "string" && /^\d+$/u.test(raw.trim())) {
    return `${repo}#${raw.trim()}`;
  }
  return null;
}

function readSilentRevertId(ev: Record<string, unknown>): string {
  const textId = readTrimmed(ev.sha) || readTrimmed(ev.runId) || readTrimmed(ev.prNumber);
  if (textId) return textId;
  const runId = readCleanId(ev.runId);
  const prNumber = readCleanId(ev.prNumber);
  if (runId === "" && prNumber === "") return "";
  return JSON.stringify([ev.repository, ev.repo, runId, prNumber]);
}

function readMonthWindow(iso: unknown): string | null {
  if (typeof iso !== "string") return null;
  const match = /^(\d{4}-\d{2})/u.exec(iso.trim());
  return match?.[1] ?? null;
}

function emptyRevertBucket(): RepoRevertBucket {
  return {
    totalMerges: 0,
    explicitReverts: 0,
    labeledReverts: 0,
    silentReverts: 0,
    revertedMerges: 0,
    fixForwardMerges: 0,
  };
}

function buildPhaseStats(
  values: readonly number[],
  percentile: PercentileFn,
): KpiLatencyPhaseStats {
  return Object.freeze({
    count: values.length,
    p50Ms: percentile(values, 50),
    p90Ms: percentile(values, 90),
  });
}

function readLabelNames(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item === "string" && item.trim()) out.push(item.trim().toLowerCase());
  }
  return out;
}

function readIsoMs(iso: unknown): number | null {
  if (typeof iso !== "string" || !iso.trim()) return null;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : null;
}

function elapsedMs(start: number | null, end: number | null): number | null {
  return start === null || end === null || end < start ? null : end - start;
}

function readDiffMs(startIso: unknown, endIso: unknown): number | null {
  return elapsedMs(readIsoMs(startIso), readIsoMs(endIso));
}

function readSilentRevertCount(ev: Record<string, unknown>): number {
  const raw = readNonNegFinite(ev.silentRevertsDetected ?? ev.findingsCount ?? ev.count);
  return raw === null ? 1 : Math.trunc(raw);
}

function isSilentRevertOutcome(ev: Record<string, unknown>): boolean {
  const lane = (readTrimmed(ev.lane) || readTrimmed(ev.workflow)).toLowerCase();
  if (!lane.includes("silent-revert")) return false;
  const count = readNonNegFinite(ev.silentRevertsDetected ?? ev.findingsCount);
  return count !== null && Math.trunc(count) > 0;
}

function resolveMergeReworkFlags(ev: Record<string, unknown>): {
  readonly explicitRevert: boolean;
  readonly labeledRevert: boolean;
  readonly reverted: boolean;
  readonly fixForward: boolean;
} {
  const title = readTrimmed(ev.title);
  const labels = readLabelNames(ev.labels);
  const explicitRevert =
    typeof ev.explicitRevert === "boolean"
      ? ev.explicitRevert
      : title
        ? isExplicitRevertTitle(title)
        : false;
  const labeledRevert =
    typeof ev.labeledRevert === "boolean" ? ev.labeledRevert : hasRevertedLabel(labels);
  const rawReverted = typeof ev.reverted === "boolean" && ev.reverted;
  const reverted = rawReverted || explicitRevert || labeledRevert;
  const finalExplicit = explicitRevert || (rawReverted && !labeledRevert && !title);
  const fixForward =
    typeof ev.fixForward === "boolean"
      ? ev.fixForward
      : !reverted && title !== "" && isFixForwardTitle(title);
  return { explicitRevert: finalExplicit, labeledRevert, reverted, fixForward };
}

interface PrLatencyState {
  pta: number | null;
  atm: number | null;
  mtr: number | null;
  pendingRel: boolean;
  mergedMs: number | null;
  releasedMs: number | null;
}

type ExtractedLatencySample = Readonly<PrLatencyState>;

function extractLatencySample(ev: Record<string, unknown>): ExtractedLatencySample | null {
  const pta =
    readNonNegFinite(ev.pushToApprovalMs) ??
    readDiffMs(ev.firstPushAt ?? ev.createdAt, ev.approvedAt ?? ev.firstGreenReviewAt);
  const atm =
    readNonNegFinite(ev.approvalToMergeMs) ??
    readDiffMs(ev.approvedAt ?? ev.firstGreenReviewAt, ev.mergedAt);
  const mergedMs = readIsoMs(ev.mergedAt);
  const releasedMs = readIsoMs(ev.releasedAt);
  const mtr = readNonNegFinite(ev.mergeToReleaseMs) ?? elapsedMs(mergedMs, releasedMs);
  const isFlaggedPending = typeof ev.releasePending === "boolean" && ev.releasePending;
  const pendingRel = isFlaggedPending || (mtr === null && ev.mergeToReleaseMs === null);
  const hasAny =
    pta !== null ||
    atm !== null ||
    mtr !== null ||
    pendingRel ||
    mergedMs !== null ||
    releasedMs !== null;
  if (!hasAny) return null;
  return { pta, atm, mtr, pendingRel, mergedMs, releasedMs };
}

function resolveMergedReleaseLatency(
  target: PrLatencyState,
  sample: ExtractedLatencySample,
): number | null {
  if (sample.mtr !== null) return sample.mtr;
  return target.mtr === null ? elapsedMs(target.mergedMs, target.releasedMs) : null;
}

function mergePrLatencySample(target: PrLatencyState, sample: ExtractedLatencySample): void {
  target.pta ??= sample.pta;
  target.atm ??= sample.atm;
  target.mergedMs ??= sample.mergedMs;
  target.releasedMs ??= sample.releasedMs;
  const derivedMtr = resolveMergedReleaseLatency(target, sample);
  if (derivedMtr !== null) {
    target.mtr ??= derivedMtr;
    target.pendingRel = false;
  } else if (target.mtr === null && sample.pendingRel) {
    target.pendingRel = true;
  }
}

export interface DevExRollupResult {
  readonly devexLatency: KpiDevExLatency;
  readonly reviewRounds: KpiReviewRounds;
  readonly postMergeRevert: ComputedKpiPostMergeRevert;
  readonly evalBaselines: KpiEvalBaselines;
}

export function createDevExAccumulator() {
  const anonLatency: ExtractedLatencySample[] = [];
  const latencyByPr = new Map<string, PrLatencyState>();

  const allReviewRounds: number[] = [];
  const roundsByRepo = new Map<string, number[]>();
  const seenRoundPrs = new Set<string>();

  const totals = emptyRevertBucket();
  const revertsByRepo = new Map<string, RepoRevertBucket>();
  const revertsByWindow = new Map<string, RepoRevertBucket>();
  const seenSilentRevertKeys = new Set<string>();
  const evalAcc = createEvalBaselineAccumulator();

  function getOrCreateBucket(map: Map<string, RepoRevertBucket>, key: string): RepoRevertBucket {
    let bucket = map.get(key);
    if (!bucket) {
      bucket = emptyRevertBucket();
      map.set(key, bucket);
    }
    return bucket;
  }

  function recordLatencyPhases(ev: Record<string, unknown>): void {
    const sample = extractLatencySample(ev);
    if (!sample) return;
    const prKey = readPrKey(ev, readRepoName(ev));
    if (!prKey) {
      anonLatency.push(sample);
      return;
    }
    const state = latencyByPr.get(prKey);
    if (state) mergePrLatencySample(state, sample);
    else latencyByPr.set(prKey, { ...sample });
  }

  function finalizeDevExLatency(percentile: PercentileFn): KpiDevExLatency {
    const pushToApproval: number[] = [];
    const approvalToMerge: number[] = [];
    const mergeToRelease: number[] = [];
    let pendingReleaseCount = 0;
    for (const state of [...anonLatency, ...latencyByPr.values()]) {
      if (state.pta !== null) pushToApproval.push(state.pta);
      if (state.atm !== null) approvalToMerge.push(state.atm);
      if (state.mtr !== null) mergeToRelease.push(state.mtr);
      else if (state.pendingRel) pendingReleaseCount += 1;
    }
    return Object.freeze({
      pushToApprovalMs: buildPhaseStats(pushToApproval, percentile),
      approvalToMergeMs: buildPhaseStats(approvalToMerge, percentile),
      mergeToReleaseMs: buildPhaseStats(mergeToRelease, percentile),
      pendingReleaseCount,
    });
  }

  function recordReviewRoundsSample(ev: Record<string, unknown>): void {
    const rounds = readNonNegFinite(ev.reviewRounds ?? ev.review_rounds);
    if (rounds === null) return;
    const repo = readRepoName(ev);
    const prKey = readPrKey(ev, repo);
    if (prKey) {
      if (seenRoundPrs.has(prKey)) return;
      seenRoundPrs.add(prKey);
    }
    const clean = Math.round(rounds);
    allReviewRounds.push(clean);
    const list = roundsByRepo.get(repo) ?? [];
    list.push(clean);
    roundsByRepo.set(repo, list);
  }

  function recordPrMerge(ev: Record<string, unknown>): void {
    const repo = readRepoName(ev);
    const win = readMonthWindow(ev.recordedAt ?? ev.mergedAt);
    const flags = resolveMergeReworkFlags(ev);
    const apply = (bucket: RepoRevertBucket) => {
      bucket.totalMerges += 1;
      if (flags.explicitRevert) bucket.explicitReverts += 1;
      if (flags.labeledRevert) bucket.labeledReverts += 1;
      if (flags.reverted) bucket.revertedMerges += 1;
      if (flags.fixForward) bucket.fixForwardMerges += 1;
    };
    apply(totals);
    if (repo !== "unknown") apply(getOrCreateBucket(revertsByRepo, repo));
    if (win) apply(getOrCreateBucket(revertsByWindow, win));
    recordLatencyPhases(ev);
    recordReviewRoundsSample(ev);
  }

  function recordSilentRevert(ev: Record<string, unknown>): void {
    const count = readSilentRevertCount(ev);
    if (count <= 0) return;
    const repo = readRepoName(ev);
    const id = readSilentRevertId(ev);
    if (id) {
      const dedupeKey = `${repo}:${id}`;
      if (seenSilentRevertKeys.has(dedupeKey)) return;
      seenSilentRevertKeys.add(dedupeKey);
    }
    const win = readMonthWindow(ev.recordedAt);
    totals.silentReverts += count;
    if (repo !== "unknown") getOrCreateBucket(revertsByRepo, repo).silentReverts += count;
    if (win) getOrCreateBucket(revertsByWindow, win).silentReverts += count;
  }

  function finalizeReviewRounds(percentile: PercentileFn): KpiReviewRounds {
    const byRepo: KpiRepoReviewRounds[] = [];
    for (const [repository, samples] of roundsByRepo) {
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
      prCount: allReviewRounds.length,
      reviewRoundsP50: percentile(allReviewRounds, 50),
      reviewRoundsP95: percentile(allReviewRounds, 95),
      maxReviewRounds: maxOf(allReviewRounds),
      byRepo: Object.freeze(byRepo),
    });
  }

  return {
    recordOutcome(ev: Record<string, unknown>): void {
      if (isSilentRevertOutcome(ev)) recordSilentRevert(ev);
      evalAcc.record(ev);
    },
    recordAuxiliary(ev: Record<string, unknown>): void {
      const kind = readTrimmed(ev.kind);
      if (kind === "pr-merge") recordPrMerge(ev);
      else if (
        kind === "e2e-lead-time" ||
        kind === "pr-devex-latency" ||
        kind === "release-deployment"
      ) {
        recordLatencyPhases(ev);
      } else if (kind === "pr-review-rounds") recordReviewRoundsSample(ev);
      else if (kind === "silent-revert") recordSilentRevert(ev);
      else if (kind === "eval-baseline") evalAcc.record(ev);
    },
    finalize(percentile: PercentileFn): DevExRollupResult {
      return {
        devexLatency: finalizeDevExLatency(percentile),
        reviewRounds: finalizeReviewRounds(percentile),
        postMergeRevert: finalizeRevertBuckets(totals, revertsByRepo, revertsByWindow),
        evalBaselines: evalAcc.finalize(),
      };
    },
  };
}

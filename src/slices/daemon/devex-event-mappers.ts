/**
 * Pure DevEx phase correlation, review-round derivation, silent-revert demotion extraction,
 * and eval-baseline ZIP record detection for `slices/daemon`.
 */

import type { RepoSnapshotInput } from "../../shared/types.ts";
import { parseIsoMs } from "./artifact-timing.ts";
import { extractWorkflowStem } from "./telemetry-mappers.ts";

export { collectPaginatedClosedPrs } from "./closed-pr-collector.ts";

const REVIEW_WORKFLOW_STEMS = new Set([
  "code-review",
  "review-pull-request",
  "on-pull-request-review",
  "pull-request-review",
  "pr-review",
]);

const RELEASE_WORKFLOW_RE = /(?:^|[-_])(?:release|deploy|publish|promote-stable)(?:$|[-_])/iu;
const UPSTREAM_RELEASE_STEM = "on-claude-code-release";
const RELEASE_REF_RE = /^(?:v?\d+\.\d+|release\/|stable$)/u;
const PR_PREVIEW_EVENTS = new Set([
  "pull_request",
  "pull_request_target",
  "pull_request_review",
  "pull_request_review_comment",
]);

function asObj(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readPrNum(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) return Math.trunc(raw);
  if (typeof raw === "string" && /^\d+$/u.test(raw.trim())) {
    const parsed = Number(raw.trim());
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

function readTrimmed(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** Detect whether a normalized artifact ZIP record should be retained as DevEx/eval telemetry. */
export function isDevExArtifactRecord(rec: Record<string, unknown>): boolean {
  return rec.kind === "eval-baseline" || rec.kind === "silent-revert";
}

function readIdStr(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) return String(Math.trunc(value));
  if (typeof value === "string") return value.trim();
  return "";
}

interface PrReviewSignal {
  readonly completedMs: number;
  readonly passed: boolean;
  readonly headSha: string;
  readonly runId: string;
}

interface ReviewSignalContext {
  readonly byPr: Map<number, PrReviewSignal[]>;
  readonly runIdToSha: Map<string, string>;
}

interface ReleaseRunSignal {
  readonly startedMs: number | null;
  readonly completedMs: number;
  readonly event: string;
  readonly headBranch: string;
  readonly headSha: string;
}

interface PrReleaseMatchContext {
  readonly mergedMs: number;
  readonly baseBranch: string;
  readonly mergeCommitSha: string;
}

function addReviewSignal(ctx: ReviewSignalContext, prNum: number, signal: PrReviewSignal): void {
  if (signal.runId && signal.headSha && !ctx.runIdToSha.has(signal.runId)) {
    ctx.runIdToSha.set(signal.runId, signal.headSha);
  }
  const bucket = ctx.byPr.get(prNum) ?? [];
  bucket.push(signal);
  ctx.byPr.set(prNum, bucket);
}

function parseReleaseRunSignal(
  run: Record<string, unknown>,
  completedMs: number,
): ReleaseRunSignal | null {
  const event = readTrimmed(run.event).toLowerCase();
  if (PR_PREVIEW_EVENTS.has(event)) return null;
  const headBranch = readTrimmed(run.head_branch);
  const headSha = readTrimmed(run.head_sha).toLowerCase();
  if (!headBranch && !headSha && event !== "release") return null;
  const startedMs = parseIsoMs(run.created_at ?? run.run_started_at);
  return { startedMs, completedMs, event, headBranch, headSha };
}

function recordRunReviewSignals(
  run: Record<string, unknown>,
  completedMs: number,
  passed: boolean,
  ctx: ReviewSignalContext,
): void {
  const prs = Array.isArray(run.pull_requests) ? run.pull_requests : [];
  const headSha = readTrimmed(run.head_sha);
  const runId = readIdStr(run.id);
  for (const item of prs) {
    const prNum = readPrNum(asObj(item)?.number);
    if (prNum !== null) addReviewSignal(ctx, prNum, { completedMs, passed, headSha, runId });
  }
}

function processCompletedWorkflowRun(
  run: Record<string, unknown>,
  ctx: ReviewSignalContext,
  releaseRuns: ReleaseRunSignal[],
): void {
  if (!run || readTrimmed(run.status).toLowerCase() !== "completed") return;
  const completedMs = parseIsoMs(run.updated_at ?? run.run_started_at ?? run.created_at);
  if (completedMs === null) return;
  const runId = readIdStr(run.id);
  const headSha = readTrimmed(run.head_sha);
  if (runId && headSha) ctx.runIdToSha.set(runId, headSha);
  const stem = extractWorkflowStem(run);
  const passed = readTrimmed(run.conclusion).toLowerCase() === "success";
  if (passed && stem !== UPSTREAM_RELEASE_STEM && RELEASE_WORKFLOW_RE.test(stem)) {
    const releaseSignal = parseReleaseRunSignal(run, completedMs);
    if (releaseSignal) releaseRuns.push(releaseSignal);
  }
  if (REVIEW_WORKFLOW_STEMS.has(stem)) recordRunReviewSignals(run, completedMs, passed, ctx);
}

function collectReviewSignalsFromRuns(
  rawRuns: readonly Record<string, unknown>[],
  ctx: ReviewSignalContext,
): ReleaseRunSignal[] {
  const releaseRuns: ReleaseRunSignal[] = [];
  for (const run of rawRuns) processCompletedWorkflowRun(run, ctx, releaseRuns);
  releaseRuns.sort((a, b) => a.completedMs - b.completedMs);
  return releaseRuns;
}

function parseArtifactReviewSignal(
  rec: Record<string, unknown>,
): { readonly prNum: number; readonly signal: PrReviewSignal } | null {
  if (rec.kind !== "lane-outcome") return null;
  if (!REVIEW_WORKFLOW_STEMS.has(readTrimmed(rec.lane).toLowerCase())) return null;
  if (readTrimmed(rec.entityKind).toLowerCase() !== "pr") return null;
  const prNum = readPrNum(rec.entityId);
  const completedMs = parseIsoMs(rec.recordedAt);
  if (prNum === null || completedMs === null) return null;
  return {
    prNum,
    signal: {
      completedMs,
      passed: readTrimmed(rec.outcome).toLowerCase() === "success",
      headSha: readTrimmed(rec.headSha),
      runId: readIdStr(rec.runId),
    },
  };
}

function collectReviewSignalsFromArtifacts(
  records: readonly Record<string, unknown>[],
  ctx: ReviewSignalContext,
): void {
  for (const rec of records) {
    const parsed = parseArtifactReviewSignal(rec);
    if (parsed) addReviewSignal(ctx, parsed.prNum, parsed.signal);
  }
}

function resolveReviewIterationKey(
  signal: PrReviewSignal,
  runIdToSha: ReadonlyMap<string, string>,
): string {
  const sha = signal.headSha || (signal.runId ? (runIdToSha.get(signal.runId) ?? "") : "");
  if (sha) return `sha:${sha}`;
  if (signal.runId) return `run:${signal.runId}`;
  return `ts:${signal.completedMs}`;
}

function isReleaseRefForBase(rel: ReleaseRunSignal, baseBranch: string): boolean {
  if (rel.event === "release") return true;
  if (!rel.headBranch) return false;
  return rel.headBranch === baseBranch || RELEASE_REF_RE.test(rel.headBranch);
}

function doesReleaseMatchPr(
  rel: ReleaseRunSignal,
  pr: PrReleaseMatchContext,
  mergeCommitMergedMs: ReadonlyMap<string, number>,
): boolean {
  if (rel.completedMs < pr.mergedMs) return false;
  if (pr.mergeCommitSha && rel.headSha === pr.mergeCommitSha) return true;
  if (rel.startedMs === null || rel.startedMs < pr.mergedMs) return false;
  if (!isReleaseRefForBase(rel, pr.baseBranch)) return false;
  const deployedCommitMergedMs = rel.headSha ? mergeCommitMergedMs.get(rel.headSha) : undefined;
  return deployedCommitMergedMs === undefined || deployedCommitMergedMs >= pr.mergedMs;
}

function findExactCommitReleaseMs(
  releaseRuns: readonly ReleaseRunSignal[],
  pr: PrReleaseMatchContext,
): number | null {
  if (!pr.mergeCommitSha) return null;
  for (const rel of releaseRuns) {
    if (rel.completedMs >= pr.mergedMs && rel.headSha === pr.mergeCommitSha) return rel.completedMs;
  }
  return null;
}

function findMatchingReleaseMs(
  releaseRuns: readonly ReleaseRunSignal[],
  pr: PrReleaseMatchContext,
  mergeCommitMergedMs: ReadonlyMap<string, number>,
): number | null {
  for (const rel of releaseRuns) {
    if (doesReleaseMatchPr(rel, pr, mergeCommitMergedMs)) return rel.completedMs;
  }
  return null;
}

function resolveDefaultReleaseWindowStartMs(
  rawRuns: readonly Record<string, unknown>[],
): number | null {
  let oldest = Number.POSITIVE_INFINITY;
  for (const run of rawRuns) {
    const ts = parseIsoMs(run?.created_at ?? run?.run_started_at ?? run?.updated_at);
    if (ts !== null && ts < oldest) oldest = ts;
  }
  return Number.isFinite(oldest) ? oldest : null;
}

function buildMergeCommitIndex(prEvents: readonly Record<string, unknown>[]): Map<string, number> {
  const index = new Map<string, number>();
  for (const ev of prEvents) {
    if (ev.kind !== "pr-merge") continue;
    const sha = readTrimmed(ev.mergeCommitSha).toLowerCase();
    const mergedMs = parseIsoMs(ev.mergedAt ?? ev.recordedAt);
    if (sha && mergedMs !== null) index.set(sha, mergedMs);
  }
  return index;
}

function computeReviewPhasePatch(
  ev: Record<string, unknown>,
  signals: readonly PrReviewSignal[],
  runIdToSha: ReadonlyMap<string, string>,
  timing: { readonly createdMs: number | null; readonly mergedMs: number },
): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  if (ev.reviewRounds === undefined && signals.length > 0) {
    const distinctKeys = new Set(signals.map((s) => resolveReviewIterationKey(s, runIdToSha)));
    patch.reviewRounds = Math.max(1, distinctKeys.size);
  }
  const missingLatency = ev.pushToApprovalMs === undefined && ev.approvalToMergeMs === undefined;
  if (!missingLatency || timing.createdMs === null || signals.length === 0) return patch;
  const createdMs = timing.createdMs;
  const firstGreen = signals
    .filter((s) => s.passed && s.completedMs >= createdMs)
    .sort((a, b) => a.completedMs - b.completedMs)[0];
  if (firstGreen) {
    patch.pushToApprovalMs = firstGreen.completedMs - createdMs;
    patch.approvalToMergeMs = timing.mergedMs - firstGreen.completedMs;
  }
  return patch;
}

interface EnrichPrContext {
  readonly signalsByPr: ReadonlyMap<number, readonly PrReviewSignal[]>;
  readonly runIdToSha: ReadonlyMap<string, string>;
  readonly releaseRuns: readonly ReleaseRunSignal[];
  readonly mergeCommitMergedMs: ReadonlyMap<string, number>;
  readonly releaseWindowStartMs: number | null;
  readonly defaultBranch: string;
}

function applyReleasePhasePatch(
  ev: Record<string, unknown>,
  mergedMs: number,
  ctx: EnrichPrContext,
  patch: Record<string, unknown>,
): void {
  if (ev.mergeToReleaseMs !== undefined) return;
  const prInfo: PrReleaseMatchContext = {
    mergedMs,
    baseBranch: readTrimmed(ev.baseBranch) || ctx.defaultBranch,
    mergeCommitSha: readTrimmed(ev.mergeCommitSha).toLowerCase(),
  };
  const exactRelMs = findExactCommitReleaseMs(ctx.releaseRuns, prInfo);
  if (exactRelMs !== null) {
    patch.mergeToReleaseMs = exactRelMs - mergedMs;
    return;
  }
  if (ctx.releaseWindowStartMs !== null && mergedMs < ctx.releaseWindowStartMs) return;
  const relMs = findMatchingReleaseMs(ctx.releaseRuns, prInfo, ctx.mergeCommitMergedMs);
  if (relMs === null) {
    patch.mergeToReleaseMs = null;
    patch.releasePending = true;
  } else {
    patch.mergeToReleaseMs = relMs - mergedMs;
  }
}

function enrichSinglePrMergeEvent(
  ev: Record<string, unknown>,
  ctx: EnrichPrContext,
): Record<string, unknown> {
  if (ev.kind !== "pr-merge") return ev;
  const mergedMs = parseIsoMs(ev.mergedAt ?? ev.recordedAt);
  if (mergedMs === null) return ev;
  const prNum = readPrNum(ev.prNumber);
  const createdMs = parseIsoMs(ev.createdAt);
  const signals =
    prNum === null
      ? []
      : (ctx.signalsByPr.get(prNum) ?? []).filter((s) => s.completedMs <= mergedMs);
  const patch = computeReviewPhasePatch(ev, signals, ctx.runIdToSha, { createdMs, mergedMs });
  applyReleasePhasePatch(ev, mergedMs, ctx, patch);
  return Object.keys(patch).length === 0 ? ev : Object.freeze({ ...ev, ...patch });
}

/**
 * Enrich closed `pr-merge` events with 3-phase DevEx latency (`pushToApprovalMs`,
 * `approvalToMergeMs`, `mergeToReleaseMs`) and `reviewRounds` correlated from
 * workflow runs & OTel artifacts, and emit `silent-revert` events from demotions.
 */
export function enrichPrEventsWithDevExSignals(input: {
  readonly prEvents: readonly Record<string, unknown>[];
  readonly rawRuns: readonly Record<string, unknown>[];
  readonly artifactRecords: readonly Record<string, unknown>[];
  readonly snapshot?: RepoSnapshotInput | undefined;
  readonly repoKey: string;
  readonly defaultBranch?: string | undefined;
  readonly releaseWindowStartMs?: number | null | undefined;
  readonly observedAt: string;
}): Record<string, unknown>[] {
  const signalCtx: ReviewSignalContext = {
    byPr: new Map<number, PrReviewSignal[]>(),
    runIdToSha: new Map<string, string>(),
  };
  const releaseRuns = collectReviewSignalsFromRuns(input.rawRuns, signalCtx);
  collectReviewSignalsFromArtifacts(input.artifactRecords, signalCtx);

  const releaseWindowStartMs =
    input.releaseWindowStartMs === undefined
      ? resolveDefaultReleaseWindowStartMs(input.rawRuns)
      : input.releaseWindowStartMs;
  const enrichCtx: EnrichPrContext = {
    signalsByPr: signalCtx.byPr,
    runIdToSha: signalCtx.runIdToSha,
    releaseRuns,
    mergeCommitMergedMs: buildMergeCommitIndex(input.prEvents),
    releaseWindowStartMs,
    defaultBranch: readTrimmed(input.defaultBranch) || "main",
  };
  const enriched = input.prEvents.map((ev) => enrichSinglePrMergeEvent(ev, enrichCtx));

  for (const demotion of input.snapshot?.unattendedMergeDemotions ?? []) {
    if (demotion.signal.toLowerCase() !== "silent-revert") continue;
    enriched.push(
      Object.freeze({
        kind: "silent-revert",
        repository: input.repoKey,
        prNumber: demotion.number,
        sha: demotion.sha,
        title: demotion.title,
        recordedAt: demotion.createdAt ?? input.observedAt,
      }),
    );
  }
  return enriched;
}

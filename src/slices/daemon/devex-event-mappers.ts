/**
 * Pure DevEx phase correlation, review-round derivation, paginated closed-PR collection,
 * silent-revert demotion extraction, and eval-baseline ZIP record detection for `slices/daemon`.
 */

import { DEFAULT_ORG_REGISTRY } from "../../shared/registry-defaults.ts";
import type { RepoSnapshotInput } from "../../shared/types.ts";
import { parseIsoMs } from "./artifact-timing.ts";
import type { GitHubEtagClient } from "./github-etag-client.ts";
import { slimClosedPulls } from "./github-payload-slim.ts";
import { type MapClosedPrsOptions, mapClosedPrsToEvents } from "./pr-event-mappers.ts";
import { extractWorkflowStem } from "./telemetry-mappers.ts";
import { filterMergedPrsSince, isIsoAtOrAfterCutoff } from "./telemetry-since.ts";

const DEFAULT_CLOSED_PR_PER_PAGE = 100;
const DEFAULT_MAX_CLOSED_PR_PAGES = 3;

const REVIEW_WORKFLOW_STEMS = new Set([
  "code-review",
  "review-pull-request",
  "on-pull-request-review",
  "pull-request-review",
  "pr-review",
]);

const RELEASE_WORKFLOW_RE = /(?:^|[-_])(?:release|deploy|publish|promote-stable)(?:$|[-_])/iu;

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

export interface CollectClosedPrsParams {
  readonly client: GitHubEtagClient;
  readonly owner: string;
  readonly repo: string;
  readonly repoKey: string;
  readonly cutoffMs: number | null;
  readonly perPage?: number | undefined;
  readonly maxPages?: number | undefined;
  readonly prOptions?: MapClosedPrsOptions | undefined;
  readonly onLimit?: ((repository: string, message: string) => void) | undefined;
  readonly onWarning?: ((repository: string, message: string) => void) | undefined;
}

interface ClosedPrPageState {
  readonly collected: Record<string, unknown>[];
  readonly seenPrNumbers: Set<number>;
}

function appendClosedPrPage(
  pagePulls: readonly Record<string, unknown>[],
  cutoffMs: number | null,
  state: ClosedPrPageState,
): boolean {
  let anyFresh = false;
  for (const pr of pagePulls) {
    const num = readPrNum(pr?.number);
    if (num !== null) {
      if (state.seenPrNumbers.has(num)) continue;
      state.seenPrNumbers.add(num);
    }
    state.collected.push(pr);
    const ts = pr?.updated_at || pr?.merged_at || pr?.created_at || "";
    if (cutoffMs === null || isIsoAtOrAfterCutoff(ts, cutoffMs)) anyFresh = true;
  }
  return anyFresh;
}

async function fetchClosedPrPage(
  params: CollectClosedPrsParams,
  baseRoute: string,
  perPage: number,
  page: number,
): Promise<{ readonly pulls: Record<string, unknown>[]; readonly hasNext: boolean } | null> {
  try {
    const res = await params.client.getJson<Record<string, unknown>[]>(
      `${baseRoute}&per_page=${perPage}&page=${page}`,
      { project: slimClosedPulls },
    );
    const pulls = Array.isArray(res.data) ? res.data : [];
    const explicitlyDone = typeof res.hasNextPage === "boolean" && !res.hasNextPage;
    return { pulls, hasNext: !explicitlyDone && pulls.length >= perPage };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (!msg.includes("HTTP 404")) {
      params.onWarning?.(params.repoKey, `closed PRs fetch failed: ${msg}`);
    }
    return null;
  }
}

/**
 * Paginate recently updated closed PRs beyond the legacy 30-PR cap (up to `maxPages * perPage`),
 * stopping early on short pages or once updates fall before `cutoffMs`.
 */
export async function collectPaginatedClosedPrs(
  params: CollectClosedPrsParams,
): Promise<Record<string, unknown>[]> {
  const perPage = Math.max(1, Math.min(100, params.perPage ?? DEFAULT_CLOSED_PR_PER_PAGE));
  const maxPages = Math.max(1, params.maxPages ?? DEFAULT_MAX_CLOSED_PR_PAGES);
  const baseRoute = `/repos/${encodeURIComponent(params.owner)}/${encodeURIComponent(params.repo)}/pulls?state=closed&sort=updated&direction=desc`;
  const state: ClosedPrPageState = { collected: [], seenPrNumbers: new Set<number>() };
  let truncated = false;

  for (let page = 1; page <= maxPages; page += 1) {
    const fetched = await fetchClosedPrPage(params, baseRoute, perPage, page);
    if (!fetched) break;
    const anyFresh = appendClosedPrPage(fetched.pulls, params.cutoffMs, state);
    if (!fetched.hasNext || (params.cutoffMs !== null && !anyFresh)) break;
    if (page === maxPages) truncated = true;
  }

  if (truncated) {
    params.onLimit?.(params.repoKey, `Closed PRs · ${state.collected.length} latest updates`);
  }
  return mapClosedPrsToEvents(
    filterMergedPrsSince(state.collected, params.cutoffMs),
    params.repoKey,
    params.prOptions ?? { trustedBotLogins: DEFAULT_ORG_REGISTRY.trustedBotLogins },
  );
}

interface PrReviewSignal {
  readonly completedMs: number;
  readonly passed: boolean;
  readonly shaKey: string;
}

function addReviewSignal(
  byPr: Map<number, PrReviewSignal[]>,
  prNum: number,
  signal: PrReviewSignal,
): void {
  const bucket = byPr.get(prNum) ?? [];
  bucket.push(signal);
  byPr.set(prNum, bucket);
}

function recordRunReviewSignals(
  run: Record<string, unknown>,
  completedMs: number,
  passed: boolean,
  byPr: Map<number, PrReviewSignal[]>,
): void {
  const prs = Array.isArray(run.pull_requests) ? run.pull_requests : [];
  const shaKey = readTrimmed(run.head_sha) || `run:${String(run.id ?? completedMs)}`;
  for (const item of prs) {
    const prNum = readPrNum(asObj(item)?.number);
    if (prNum !== null) addReviewSignal(byPr, prNum, { completedMs, passed, shaKey });
  }
}

function collectReviewSignalsFromRuns(
  rawRuns: readonly Record<string, unknown>[],
  byPr: Map<number, PrReviewSignal[]>,
): number[] {
  const releaseCompletedMs: number[] = [];
  for (const run of rawRuns) {
    if (!run || readTrimmed(run.status).toLowerCase() !== "completed") continue;
    const completedMs = parseIsoMs(run.updated_at ?? run.run_started_at ?? run.created_at);
    if (completedMs === null) continue;
    const stem = extractWorkflowStem(run);
    const passed = readTrimmed(run.conclusion).toLowerCase() === "success";
    if (passed && RELEASE_WORKFLOW_RE.test(stem)) releaseCompletedMs.push(completedMs);
    if (REVIEW_WORKFLOW_STEMS.has(stem)) recordRunReviewSignals(run, completedMs, passed, byPr);
  }
  releaseCompletedMs.sort((a, b) => a - b);
  return releaseCompletedMs;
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
  const shaKey = readTrimmed(rec.headSha) || `run:${String(rec.runId ?? completedMs)}`;
  return {
    prNum,
    signal: {
      completedMs,
      passed: readTrimmed(rec.outcome).toLowerCase() === "success",
      shaKey,
    },
  };
}

function collectReviewSignalsFromArtifacts(
  records: readonly Record<string, unknown>[],
  byPr: Map<number, PrReviewSignal[]>,
): void {
  for (const rec of records) {
    const parsed = parseArtifactReviewSignal(rec);
    if (parsed) addReviewSignal(byPr, parsed.prNum, parsed.signal);
  }
}

function findNextReleaseMs(releaseTimestamps: readonly number[], mergedMs: number): number | null {
  for (const ts of releaseTimestamps) {
    if (ts >= mergedMs) return ts;
  }
  return null;
}

function computeReviewPhasePatch(
  ev: Record<string, unknown>,
  signals: readonly PrReviewSignal[],
  createdMs: number | null,
  mergedMs: number,
): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  if (ev.reviewRounds === undefined && signals.length > 0) {
    patch.reviewRounds = Math.max(1, new Set(signals.map((s) => s.shaKey)).size);
  }
  const missingLatency = ev.pushToApprovalMs === undefined && ev.approvalToMergeMs === undefined;
  if (!missingLatency || createdMs === null || signals.length === 0) return patch;
  const firstGreen = signals
    .filter((s) => s.passed && s.completedMs >= createdMs)
    .sort((a, b) => a.completedMs - b.completedMs)[0];
  if (firstGreen) {
    patch.pushToApprovalMs = firstGreen.completedMs - createdMs;
    patch.approvalToMergeMs = mergedMs - firstGreen.completedMs;
  }
  return patch;
}

function enrichSinglePrMergeEvent(
  ev: Record<string, unknown>,
  signalsByPr: ReadonlyMap<number, readonly PrReviewSignal[]>,
  releaseTimestamps: readonly number[],
): Record<string, unknown> {
  if (ev.kind !== "pr-merge") return ev;
  const mergedMs = parseIsoMs(ev.mergedAt ?? ev.recordedAt);
  if (mergedMs === null) return ev;
  const prNum = readPrNum(ev.prNumber);
  const createdMs = parseIsoMs(ev.createdAt);
  const signals =
    prNum === null ? [] : (signalsByPr.get(prNum) ?? []).filter((s) => s.completedMs <= mergedMs);
  const patch = computeReviewPhasePatch(ev, signals, createdMs, mergedMs);
  if (ev.mergeToReleaseMs === undefined) {
    const relMs = findNextReleaseMs(releaseTimestamps, mergedMs);
    if (relMs === null) {
      patch.mergeToReleaseMs = null;
      patch.releasePending = true;
    } else {
      patch.mergeToReleaseMs = relMs - mergedMs;
    }
  }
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
  readonly observedAt: string;
}): Record<string, unknown>[] {
  const signalsByPr = new Map<number, PrReviewSignal[]>();
  const releaseTimestamps = collectReviewSignalsFromRuns(input.rawRuns, signalsByPr);
  collectReviewSignalsFromArtifacts(input.artifactRecords, signalsByPr);

  const enriched = input.prEvents.map((ev) =>
    enrichSinglePrMergeEvent(ev, signalsByPr, releaseTimestamps),
  );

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

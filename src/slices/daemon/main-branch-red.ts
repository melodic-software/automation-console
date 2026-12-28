import { readLowerToken } from "../../shared/kpi-types.ts";
import { mainCheckHealth } from "../../shared/main-health.ts";
import { DEFAULT_ORG_REGISTRY } from "../../shared/registry-defaults.ts";
import {
  CANONICAL_MAIN_CI_STEMS,
  isExcludedFromMainBranchCi,
} from "../../shared/taxonomy-resolver.ts";
import { readTrimmedStr } from "../../shared/telemetry-usage.ts";
import type {
  MainRedInterval,
  OrgRegistrySnapshot,
  RepoMainRedBreakdown,
} from "../../shared/types.ts";
import { parseIsoMs } from "./artifact-timing.ts";
import { COMPLETED, DEFAULT_BRANCH, GATE_EVENT, gatePassed, QUEUE_REF_PREFIX } from "./ci-gate.ts";
import { extractWorkflowStem } from "./telemetry-mappers.ts";

const MAIN_RED_WINDOW_MS = 7 * 86_400_000;
export const MAIN_BRANCH_RUNS_PER_PAGE = 100;

export const MAIN_CI_EVENT = "main-branch-ci";
export const COVERAGE_EVENT = "main-branch-ci-coverage";

function isExcludedWorkflowStem(
  stem: string,
  registry: OrgRegistrySnapshot = DEFAULT_ORG_REGISTRY,
): boolean {
  if (!stem || CANONICAL_MAIN_CI_STEMS.has(stem)) return false;
  return isExcludedFromMainBranchCi(stem, registry);
}

function resolveRunRecordedAt(run: Record<string, unknown>, fallbackIso: string): string {
  for (const candidate of [run.updated_at, run.run_started_at, run.created_at]) {
    if (typeof candidate === "string" && candidate.trim() !== "") return candidate.trim();
  }
  return fallbackIso;
}

function normalizeRepoOrWorkflow(value: unknown): string {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : "default";
}

function toMainBranchCiEvent(
  run: Record<string, unknown>,
  repoKey: string,
  targetBranch: string,
  observedAt: string,
  registry: OrgRegistrySnapshot,
) {
  if (!run || typeof run !== "object" || readLowerToken(run.status) !== COMPLETED) {
    return null;
  }
  const headBranch = typeof run.head_branch === "string" ? run.head_branch.trim() : "";
  const conclusion = readLowerToken(run.conclusion);
  const passed = gatePassed(conclusion);
  if (headBranch !== targetBranch || headBranch.startsWith(QUEUE_REF_PREFIX) || passed === null)
    return null;

  const stem = extractWorkflowStem(run);
  if (isExcludedWorkflowStem(stem, registry)) return null;

  const event = readLowerToken(run.event);
  const scheduled = event === GATE_EVENT.schedule && CANONICAL_MAIN_CI_STEMS.has(stem);
  if (event !== GATE_EVENT.push && !scheduled) return null;
  const headSha = readTrimmedStr(run.head_sha);

  return Object.freeze({
    kind: MAIN_CI_EVENT,
    repository: repoKey,
    workflow: stem || "default",
    branch: targetBranch,
    conclusion,
    event,
    mainHealth: mainCheckHealth(passed),
    ...(headSha ? { headSha } : {}),
    ...(typeof run.run_attempt === "number" ? { runAttempt: run.run_attempt } : {}),
    ...(typeof run.id === "number" ? { runId: run.id } : {}),
    recordedAt: resolveRunRecordedAt(run, observedAt),
  });
}

export function hasCompleteMainWindowCoverage(
  runs: readonly Record<string, unknown>[],
  observedAt: string,
  pageSize = MAIN_BRANCH_RUNS_PER_PAGE,
  defaultBranch = DEFAULT_BRANCH,
  registry: OrgRegistrySnapshot = DEFAULT_ORG_REGISTRY,
): boolean {
  if (runs.length < pageSize) return true;
  const observedAtMs = parseIsoMs(observedAt) ?? Date.now();
  const windowStartMs = observedAtMs - MAIN_RED_WINDOW_MS;
  const qualifying = extractMainBranchCiEvents(
    runs,
    "default",
    defaultBranch,
    observedAt,
    registry,
  );
  return qualifying.some((ev) => {
    const ts = parseIsoMs(ev.recordedAt);
    return ts !== null && ts <= windowStartMs;
  });
}

export function buildMainBranchCoverageEvent(
  repoKey: string,
  defaultBranch: string,
  complete: boolean,
  observedAt: string,
): Record<string, unknown> {
  return Object.freeze({
    kind: COVERAGE_EVENT,
    repository: repoKey,
    branch: defaultBranch.trim() || DEFAULT_BRANCH,
    complete,
    recordedAt: observedAt,
  });
}

export type MainBranchCiEvent = NonNullable<ReturnType<typeof toMainBranchCiEvent>>;

export function extractMainBranchCiEvents(
  runs: readonly Record<string, unknown>[],
  repoKey: string,
  defaultBranch: string,
  observedAt: string,
  registry: OrgRegistrySnapshot = DEFAULT_ORG_REGISTRY,
): MainBranchCiEvent[] {
  const out: MainBranchCiEvent[] = [];
  const targetBranch = defaultBranch.trim() || DEFAULT_BRANCH;
  for (const run of runs) {
    const event = toMainBranchCiEvent(run, repoKey, targetBranch, observedAt, registry);
    if (event) out.push(event);
  }
  return out;
}

interface MainCiPoint {
  readonly ts: number;
  readonly runId: number;
  readonly attempt: number;
  readonly failed: boolean;
}

export interface MainRedBreakdownResult {
  readonly mainRedDurationMs: number | null;
  readonly knownRedDurationMs: number;
  readonly incompleteRepos: readonly string[];
  readonly mainRedByRepo: readonly RepoMainRedBreakdown[];
}

function appendMergedSpan(merged: MainRedInterval[], startMs: number, endMs: number): number {
  const spanMs = Math.round(Math.max(0, endMs - startMs));
  if (spanMs <= 0) return 0;
  merged.push(
    Object.freeze({
      startAt: new Date(startMs).toISOString(),
      endAt: new Date(endMs).toISOString(),
      durationMs: spanMs,
    }),
  );
  return spanMs;
}

function mergeRedIntervals(intervals: readonly (readonly [number, number])[]): {
  readonly durationMs: number;
  readonly intervals: readonly MainRedInterval[];
} {
  if (intervals.length === 0) return { durationMs: 0, intervals: Object.freeze([]) };
  const sorted = [...intervals].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: MainRedInterval[] = [];
  let total = 0;
  let [curStart, curEnd] = sorted[0] ?? [0, 0];
  for (let i = 1; i < sorted.length; i += 1) {
    const [nextStart, nextEnd] = sorted[i] ?? [curStart, curEnd];
    if (nextStart <= curEnd) {
      curEnd = Math.max(curEnd, nextEnd);
      continue;
    }
    total += appendMergedSpan(merged, curStart, curEnd);
    curStart = nextStart;
    curEnd = nextEnd;
  }
  total += appendMergedSpan(merged, curStart, curEnd);
  return { durationMs: total, intervals: Object.freeze(merged) };
}

function parseMainCiPoint(ev: Record<string, unknown>): MainCiPoint | null {
  const passed = gatePassed(ev.conclusion);
  if (passed === null || (ev.mainHealth !== undefined && ev.mainHealth !== mainCheckHealth(passed)))
    return null;
  if (ev.event !== undefined && ev.event !== GATE_EVENT.push && ev.event !== GATE_EVENT.schedule)
    return null;
  if (typeof ev.branch === "string" && ev.branch.startsWith(QUEUE_REF_PREFIX)) return null;
  const ts = parseIsoMs(ev.recordedAt);
  if (ts === null) return null;
  return {
    ts,
    runId: typeof ev.runId === "number" ? ev.runId : 0,
    attempt: typeof ev.runAttempt === "number" ? ev.runAttempt : 0,
    failed: !passed,
  };
}

function indexMainCiEvents(events: readonly Record<string, unknown>[]): {
  readonly byRepoWorkflow: Map<string, Map<string, MainCiPoint[]>>;
  readonly incompleteRepos: Set<string>;
} {
  const byRepoWorkflow = new Map<string, Map<string, MainCiPoint[]>>();
  const incompleteRepos = new Set<string>();

  for (const ev of events) {
    if (!ev || typeof ev !== "object") continue;
    if (ev.kind === COVERAGE_EVENT && typeof ev.complete === "boolean" && !ev.complete) {
      incompleteRepos.add(normalizeRepoOrWorkflow(ev.repository));
      continue;
    }
    if (ev.kind !== MAIN_CI_EVENT) continue;
    const point = parseMainCiPoint(ev);
    if (!point) continue;

    const repoKey = normalizeRepoOrWorkflow(ev.repository);
    const workflow = normalizeRepoOrWorkflow(ev.workflow);
    const workflows = byRepoWorkflow.get(repoKey) ?? new Map<string, MainCiPoint[]>();
    byRepoWorkflow.set(repoKey, workflows);
    const list = workflows.get(workflow) ?? [];
    list.push(point);
    workflows.set(workflow, list);
  }

  return { byRepoWorkflow, incompleteRepos };
}

function collectWorkflowRedIntervals(
  points: MainCiPoint[],
  windowStartMs: number,
  observedAtMs: number,
): {
  readonly intervals: readonly (readonly [number, number])[];
  readonly inWindowRuns: number;
  readonly currentlyRed: boolean;
} {
  points.sort((a, b) => a.ts - b.ts || a.runId - b.runId || a.attempt - b.attempt);
  const intervals: [number, number][] = [];
  let inWindowRuns = 0;
  let redStart: number | null = null;

  for (const point of points) {
    if (point.ts > observedAtMs) break;
    if (point.ts < windowStartMs) {
      redStart = point.failed ? (redStart ?? point.ts) : null;
      continue;
    }
    inWindowRuns += 1;
    if (point.failed) {
      redStart ??= point.ts;
    } else if (redStart !== null) {
      const clippedStart = Math.max(windowStartMs, redStart);
      intervals.push([clippedStart, Math.max(clippedStart, point.ts)]);
      redStart = null;
    }
  }
  if (redStart !== null) {
    const clippedStart = Math.max(windowStartMs, redStart);
    intervals.push([clippedStart, Math.max(clippedStart, observedAtMs)]);
  }
  return { intervals, inWindowRuns, currentlyRed: redStart !== null };
}

function buildRepoBreakdown(
  repository: string,
  workflows: Map<string, MainCiPoint[]>,
  windowStartMs: number,
  observedAtMs: number,
): {
  readonly breakdown: RepoMainRedBreakdown | null;
  readonly inWindowRuns: number;
  readonly hasOverlappingOutage: boolean;
} {
  const repoIntervals: [number, number][] = [];
  let inWindowRuns = 0;
  let repoCurrentlyRed = false;

  for (const points of workflows.values()) {
    const result = collectWorkflowRedIntervals(points, windowStartMs, observedAtMs);
    inWindowRuns += result.inWindowRuns;
    repoCurrentlyRed ||= result.currentlyRed;
    for (const span of result.intervals) repoIntervals.push([span[0], span[1]]);
  }

  const merged = mergeRedIntervals(repoIntervals);
  if (merged.durationMs <= 0 && !repoCurrentlyRed) {
    return { breakdown: null, inWindowRuns, hasOverlappingOutage: repoIntervals.length > 0 };
  }
  const firstEndMs = parseIsoMs(merged.intervals[0]?.endAt);
  const lastEndMs = parseIsoMs(merged.intervals[merged.intervals.length - 1]?.endAt);
  return {
    inWindowRuns,
    hasOverlappingOutage: true,
    breakdown: Object.freeze({
      repository,
      durationMs: merged.durationMs,
      intervals: merged.intervals,
      currentlyRed: repoCurrentlyRed,
      rollsOffAt:
        !repoCurrentlyRed && lastEndMs !== null
          ? new Date(lastEndMs + MAIN_RED_WINDOW_MS).toISOString()
          : null,
      nextRollOffAt:
        firstEndMs === null ? null : new Date(firstEndMs + MAIN_RED_WINDOW_MS).toISOString(),
    }),
  };
}

export function computeMainRedBreakdown(
  events: readonly Record<string, unknown>[],
  observedAt: string,
): MainRedBreakdownResult {
  const observedAtMs = parseIsoMs(observedAt) ?? Date.now();
  const windowStartMs = observedAtMs - MAIN_RED_WINDOW_MS;
  const { byRepoWorkflow, incompleteRepos } = indexMainCiEvents(events);

  let inWindowRuns = 0;
  let hasOverlappingOutage = false;
  let totalRedMs = 0;
  const perRepo: RepoMainRedBreakdown[] = [];

  for (const [repository, workflows] of byRepoWorkflow.entries()) {
    if (incompleteRepos.has(repository)) continue;
    const repoResult = buildRepoBreakdown(repository, workflows, windowStartMs, observedAtMs);
    inWindowRuns += repoResult.inWindowRuns;
    hasOverlappingOutage ||= repoResult.hasOverlappingOutage;
    if (repoResult.breakdown) {
      totalRedMs += repoResult.breakdown.durationMs;
      perRepo.push(repoResult.breakdown);
    }
  }

  const sortedIncomplete = Object.freeze([...incompleteRepos].sort((a, b) => a.localeCompare(b)));
  const knownRedDurationMs = Math.round(totalRedMs);

  if (inWindowRuns === 0 && !hasOverlappingOutage) {
    return Object.freeze({
      mainRedDurationMs: null,
      knownRedDurationMs: 0,
      incompleteRepos: sortedIncomplete,
      mainRedByRepo: Object.freeze([]),
    });
  }

  perRepo.sort((a, b) => b.durationMs - a.durationMs || a.repository.localeCompare(b.repository));

  return Object.freeze({
    mainRedDurationMs: sortedIncomplete.length > 0 ? null : knownRedDurationMs,
    knownRedDurationMs,
    incompleteRepos: sortedIncomplete,
    mainRedByRepo: Object.freeze(perRepo),
  });
}

export function computeMainRedDurationMs(
  events: readonly Record<string, unknown>[],
  observedAt: string,
): number | null {
  return computeMainRedBreakdown(events, observedAt).mainRedDurationMs;
}

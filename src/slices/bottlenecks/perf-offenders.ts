/**
 * Pure helpers for blocked-PR reason deduplication and micro perf-budget offender ranking.
 * Zero I/O.
 */

import { computePercentile } from "../../shared/kpi-rollup.ts";
import { selectPerfBudgetEvents } from "../../shared/perf-budget-dedupe.ts";
import { readNonNegNum, readTrimmedStr } from "../../shared/telemetry-usage.ts";
import { RUNNER_QUEUE_WAIT_THRESHOLD_MS } from "../../shared/thresholds.ts";
import type { PerfBudgetOffender, RunnerQueueWaitSummary } from "../../shared/types.ts";

export { RUNNER_QUEUE_WAIT_THRESHOLD_MS };
export const MAX_PERF_BUDGET_OFFENDERS = 100;
const MAX_PERF_OFFENDERS_PER_REPO = 10;

function firstNonEmptyString(
  record: Record<string, unknown>,
  keys: readonly string[],
): string | undefined {
  return readTrimmedStr(...keys.map((key) => record[key]));
}

function readPositiveNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

/**
 * Collapse repeated blocked-PR reasons while preserving first-seen order,
 * e.g. `["CI Status failed", "CI Status failed"]` -> `"CI Status failed (x2)"`.
 */
export function collapseDuplicateReasons(reasons: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const reason of reasons) {
    counts.set(reason, (counts.get(reason) ?? 0) + 1);
  }
  const parts: string[] = [];
  for (const [reason, count] of counts) {
    parts.push(count > 1 ? `${reason} (x${count})` : reason);
  }
  return parts.join("; ");
}

const REPO_SLUG_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u;

export function compareOffenders(a: PerfBudgetOffender, b: PerfBudgetOffender): number {
  return (
    b.durationMs - a.durationMs ||
    a.repository.localeCompare(b.repository) ||
    a.job.localeCompare(b.job)
  );
}

function resolveBreachScope(breachRepos: ReadonlySet<string>): string {
  return breachRepos.size === 1 ? ([...breachRepos][0] ?? "fleet") : "fleet";
}

export function synthesizeGitHubRunUrl(repository: string, runId: unknown): string | undefined {
  if (!REPO_SLUG_PATTERN.test(repository)) return undefined;
  const idStr =
    typeof runId === "number" && Number.isFinite(runId) && runId > 0
      ? String(Math.trunc(runId))
      : typeof runId === "string" && /^\d+$/u.test(runId.trim())
        ? runId.trim()
        : null;
  return idStr ? `https://github.com/${repository}/actions/runs/${idStr}` : undefined;
}

function toPerfOffenderCandidate(
  ev: Record<string, unknown>,
  defaultBudgetMs: number,
): PerfBudgetOffender | null {
  const durationMs = readNonNegNum(ev.durationMs);
  if (durationMs === undefined) return null;
  const kind = typeof ev.kind === "string" ? ev.kind : "";
  const eventBudgetMs =
    kind === "perf-check" ? (readPositiveNumber(ev.budgetMs) ?? defaultBudgetMs) : defaultBudgetMs;
  if (durationMs <= eventBudgetMs) return null;

  const job =
    firstNonEmptyString(ev, ["jobName", "job", "checkName", "name", "workflow", "lane", "stage"]) ??
    "unknown-check";
  const repository = firstNonEmptyString(ev, ["repository", "repo"]) ?? "unknown";
  const explicitUrl = firstNonEmptyString(ev, ["url", "htmlUrl", "html_url", "runUrl", "checkUrl"]);
  const url = explicitUrl ?? synthesizeGitHubRunUrl(repository, ev.runId);
  const hasJobIdentity =
    ev.recordKind === "job" ||
    ev.jobId !== undefined ||
    typeof ev.jobName === "string" ||
    typeof ev.job === "string";
  const recordKind: "job" | "run" = hasJobIdentity ? "job" : "run";
  const queueWaitMs = readNonNegNum(ev.queueWaitMs);
  const interJobHopWaitMs = readNonNegNum(ev.interJobHopWaitMs);
  const recordedAt = firstNonEmptyString(ev, ["recordedAt", "timestamp", "completedAt"]);

  return Object.freeze({
    job,
    repository,
    durationMs,
    recordKind,
    ...(eventBudgetMs === defaultBudgetMs ? {} : { budgetMs: eventBudgetMs }),
    ...(url === undefined ? {} : { url }),
    ...(queueWaitMs === undefined ? {} : { queueWaitMs }),
    ...(interJobHopWaitMs === undefined ? {} : { interJobHopWaitMs }),
    ...(recordedAt === undefined ? {} : { recordedAt }),
  });
}

function groupCandidatesByRepo(
  candidates: readonly PerfBudgetOffender[],
): Map<string, PerfBudgetOffender[]> {
  const byRepo = new Map<string, PerfBudgetOffender[]>();
  for (const item of candidates) {
    const bucket = byRepo.get(item.repository);
    if (bucket) bucket.push(item);
    else byRepo.set(item.repository, [item]);
  }
  return byRepo;
}

function addRoundRobinRank(
  byRepo: ReadonlyMap<string, readonly PerfBudgetOffender[]>,
  rank: number,
  cap: number,
  selected: Set<PerfBudgetOffender>,
): void {
  for (const bucket of byRepo.values()) {
    if (selected.size >= cap) return;
    const item = bucket[rank];
    if (item) selected.add(item);
  }
}

function selectFairTopOffenders(
  candidates: readonly PerfBudgetOffender[],
  cap: number,
): PerfBudgetOffender[] {
  const byRepo = groupCandidatesByRepo(candidates);
  const selected = new Set<PerfBudgetOffender>();
  for (let rank = 0; rank < MAX_PERF_OFFENDERS_PER_REPO && selected.size < cap; rank += 1) {
    addRoundRobinRank(byRepo, rank, cap, selected);
  }
  for (const item of candidates) {
    if (selected.size >= cap) break;
    selected.add(item);
  }
  return candidates.filter((item) => selected.has(item));
}

/**
 * Extract the top N slowest perf-budget breaching checks/jobs (`durationMs > budgetMs`)
 * from telemetry events and determine their aggregated repository scope.
 */
export function extractPerfBudgetOffenders(
  events: readonly Record<string, unknown>[],
  defaultBudgetMs: number,
): {
  readonly repository: string;
  readonly topOffenders: readonly PerfBudgetOffender[];
} {
  const candidates: PerfBudgetOffender[] = [];
  const breachRepos = new Set<string>();

  for (const ev of selectPerfBudgetEvents(events)) {
    const candidate = toPerfOffenderCandidate(ev, defaultBudgetMs);
    if (!candidate) continue;
    if (candidate.repository !== "unknown") {
      breachRepos.add(candidate.repository);
    }
    candidates.push(candidate);
  }

  candidates.sort(compareOffenders);

  const topOffenders = selectFairTopOffenders(candidates, MAX_PERF_BUDGET_OFFENDERS);
  const repository = resolveBreachScope(breachRepos);

  return Object.freeze({
    repository,
    topOffenders: Object.freeze(topOffenders),
  });
}

const QUEUE_WAIT_EVENT_KINDS = new Set(["runner-queue-wait", "perf-check", "workflow-run"]);

interface QueueWaitSample {
  readonly job: string;
  readonly repository: string;
  readonly queueWaitMs: number;
  readonly interJobHopWaitMs?: number;
  readonly url?: string;
  readonly priority: number;
}

function readQueueWaitRunKey(ev: Record<string, unknown>, repository: string): string | null {
  const rawRunId = ev.runId;
  if (typeof rawRunId !== "number" && !(typeof rawRunId === "string" && rawRunId.trim() !== "")) {
    return null;
  }
  const rawAttempt = ev.runAttempt ?? ev.attempt ?? ev.run_attempt;
  const attempt =
    typeof rawAttempt === "number" && Number.isFinite(rawAttempt) && rawAttempt >= 1
      ? String(Math.floor(rawAttempt))
      : typeof rawAttempt === "string" && rawAttempt.trim() !== ""
        ? rawAttempt.trim()
        : "1";
  return `${repository}:${String(rawRunId).trim()}:${attempt}`;
}

function parseQueueWaitSample(
  ev: Record<string, unknown>,
): { readonly sample: QueueWaitSample; readonly runKey: string | null } | null {
  if (!ev || typeof ev !== "object") return null;
  const kind = typeof ev.kind === "string" ? ev.kind : "";
  if (!QUEUE_WAIT_EVENT_KINDS.has(kind)) return null;
  const queueWaitMs = readNonNegNum(ev.queueWaitMs);
  if (queueWaitMs === undefined) return null;

  const job =
    firstNonEmptyString(ev, ["name", "workflow", "job", "lane", "stage"]) ?? "workflow-run";
  const repository = firstNonEmptyString(ev, ["repository", "repo"]) ?? "unknown";
  const url = firstNonEmptyString(ev, ["url", "htmlUrl", "html_url", "runUrl"]);
  const priority =
    (kind === "runner-queue-wait" ? 4 : 0) +
    (repository === "unknown" ? 0 : 2) +
    (url === undefined ? 0 : 1);
  const interJobHopWaitMs = readNonNegNum(ev.interJobHopWaitMs);

  return {
    sample: {
      job,
      repository,
      queueWaitMs,
      ...(interJobHopWaitMs === undefined ? {} : { interJobHopWaitMs }),
      ...(url === undefined ? {} : { url }),
      priority,
    },
    runKey: readQueueWaitRunKey(ev, repository),
  };
}

function collectQueueWaitSamples(events: readonly Record<string, unknown>[]): QueueWaitSample[] {
  const dedupedByRun = new Map<string, QueueWaitSample>();
  const unkeyed: QueueWaitSample[] = [];
  for (const ev of events) {
    const parsed = parseQueueWaitSample(ev);
    if (!parsed) continue;
    if (parsed.runKey === null) {
      unkeyed.push(parsed.sample);
    } else {
      const prev = dedupedByRun.get(parsed.runKey);
      if (!prev || parsed.sample.priority > prev.priority) {
        dedupedByRun.set(parsed.runKey, parsed.sample);
      }
    }
  }
  return [...dedupedByRun.values(), ...unkeyed];
}

function maxNumberOrNull(values: readonly number[]): number | null {
  let max: number | null = null;
  for (const val of values) {
    if (max === null || val > max) max = val;
  }
  return max;
}

function collectBreachingQueueSamples(
  samples: readonly QueueWaitSample[],
  thresholdMs: number,
): { readonly breaching: PerfBudgetOffender[]; readonly breachRepos: Set<string> } {
  const breaching: PerfBudgetOffender[] = [];
  const breachRepos = new Set<string>();
  for (const s of samples) {
    if (s.queueWaitMs <= thresholdMs) continue;
    if (s.repository !== "unknown") breachRepos.add(s.repository);
    breaching.push(
      Object.freeze({
        job: s.job,
        repository: s.repository,
        durationMs: s.queueWaitMs,
        ...(s.url === undefined ? {} : { url: s.url }),
      }),
    );
  }
  breaching.sort(compareOffenders);
  return { breaching, breachRepos };
}

/**
 * Aggregate runner queue-wait telemetry (`created_at -> run_started_at`) separately
 * from job execution time, flagging sustained runner queue wait above `thresholdMs` (default 5m).
 */
export function analyzeRunnerQueueWait(
  events: readonly Record<string, unknown>[],
  thresholdMs = RUNNER_QUEUE_WAIT_THRESHOLD_MS,
): {
  readonly summary: RunnerQueueWaitSummary;
  readonly repository: string;
  readonly topOffenders: readonly PerfBudgetOffender[];
} {
  const samples = collectQueueWaitSamples(events);
  const waits = samples.map((s) => s.queueWaitMs);
  const hopWaits = samples
    .map((s) => s.interJobHopWaitMs)
    .filter((v): v is number => v !== undefined);
  const p50Ms = computePercentile(waits, 50);
  const p95Ms = computePercentile(waits, 95);
  const maxMs = maxNumberOrNull(waits);

  const { breaching, breachRepos } = collectBreachingQueueSamples(samples, thresholdMs);
  const breachCount = breaching.length;
  const breachRate = samples.length > 0 ? breachCount / samples.length : 0;
  const sustained =
    (breachCount >= 2 && ((p95Ms !== null && p95Ms > thresholdMs) || breachRate >= 0.02)) ||
    (samples.length > 0 && p50Ms !== null && p50Ms > thresholdMs);
  const repository = resolveBreachScope(breachRepos);

  return Object.freeze({
    summary: Object.freeze({
      sampleCount: samples.length,
      breachCount,
      p50Ms,
      p95Ms,
      maxMs,
      thresholdMs,
      sustained,
      ...(hopWaits.length > 0
        ? {
            hopSampleCount: hopWaits.length,
            p50HopWaitMs: computePercentile(hopWaits, 50),
            p95HopWaitMs: computePercentile(hopWaits, 95),
            maxHopWaitMs: maxNumberOrNull(hopWaits),
          }
        : {}),
    }),
    repository,
    topOffenders: Object.freeze(breaching.slice(0, MAX_PERF_BUDGET_OFFENDERS)),
  });
}

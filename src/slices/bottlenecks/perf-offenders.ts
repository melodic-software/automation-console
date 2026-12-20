/**
 * Pure helpers for blocked-PR reason deduplication and micro perf-budget offender ranking.
 * Zero I/O.
 */

import { computePercentile } from "../../shared/kpi-rollup.ts";
import { selectPerfBudgetEvents } from "../../shared/perf-budget-dedupe.ts";
import { RUNNER_QUEUE_WAIT_THRESHOLD_MS } from "../../shared/thresholds.ts";
import type { PerfBudgetOffender, RunnerQueueWaitSummary } from "../../shared/types.ts";

export { RUNNER_QUEUE_WAIT_THRESHOLD_MS };
export const MAX_PERF_BUDGET_OFFENDERS = 100;
const MAX_PERF_OFFENDERS_PER_REPO = 10;

function firstNonEmptyString(
  record: Record<string, unknown>,
  keys: readonly string[],
): string | undefined {
  for (const key of keys) {
    const val = record[key];
    if (typeof val === "string" && val.trim() !== "") {
      return val.trim();
    }
  }
  return undefined;
}

function readNonNegNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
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

function synthesizeGitHubRunUrl(repository: string, runId: unknown): string | undefined {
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
  const durationMs = readNonNegNumber(ev.durationMs);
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
  const queueWaitMs = readNonNegNumber(ev.queueWaitMs);
  const interJobHopWaitMs = readNonNegNumber(ev.interJobHopWaitMs);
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

function groupCandidateIndicesByRepo(
  candidates: readonly PerfBudgetOffender[],
): Map<string, number[]> {
  const indicesByRepo = new Map<string, number[]>();
  for (let i = 0; i < candidates.length; i += 1) {
    const item = candidates[i];
    if (!item) continue;
    let bucket = indicesByRepo.get(item.repository);
    if (!bucket) {
      bucket = [];
      indicesByRepo.set(item.repository, bucket);
    }
    bucket.push(i);
  }
  return indicesByRepo;
}

function addRoundRobinRank(
  indicesByRepo: ReadonlyMap<string, readonly number[]>,
  rank: number,
  cap: number,
  selectedIndices: Set<number>,
): void {
  for (const bucket of indicesByRepo.values()) {
    if (selectedIndices.size >= cap) return;
    const idx = bucket[rank];
    if (idx !== undefined) selectedIndices.add(idx);
  }
}

function selectFairTopOffenders(
  candidates: readonly PerfBudgetOffender[],
  cap: number,
): PerfBudgetOffender[] {
  if (cap <= 0 || candidates.length === 0) return [];
  const indicesByRepo = groupCandidateIndicesByRepo(candidates);
  const selectedIndices = new Set<number>();
  for (let rank = 0; rank < MAX_PERF_OFFENDERS_PER_REPO && selectedIndices.size < cap; rank += 1) {
    addRoundRobinRank(indicesByRepo, rank, cap, selectedIndices);
  }
  for (let i = 0; i < candidates.length && selectedIndices.size < cap; i += 1) {
    selectedIndices.add(i);
  }
  return [...selectedIndices]
    .sort((a, b) => a - b)
    .map((idx) => candidates[idx])
    .filter((item): item is PerfBudgetOffender => item !== undefined);
}

/**
 * Extract the top N slowest perf-budget breaching checks/jobs (`durationMs > budgetMs`)
 * from telemetry events and determine their aggregated repository scope.
 */
export function extractPerfBudgetOffenders(
  events: readonly Record<string, unknown>[],
  defaultBudgetMs: number,
  maxOffenders = MAX_PERF_BUDGET_OFFENDERS,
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

  candidates.sort(
    (a, b) =>
      b.durationMs - a.durationMs ||
      a.repository.localeCompare(b.repository) ||
      a.job.localeCompare(b.job),
  );

  const topOffenders = selectFairTopOffenders(candidates, Math.max(0, maxOffenders));
  const repository = breachRepos.size === 1 ? ([...breachRepos][0] ?? "fleet") : "fleet";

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
  const queueWaitMs = readNonNegNumber(ev.queueWaitMs);
  if (queueWaitMs === undefined) return null;

  const job =
    firstNonEmptyString(ev, ["name", "workflow", "job", "lane", "stage"]) ?? "workflow-run";
  const repository = firstNonEmptyString(ev, ["repository", "repo"]) ?? "unknown";
  const url = firstNonEmptyString(ev, ["url", "htmlUrl", "html_url", "runUrl"]);
  const priority =
    (kind === "runner-queue-wait" ? 4 : 0) +
    (repository === "unknown" ? 0 : 2) +
    (url === undefined ? 0 : 1);
  const interJobHopWaitMs = readNonNegNumber(ev.interJobHopWaitMs);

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
  breaching.sort(
    (a, b) =>
      b.durationMs - a.durationMs ||
      a.repository.localeCompare(b.repository) ||
      a.job.localeCompare(b.job),
  );
  return { breaching, breachRepos };
}

/**
 * Aggregate runner queue-wait telemetry (`created_at -> run_started_at`) separately
 * from job execution time, flagging sustained runner queue wait above `thresholdMs` (default 5m).
 */
export function analyzeRunnerQueueWait(
  events: readonly Record<string, unknown>[],
  thresholdMs = RUNNER_QUEUE_WAIT_THRESHOLD_MS,
  maxOffenders = MAX_PERF_BUDGET_OFFENDERS,
): {
  readonly summary: RunnerQueueWaitSummary;
  readonly repository: string;
  readonly topOffenders: readonly PerfBudgetOffender[];
} {
  const samples = collectQueueWaitSamples(events);
  const waits = samples.map((s) => s.queueWaitMs);
  const hopWaits = samples
    .map((s) => s.interJobHopWaitMs)
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0);
  const p50Ms = computePercentile(waits, 50);
  const p95Ms = computePercentile(waits, 95);
  const maxMs = maxNumberOrNull(waits);

  const { breaching, breachRepos } = collectBreachingQueueSamples(samples, thresholdMs);
  const breachCount = breaching.length;
  const breachRate = samples.length > 0 ? breachCount / samples.length : 0;
  const sustained =
    (breachCount >= 2 && ((p95Ms !== null && p95Ms > thresholdMs) || breachRate >= 0.02)) ||
    (samples.length > 0 && p50Ms !== null && p50Ms > thresholdMs);
  const repository = breachRepos.size === 1 ? ([...breachRepos][0] ?? "fleet") : "fleet";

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
    topOffenders: Object.freeze(breaching.slice(0, Math.max(0, maxOffenders))),
  });
}

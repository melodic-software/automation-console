/**
 * Pure helpers for blocked-PR reason deduplication and micro perf-budget offender ranking.
 * Zero I/O.
 */

import { computePercentile } from "../../shared/kpi-rollup.ts";
import { selectPerfBudgetEvents } from "../../shared/perf-budget-dedupe.ts";
import type { PerfBudgetOffender, RunnerQueueWaitSummary } from "../../shared/types.ts";

export const MAX_PERF_BUDGET_OFFENDERS = 100;
export const MAX_PERF_OFFENDERS_PER_REPO = 10;
export const RUNNER_QUEUE_WAIT_THRESHOLD_MS = 300_000;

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
    const kind = typeof ev.kind === "string" ? ev.kind : "";
    const durationMs =
      typeof ev.durationMs === "number" && Number.isFinite(ev.durationMs) && ev.durationMs >= 0
        ? ev.durationMs
        : null;
    if (durationMs === null) continue;

    const eventBudgetMs =
      kind === "perf-check" &&
      typeof ev.budgetMs === "number" &&
      Number.isFinite(ev.budgetMs) &&
      ev.budgetMs > 0
        ? ev.budgetMs
        : defaultBudgetMs;
    if (durationMs <= eventBudgetMs) continue;

    const job =
      firstNonEmptyString(ev, [
        "jobName",
        "job",
        "checkName",
        "name",
        "workflow",
        "lane",
        "stage",
      ]) ?? "unknown-check";
    const repository = firstNonEmptyString(ev, ["repository", "repo"]) ?? "unknown";
    const explicitUrl = firstNonEmptyString(ev, [
      "url",
      "htmlUrl",
      "html_url",
      "runUrl",
      "checkUrl",
    ]);
    const url = explicitUrl ?? synthesizeGitHubRunUrl(repository, ev.runId);
    const hasJobIdentity =
      ev.recordKind === "job" ||
      ev.jobId !== undefined ||
      typeof ev.jobName === "string" ||
      typeof ev.job === "string";
    const recordKind: "job" | "run" = hasJobIdentity ? "job" : "run";
    const queueWaitMs =
      typeof ev.queueWaitMs === "number" && Number.isFinite(ev.queueWaitMs) && ev.queueWaitMs >= 0
        ? ev.queueWaitMs
        : undefined;
    const interJobHopWaitMs =
      typeof ev.interJobHopWaitMs === "number" &&
      Number.isFinite(ev.interJobHopWaitMs) &&
      ev.interJobHopWaitMs >= 0
        ? ev.interJobHopWaitMs
        : undefined;

    if (repository !== "unknown") {
      breachRepos.add(repository);
    }
    candidates.push(
      Object.freeze({
        job,
        repository,
        durationMs,
        recordKind,
        ...(eventBudgetMs === defaultBudgetMs ? {} : { budgetMs: eventBudgetMs }),
        ...(url === undefined ? {} : { url }),
        ...(queueWaitMs === undefined ? {} : { queueWaitMs }),
        ...(interJobHopWaitMs === undefined ? {} : { interJobHopWaitMs }),
      }),
    );
  }

  candidates.sort(
    (a, b) =>
      b.durationMs - a.durationMs ||
      a.repository.localeCompare(b.repository) ||
      a.job.localeCompare(b.job),
  );

  const cap = Math.max(0, maxOffenders);
  const selectedIndices = new Set<number>();
  const perRepoCount = new Map<string, number>();
  // Guarantee per-repo top-10 representation before filling remaining fleet slots
  for (let i = 0; i < candidates.length && selectedIndices.size < cap; i += 1) {
    const item = candidates[i];
    if (!item) continue;
    const count = perRepoCount.get(item.repository) ?? 0;
    if (count < MAX_PERF_OFFENDERS_PER_REPO) {
      selectedIndices.add(i);
      perRepoCount.set(item.repository, count + 1);
    }
  }
  for (let i = 0; i < candidates.length && selectedIndices.size < cap; i += 1) {
    selectedIndices.add(i);
  }
  const topOffenders = [...selectedIndices]
    .sort((a, b) => a - b)
    .map((idx) => candidates[idx])
    .filter((item): item is PerfBudgetOffender => item !== undefined);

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
  const dedupedByRun = new Map<string, QueueWaitSample>();
  const unkeyed: QueueWaitSample[] = [];

  for (const ev of events) {
    if (!ev || typeof ev !== "object") continue;
    const kind = typeof ev.kind === "string" ? ev.kind : "";
    if (!QUEUE_WAIT_EVENT_KINDS.has(kind)) continue;
    const queueWaitMs =
      typeof ev.queueWaitMs === "number" && Number.isFinite(ev.queueWaitMs) && ev.queueWaitMs >= 0
        ? ev.queueWaitMs
        : null;
    if (queueWaitMs === null) continue;

    const job =
      firstNonEmptyString(ev, ["name", "workflow", "job", "lane", "stage"]) ?? "workflow-run";
    const repository = firstNonEmptyString(ev, ["repository", "repo"]) ?? "unknown";
    const url = firstNonEmptyString(ev, ["url", "htmlUrl", "html_url", "runUrl"]);
    const priority =
      (kind === "runner-queue-wait" ? 4 : 0) +
      (repository === "unknown" ? 0 : 2) +
      (url === undefined ? 0 : 1);
    const interJobHopWaitMs =
      typeof ev.interJobHopWaitMs === "number" &&
      Number.isFinite(ev.interJobHopWaitMs) &&
      ev.interJobHopWaitMs >= 0
        ? ev.interJobHopWaitMs
        : undefined;
    const sample: QueueWaitSample = {
      job,
      repository,
      queueWaitMs,
      ...(interJobHopWaitMs === undefined ? {} : { interJobHopWaitMs }),
      ...(url === undefined ? {} : { url }),
      priority,
    };

    const rawRunId = ev.runId;
    const rawAttempt = ev.runAttempt ?? ev.attempt ?? ev.run_attempt;
    const attempt =
      typeof rawAttempt === "number" && Number.isFinite(rawAttempt) && rawAttempt >= 1
        ? String(Math.floor(rawAttempt))
        : typeof rawAttempt === "string" && rawAttempt.trim() !== ""
          ? rawAttempt.trim()
          : "1";
    const runKey =
      typeof rawRunId === "number" || (typeof rawRunId === "string" && rawRunId.trim() !== "")
        ? `${repository}:${String(rawRunId).trim()}:${attempt}`
        : null;
    if (runKey === null) {
      unkeyed.push(sample);
    } else {
      const prev = dedupedByRun.get(runKey);
      if (!prev || sample.priority > prev.priority) {
        dedupedByRun.set(runKey, sample);
      }
    }
  }

  const samples = [...dedupedByRun.values(), ...unkeyed];
  const waits = samples.map((s) => s.queueWaitMs);
  const hopWaits = samples
    .map((s) => s.interJobHopWaitMs)
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0);
  const p50Ms = computePercentile(waits, 50);
  const p95Ms = computePercentile(waits, 95);
  let maxMs: number | null = null;
  for (const w of waits) {
    if (maxMs === null || w > maxMs) maxMs = w;
  }
  const p50HopWaitMs = computePercentile(hopWaits, 50);
  const p95HopWaitMs = computePercentile(hopWaits, 95);
  let maxHopWaitMs: number | null = null;
  for (const h of hopWaits) {
    if (maxHopWaitMs === null || h > maxHopWaitMs) maxHopWaitMs = h;
  }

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
            p50HopWaitMs,
            p95HopWaitMs,
            maxHopWaitMs,
          }
        : {}),
    }),
    repository,
    topOffenders: Object.freeze(breaching.slice(0, Math.max(0, maxOffenders))),
  });
}

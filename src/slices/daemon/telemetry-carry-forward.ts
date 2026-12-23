/**
 * Persisted 0ms OTel timing backfill and last-known-good closed-PR/workflow-run
 * carry-forward helpers for `telemetry-collector.ts`.
 */

import { extractOtlpSpanOutcomes } from "../../shared/otlp-span-outcomes.ts";
import type { MonitoredRepoConfig } from "../../shared/types.ts";
import type { CachedArtifactEntry } from "./artifact-disk-cache.ts";
import { enrichArtifactRecordsWithRunTiming, type WorkflowRunTiming } from "./artifact-timing.ts";

export function collectFailedSpanRunIds(records: readonly Record<string, unknown>[]): Set<string> {
  const failed = new Set<string>();
  const addRecord = (rec: Record<string, unknown>) => {
    const outcome = typeof rec.outcome === "string" ? rec.outcome.toLowerCase() : "";
    if (outcome !== "failure" && outcome !== "timeout" && outcome !== "error") return;
    const runId = rec.runId === undefined || rec.runId === null ? "" : String(rec.runId).trim();
    if (!runId) return;
    const attempt =
      typeof rec.runAttempt === "number" && rec.runAttempt >= 1 ? Math.floor(rec.runAttempt) : 1;
    failed.add(`${runId}:${attempt}`);
  };
  for (const rec of records) {
    if (Array.isArray(rec.resourceSpans)) {
      for (const candidate of extractOtlpSpanOutcomes(rec)) {
        if (!candidate.isSyntheticFallback) addRecord(candidate.record);
      }
    } else if (rec.kind === "lane-outcome") {
      addRecord(rec);
    }
  }
  return failed;
}

export function indexCachedArtifactsByRepo(
  entries: Iterable<readonly [number, CachedArtifactEntry]>,
): Map<string, CachedArtifactEntry[]> {
  const map = new Map<string, CachedArtifactEntry[]>();
  for (const [, entry] of entries) {
    const bucket = map.get(entry.repository) ?? [];
    bucket.push(entry);
    map.set(entry.repository, bucket);
  }
  return map;
}

export function rotateTargets(
  targets: readonly MonitoredRepoConfig[],
  offset: number,
): readonly MonitoredRepoConfig[] {
  if (targets.length <= 1) return targets;
  const idx = offset % targets.length;
  return [...targets.slice(idx), ...targets.slice(0, idx)];
}

/**
 * Persist positive workflow-run timing backfills into cached artifact entries so
 * previously-0ms OTLP spans retain real durations across restarts and past the
 * latest-50-run page window.
 */
export function backfillCachedArtifactEntries(
  entries: readonly CachedArtifactEntry[],
  runTimingById: ReadonlyMap<string, WorkflowRunTiming>,
  setCachedArtifact: (id: number, entry: CachedArtifactEntry) => void,
): void {
  if (runTimingById.size === 0 || entries.length === 0) return;
  for (const entry of entries) {
    if (entry.records.length === 0) continue;
    const enriched = enrichArtifactRecordsWithRunTiming(entry.records, runTimingById);
    const changed = enriched.some((rec, idx) => rec !== entry.records[idx]);
    if (!changed) continue;
    setCachedArtifact(
      entry.id,
      Object.freeze({
        ...entry,
        records: Object.freeze(enriched),
      }),
    );
  }
}

export interface RepoTelemetryCarryForward {
  readonly prEvents: readonly Record<string, unknown>[];
  readonly runEvents: readonly Record<string, unknown>[];
  readonly rawRuns: readonly Record<string, unknown>[];
  readonly runTimingById: ReadonlyMap<string, WorkflowRunTiming>;
  readonly releaseWindowStartMs: number | null;
}

/**
 * Per-repo last-known-good store for closed-PR and workflow-run telemetry so a
 * budget-reserve or transient error cycle carries forward prior data instead of
 * zeroing out lead time, autonomous merge share, and main-branch health.
 */
export function createRepoTelemetryCarryForward() {
  const closedPrsByRepo = new Map<string, readonly Record<string, unknown>[]>();
  const runsByRepo = new Map<string, Omit<RepoTelemetryCarryForward, "prEvents">>();

  return Object.freeze({
    resolveClosedPrs(
      repoKey: string,
      fresh: readonly Record<string, unknown>[],
      failed: boolean,
    ): readonly Record<string, unknown>[] {
      if (!failed) {
        closedPrsByRepo.set(repoKey, Object.freeze([...fresh]));
        return fresh;
      }
      return closedPrsByRepo.get(repoKey) ?? fresh;
    },
    resolveRuns(
      repoKey: string,
      fresh: Omit<RepoTelemetryCarryForward, "prEvents">,
      failed: boolean,
    ): Omit<RepoTelemetryCarryForward, "prEvents"> {
      if (!failed) {
        runsByRepo.set(repoKey, fresh);
        return fresh;
      }
      return runsByRepo.get(repoKey) ?? fresh;
    },
  });
}

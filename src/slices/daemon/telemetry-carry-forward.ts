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

export interface RepoRunTelemetry {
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
  const runsByRepo = new Map<string, RepoRunTelemetry>();
  const mainEventsByRepo = new Map<string, readonly Record<string, unknown>[]>();

  return Object.freeze({
    /** A failed collection may be partial, so fresh PRs override their stored records. */
    resolveClosedPrs(
      repoKey: string,
      fresh: readonly Record<string, unknown>[],
      failed: boolean,
    ): readonly Record<string, unknown>[] {
      const freshPrNumbers = new Set(fresh.map((ev) => ev.prNumber));
      const retained = failed
        ? (closedPrsByRepo.get(repoKey) ?? []).filter((ev) => !freshPrNumbers.has(ev.prNumber))
        : [];
      const resolved = Object.freeze([...fresh, ...retained]);
      closedPrsByRepo.set(repoKey, resolved);
      return resolved;
    },
    resolveRuns(repoKey: string, fresh: RepoRunTelemetry, failed: boolean): RepoRunTelemetry {
      if (!failed) {
        runsByRepo.set(repoKey, fresh);
        return fresh;
      }
      return runsByRepo.get(repoKey) ?? fresh;
    },
    /**
     * Stored main-branch events replace fresh ones only when `carry` is set; a failed
     * fetch is never stored.
     */
    resolveMainEvents(
      repoKey: string,
      fresh: readonly Record<string, unknown>[],
      failed: boolean,
      carry: boolean,
    ): readonly Record<string, unknown>[] {
      if (!failed) {
        mainEventsByRepo.set(repoKey, fresh);
        return fresh;
      }
      return carry ? (mainEventsByRepo.get(repoKey) ?? fresh) : fresh;
    },
  });
}

/**
 * Bounded rolling multi-cycle window for fleet and per-repo concurrency samples.
 * Prevents a single busy cycle from triggering a sustained `"100.0% of samples"` saturation alert
 * once subsequent non-saturated cycles are observed, while keeping memory strictly bounded.
 */

import { DEFAULT_MAX_CONCURRENT } from "../../shared/thresholds.ts";
import type { RepoSnapshotInput } from "../../shared/types.ts";

const MAX_CONCURRENCY_HISTORY = 24;
const MAX_TRACKED_REPOS = 256;

interface ConcurrencyWindowTracker {
  readonly record: (
    snapshots: readonly RepoSnapshotInput[],
    observedAt: string,
  ) => readonly Record<string, unknown>[];
  readonly getRepoCount: () => number;
}

function appendBounded(
  bucket: Record<string, unknown>[],
  sample: Record<string, unknown>,
  maxHistory: number,
): void {
  bucket.push(sample);
  if (bucket.length > maxHistory) bucket.shift();
}

function pruneInactiveRepos(
  repoHistory: Map<string, Record<string, unknown>[]>,
  activeRepos: ReadonlySet<string>,
  maxRepos: number,
): void {
  if (repoHistory.size <= maxRepos) return;
  for (const key of repoHistory.keys()) {
    if (!activeRepos.has(key)) {
      repoHistory.delete(key);
      if (repoHistory.size <= maxRepos) return;
    }
  }
}

/**
 * Create a bounded rolling multi-cycle concurrency sample tracker for fleet and per-repo capacity.
 */
export function createConcurrencyWindowTracker(
  maxHistory = MAX_CONCURRENCY_HISTORY,
  maxRepos = MAX_TRACKED_REPOS,
): ConcurrencyWindowTracker {
  const limit = Math.max(1, maxHistory);
  const fleetHistory: Record<string, unknown>[] = [];
  const repoHistory = new Map<string, Record<string, unknown>[]>();

  function record(
    snapshots: readonly RepoSnapshotInput[],
    observedAt: string,
  ): readonly Record<string, unknown>[] {
    if (snapshots.length === 0) return Object.freeze([]);
    let activeSlots = 0;
    let maxConcurrent = 0;
    const activeRepos = new Set<string>();

    for (const snap of snapshots) {
      const repository = `${snap.owner}/${snap.repo}`;
      activeRepos.add(repository);
      const snapMax = Math.max(1, snap.maxConcurrent ?? DEFAULT_MAX_CONCURRENT);
      const snapActive = snap.activeWipSlots ?? snap.prs.filter((p) => !p.isDraft).length;
      activeSlots += snapActive;
      maxConcurrent += snapMax;
      const bucket = repoHistory.get(repository) ?? [];
      appendBounded(
        bucket,
        Object.freeze({
          kind: "concurrency-sample",
          scope: "repo",
          repository,
          activeSlots: snapActive,
          maxConcurrent: snapMax,
          recordedAt: observedAt,
        }),
        limit,
      );
      repoHistory.set(repository, bucket);
    }

    pruneInactiveRepos(repoHistory, activeRepos, maxRepos);
    appendBounded(
      fleetHistory,
      Object.freeze({
        kind: "concurrency-sample",
        activeSlots,
        maxConcurrent: Math.max(1, maxConcurrent),
        recordedAt: observedAt,
      }),
      limit,
    );

    const emitted: Record<string, unknown>[] = [...fleetHistory];
    for (const repoKey of activeRepos) {
      const samples = repoHistory.get(repoKey);
      if (samples) emitted.push(...samples);
    }
    return Object.freeze(emitted);
  }

  return Object.freeze({
    record,
    getRepoCount: () => repoHistory.size,
  });
}

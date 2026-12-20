/**
 * Merge-queue gate workflow filtering and eviction conclusion classification.
 * Delegates non-gating automerge filtering to `src/shared/taxonomy-resolver.ts`.
 */

import { isNonGatingMergeQueueWorkflow } from "../../shared/taxonomy-resolver.ts";

export const MERGE_QUEUE_NON_GATING_WORKFLOWS: ReadonlySet<string> = new Set([
  "pr-automerge-dependabot-queue",
  "pr-automerge-dependabot",
  "pr-automerge-dependabot-hosted",
  "pr-automerge-version-bump",
  "pr-automerge-agent",
  "automerge-dependabot-queue",
  "automerge-dependabot",
]);

const PRIMARY_MERGE_QUEUE_FAILURE_CONCLUSIONS: ReadonlySet<string> = new Set([
  "failure",
  "timed_out",
  "startup_failure",
]);

const MERGE_QUEUE_EVICTION_CONCLUSIONS: ReadonlySet<string> = new Set([
  ...PRIMARY_MERGE_QUEUE_FAILURE_CONCLUSIONS,
  "cancelled",
]);

export function isMergeQueueGateWorkflow(stem: string): boolean {
  if (typeof stem !== "string") return false;
  const base = stem.trim().replaceAll("\\", "/").split("/").pop() ?? "";
  const normalized = base.toLowerCase().replace(/\.ya?ml$/iu, "");
  if (normalized === "") return false;
  return (
    !MERGE_QUEUE_NON_GATING_WORKFLOWS.has(normalized) && !isNonGatingMergeQueueWorkflow(normalized)
  );
}

export function isPrimaryMergeQueueFailure(conclusion: unknown): boolean {
  const norm = typeof conclusion === "string" ? conclusion.trim().toLowerCase() : "";
  return PRIMARY_MERGE_QUEUE_FAILURE_CONCLUSIONS.has(norm);
}

export function isMergeQueueEvictionConclusion(conclusion: unknown): boolean {
  const norm = typeof conclusion === "string" ? conclusion.trim().toLowerCase() : "";
  return MERGE_QUEUE_EVICTION_CONCLUSIONS.has(norm);
}

export interface MergeQueueRunEntry {
  readonly runId: number;
  readonly attempt: number;
  readonly workflow: string;
  readonly completed: boolean;
  readonly conclusion: unknown;
  readonly durationMs: number | null;
  readonly recordedAt: string;
}

export function flushMergeQueueGroups(
  groups: ReadonlyMap<string, readonly MergeQueueRunEntry[]>,
  repoKey: string,
  out: Record<string, unknown>[],
): void {
  for (const entries of groups.values()) {
    if (entries.length === 0) continue;
    const allCompleted = entries.every((e) => e.completed);
    const hasPrimaryFailure = entries.some((e) => isPrimaryMergeQueueFailure(e.conclusion));
    if (!allCompleted && !hasPrimaryFailure) continue;
    const cascadeCancelled =
      !hasPrimaryFailure &&
      entries.some(
        (e) =>
          typeof e.conclusion === "string" && e.conclusion.trim().toLowerCase() === "cancelled",
      );
    const evicted =
      hasPrimaryFailure ||
      cascadeCancelled ||
      entries.some((e) => isMergeQueueEvictionConclusion(e.conclusion));
    let maxResidency: number | null = null;
    let latestRecordedAt = entries[0]?.recordedAt ?? "";
    for (const entry of entries) {
      if (entry.durationMs !== null && (maxResidency === null || entry.durationMs > maxResidency)) {
        maxResidency = entry.durationMs;
      }
      if (entry.recordedAt > latestRecordedAt) latestRecordedAt = entry.recordedAt;
    }
    const lead = entries[0] as MergeQueueRunEntry;
    out.push(
      Object.freeze({
        kind: "merge-queue",
        repository: repoKey,
        runId: lead.runId,
        runAttempt: lead.attempt,
        workflow: lead.workflow,
        enqueued: true,
        evicted,
        ...(cascadeCancelled ? { cascadeCancelled: true } : {}),
        ...(maxResidency === null ? {} : { residencyMs: maxResidency }),
        recordedAt: latestRecordedAt,
      }),
    );
  }
}

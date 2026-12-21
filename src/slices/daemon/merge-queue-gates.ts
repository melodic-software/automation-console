/**
 * Merge-queue gate workflow filtering and eviction conclusion classification.
 * Delegates non-gating automerge filtering to `src/shared/taxonomy-resolver.ts`.
 */

import { isNonGatingMergeQueueWorkflow } from "../../shared/taxonomy-resolver.ts";
import type { RepoCapabilities } from "../../shared/types.ts";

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

/**
 * Return authoritative merge-queue presence from probed branch rulesets, or `null`
 * when rulesets were unreadable and callers should rely on workflow-run heuristics.
 */
export function isMergeQueueExpectedFromCapabilities(
  capabilities: RepoCapabilities | undefined,
): boolean | null {
  if (!capabilities?.rulesetProbed) return null;
  return capabilities.hasMergeQueue;
}

function isPrimaryMergeQueueFailure(conclusion: unknown): boolean {
  const norm = typeof conclusion === "string" ? conclusion.trim().toLowerCase() : "";
  return PRIMARY_MERGE_QUEUE_FAILURE_CONCLUSIONS.has(norm);
}

function isMergeQueueEvictionConclusion(conclusion: unknown): boolean {
  const norm = typeof conclusion === "string" ? conclusion.trim().toLowerCase() : "";
  return MERGE_QUEUE_EVICTION_CONCLUSIONS.has(norm);
}

function isCancelledConclusion(conclusion: unknown): boolean {
  return typeof conclusion === "string" && conclusion.trim().toLowerCase() === "cancelled";
}

function summarizeGroupTiming(entries: readonly MergeQueueRunEntry[]): {
  readonly lead: MergeQueueRunEntry;
  readonly maxResidency: number | null;
  readonly latestRecordedAt: string;
} {
  let lead = entries[0] as MergeQueueRunEntry;
  let maxResidency: number | null = null;
  let latestRecordedAt = lead.recordedAt;
  for (const entry of entries) {
    if (entry.runId < lead.runId) lead = entry;
    if (entry.durationMs !== null && (maxResidency === null || entry.durationMs > maxResidency)) {
      maxResidency = entry.durationMs;
    }
    if (entry.recordedAt > latestRecordedAt) latestRecordedAt = entry.recordedAt;
  }
  return { lead, maxResidency, latestRecordedAt };
}

function buildMergeQueueGroupEvent(
  entries: readonly MergeQueueRunEntry[],
  repoKey: string,
): Record<string, unknown> | null {
  if (entries.length === 0) return null;
  const allCompleted = entries.every((e) => e.completed);
  const hasPrimaryFailure = entries.some((e) => isPrimaryMergeQueueFailure(e.conclusion));
  if (!allCompleted && !hasPrimaryFailure) return null;
  const cascadeCancelled =
    !hasPrimaryFailure && entries.some((e) => isCancelledConclusion(e.conclusion));
  const evicted =
    hasPrimaryFailure ||
    cascadeCancelled ||
    entries.some((e) => isMergeQueueEvictionConclusion(e.conclusion));
  const { lead, maxResidency, latestRecordedAt } = summarizeGroupTiming(entries);
  return Object.freeze({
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
  });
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
    const event = buildMergeQueueGroupEvent(entries, repoKey);
    if (event) out.push(event);
  }
}

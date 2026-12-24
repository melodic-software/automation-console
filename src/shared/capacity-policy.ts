import type {
  BatchPlacementItem,
  BatchPlacementPlan,
  CapacityGuardPort,
  LocalCapacitySnapshot,
  PlacementDecision,
  PlacementEvaluation,
  PlacementInput,
  PortResult,
} from "./ports/index.ts";
import { errPortResult, okPortResult } from "./ports/index.ts";

const GIB = 1024 * 1024 * 1024;

/** Threshold configuration controlling local host placement and concurrency limits. */
export interface CapacityPolicyThresholds {
  readonly maxConcurrentLocalAgents: number;
  readonly maxCpuUtilizationRatio: number;
  readonly minMemAvailableBytes: number;
  readonly minMemAvailableRatio: number;
  readonly minWorktreesFreeBytes: number;
  readonly minTmpFreeBytes: number;
  readonly defaultEstimatedAgentRamBytes: number;
  readonly disabled: boolean;
}

/** Default fail-closed host capacity thresholds (max 3 concurrent local agents). */
export const DEFAULT_CAPACITY_POLICY_THRESHOLDS: CapacityPolicyThresholds = Object.freeze({
  maxConcurrentLocalAgents: 3,
  maxCpuUtilizationRatio: 0.85,
  minMemAvailableBytes: 2 * GIB,
  minMemAvailableRatio: 0.15,
  minWorktreesFreeBytes: 5 * GIB,
  minTmpFreeBytes: 1 * GIB,
  defaultEstimatedAgentRamBytes: 1 * GIB,
  disabled: false,
});

function isValidNonNegative(value: number): boolean {
  return Number.isFinite(value) && value >= 0;
}

function validateSnapshot(snapshot: LocalCapacitySnapshot): string | null {
  if (!snapshot.observedAt.trim()) return "Capacity snapshot requires observedAt";
  if (!Number.isFinite(snapshot.cpuCount) || snapshot.cpuCount < 1) {
    return "Capacity snapshot requires cpuCount >= 1";
  }
  if (!isValidNonNegative(snapshot.cpuUtilizationRatio)) {
    return "Capacity snapshot requires finite non-negative cpuUtilizationRatio";
  }
  if (
    !isValidNonNegative(snapshot.memTotalBytes) ||
    !isValidNonNegative(snapshot.memAvailableBytes)
  ) {
    return "Capacity snapshot requires finite non-negative memory metrics";
  }
  if (!isValidNonNegative(snapshot.memAvailableRatio)) {
    return "Capacity snapshot requires finite non-negative memAvailableRatio";
  }
  if (!Number.isInteger(snapshot.activeLocalAgents) || snapshot.activeLocalAgents < 0) {
    return "Capacity snapshot requires non-negative integer activeLocalAgents";
  }
  return null;
}

function formatGiB(bytes: number): string {
  return `${(bytes / GIB).toFixed(1)} GiB`;
}

function diskSpaceReasons(label: string, freeBytes: number | null, minBytes: number): string[] {
  if (!(minBytes > 0)) return [];
  if (freeBytes === null) {
    return [`${label} free disk space unavailable (fail-closed capacity guard)`];
  }
  return freeBytes < minBytes
    ? [`${label} free disk ${formatGiB(freeBytes)} below ${formatGiB(minBytes)} threshold`]
    : [];
}

function collectLocalConstraintReasons(
  snapshot: LocalCapacitySnapshot,
  thresholds: CapacityPolicyThresholds,
  estimatedRamBytes: number,
  sessionCategory?: PlacementInput["sessionCategory"],
): string[] {
  if (thresholds.disabled) return [];
  const reasons: string[] = [];
  if (
    sessionCategory !== "interactive-shell" &&
    snapshot.activeLocalAgents >= thresholds.maxConcurrentLocalAgents
  ) {
    reasons.push(
      `Local agent concurrency limit reached (${snapshot.activeLocalAgents}/${thresholds.maxConcurrentLocalAgents})`,
    );
  }
  if (snapshot.cpuUtilizationRatio >= thresholds.maxCpuUtilizationRatio) {
    const pct = Math.round(snapshot.cpuUtilizationRatio * 100);
    const limitPct = Math.round(thresholds.maxCpuUtilizationRatio * 100);
    reasons.push(`Host CPU utilization ${pct}% exceeds ${limitPct}% threshold`);
  }
  const requiredMem = Math.max(thresholds.minMemAvailableBytes, estimatedRamBytes);
  if (snapshot.memAvailableBytes < requiredMem) {
    reasons.push(
      `Available RAM ${formatGiB(snapshot.memAvailableBytes)} below required ${formatGiB(requiredMem)}`,
    );
  } else if (snapshot.memAvailableRatio < thresholds.minMemAvailableRatio) {
    const pct = (snapshot.memAvailableRatio * 100).toFixed(1);
    const requiredPct = (thresholds.minMemAvailableRatio * 100).toFixed(1);
    reasons.push(`Available RAM ${pct}% of total below required ${requiredPct}%`);
  }
  return [
    ...reasons,
    ...diskSpaceReasons("Worktrees", snapshot.worktreesFreeBytes, thresholds.minWorktreesFreeBytes),
    ...diskSpaceReasons("/tmp", snapshot.tmpFreeBytes, thresholds.minTmpFreeBytes),
  ];
}

const LANE_BY_DECISION: Readonly<Record<PlacementDecision, PlacementEvaluation["lane"]>> = {
  "allow-local": "local",
  "recommend-cloud-actions": "cloud-actions",
  "block-capacity": "none",
  "block-private-billing": "none",
};

function buildPlacement(
  input: PlacementInput,
  decision: PlacementDecision,
  reasons: readonly string[],
  cloudActionsFreeEligible: boolean,
): PlacementEvaluation {
  return Object.freeze({
    itemId: input.itemId,
    repository: input.repository,
    decision,
    lane: LANE_BY_DECISION[decision],
    reasons: Object.freeze(reasons),
    cloudActionsFreeEligible,
  });
}

function evaluateCloudFallback(
  input: PlacementInput,
  localReasons: readonly string[],
  cloudFreeEligible: boolean,
): PlacementEvaluation {
  if (cloudFreeEligible) {
    const reason = "Public repository qualifies for free Cloud Actions minutes";
    return buildPlacement(input, "recommend-cloud-actions", [...localReasons, reason], true);
  }
  if (input.allowMeteredCloudBilling) {
    const reason = "Metered Cloud Actions explicitly permitted by caller";
    return buildPlacement(input, "recommend-cloud-actions", [...localReasons, reason], false);
  }
  const decision =
    input.preferredLane === "cloud-actions" ? "block-private-billing" : "block-capacity";
  const reason = "Cloud Actions blocked by fail-closed $0 private-repo billing guard";
  return buildPlacement(input, decision, [...localReasons, reason], false);
}

function evaluatePlacementAgainstState(
  snapshot: LocalCapacitySnapshot,
  input: PlacementInput,
  thresholds: CapacityPolicyThresholds,
): PlacementEvaluation {
  const cloudFreeEligible = input.repoVisibility === "public";
  if (input.preferredLane === "cloud-actions") {
    return evaluateCloudFallback(input, [], cloudFreeEligible);
  }
  const estimatedRam = input.estimatedRamBytes ?? 0;
  const localReasons = collectLocalConstraintReasons(
    snapshot,
    thresholds,
    estimatedRam,
    input.sessionCategory,
  );
  if (localReasons.length === 0) {
    const reason = thresholds.disabled
      ? "Local placement allowed (capacity guard disabled)"
      : "Local host capacity within thresholds";
    return buildPlacement(input, "allow-local", [reason], cloudFreeEligible);
  }
  if (input.preferredLane === "local") {
    return buildPlacement(input, "block-capacity", localReasons, cloudFreeEligible);
  }
  return evaluateCloudFallback(input, localReasons, cloudFreeEligible);
}

function sortBatchItems(items: readonly BatchPlacementItem[]): readonly BatchPlacementItem[] {
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => (b.item.priority ?? 0) - (a.item.priority ?? 0) || a.index - b.index)
    .map((entry) => entry.item);
}

function consumeLocalReservation(
  snapshot: LocalCapacitySnapshot,
  item: BatchPlacementItem,
  thresholds: CapacityPolicyThresholds,
): LocalCapacitySnapshot {
  const ramUse = item.estimatedRamBytes ?? thresholds.defaultEstimatedAgentRamBytes;
  const nextMemAvail = Math.max(0, snapshot.memAvailableBytes - ramUse);
  const nextMemRatio = snapshot.memTotalBytes > 0 ? nextMemAvail / snapshot.memTotalBytes : 0;
  return {
    ...snapshot,
    activeLocalAgents:
      item.sessionCategory === "interactive-shell"
        ? snapshot.activeLocalAgents
        : snapshot.activeLocalAgents + 1,
    memAvailableBytes: nextMemAvail,
    memAvailableRatio: nextMemRatio,
  };
}

/** Create a pure zero-I/O CapacityGuardPort enforcing local limits and the $0 private billing guard. */
export function createCapacityPolicy(
  overrides: Partial<CapacityPolicyThresholds> = {},
): CapacityGuardPort {
  const thresholds: CapacityPolicyThresholds = Object.freeze({
    ...DEFAULT_CAPACITY_POLICY_THRESHOLDS,
    ...overrides,
  });

  function evaluateSingle(
    snapshot: LocalCapacitySnapshot,
    input: PlacementInput,
  ): PortResult<PlacementEvaluation> {
    const err = validateSnapshot(snapshot);
    if (err) return errPortResult({ code: "INVALID_CAPACITY_SNAPSHOT", message: err });
    return okPortResult(evaluatePlacementAgainstState(snapshot, input, thresholds));
  }

  function evaluateBatch(
    snapshot: LocalCapacitySnapshot,
    items: readonly BatchPlacementItem[],
  ): PortResult<BatchPlacementPlan> {
    const err = validateSnapshot(snapshot);
    if (err) return errPortResult({ code: "INVALID_CAPACITY_SNAPSHOT", message: err });

    const ordered = sortBatchItems(items);
    const evaluations: PlacementEvaluation[] = [];
    let current = snapshot;
    let localAssignedCount = 0;
    let cloudRecommendedCount = 0;
    let blockedCount = 0;

    for (const item of ordered) {
      const result = evaluatePlacementAgainstState(current, item, thresholds);
      evaluations.push(result);
      if (result.decision === "allow-local") {
        localAssignedCount += 1;
        current = consumeLocalReservation(current, item, thresholds);
      } else if (result.decision === "recommend-cloud-actions") {
        cloudRecommendedCount += 1;
      } else {
        blockedCount += 1;
      }
    }

    const localSlotsAvailable = thresholds.disabled
      ? items.length
      : Math.max(0, thresholds.maxConcurrentLocalAgents - snapshot.activeLocalAgents);

    return okPortResult(
      Object.freeze({
        observedAt: snapshot.observedAt,
        localSlotsAvailable,
        localAssignedCount,
        cloudRecommendedCount,
        blockedCount,
        evaluations: Object.freeze(evaluations),
      }),
    );
  }

  return Object.freeze({ evaluateSingle, evaluateBatch });
}

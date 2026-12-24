import type { PortResult } from "./observation-envelope.ts";

/** Point-in-time snapshot of local host compute, memory, disk, and agent concurrency. */
export interface LocalCapacitySnapshot {
  readonly observedAt: string;
  readonly cpuCount: number;
  readonly loadAvg1m: number;
  readonly cpuUtilizationRatio: number;
  readonly memTotalBytes: number;
  readonly memAvailableBytes: number;
  readonly memAvailableRatio: number;
  readonly worktreesPath: string;
  readonly worktreesFreeBytes: number | null;
  readonly tmpFreeBytes: number | null;
  readonly activeLocalAgents: number;
  readonly source: "linux-proc" | "os-fallback" | "injected";
}

/** Decision returned by the capacity guard for a placement request. */
export type PlacementDecision =
  "allow-local" | "recommend-cloud-actions" | "block-capacity" | "block-private-billing";

/** Visibility classification relevant to cloud billing policy. */
export type PlacementRepoVisibility = "public" | "private" | "internal" | "unknown";

/** Input describing a single work item to place on local or cloud execution. */
export interface PlacementInput {
  readonly itemId: string;
  readonly repository: string;
  readonly repoVisibility: PlacementRepoVisibility;
  readonly preferredLane?: "local" | "cloud-actions" | "auto";
  readonly sessionCategory?: "interactive-shell" | "autonomous-agent";
  readonly estimatedRamBytes?: number;
  readonly allowMeteredCloudBilling?: boolean;
}

/** Placement evaluation outcome for a single work item. */
export interface PlacementEvaluation {
  readonly itemId: string;
  readonly repository: string;
  readonly decision: PlacementDecision;
  readonly lane: "local" | "cloud-actions" | "none";
  readonly reasons: readonly string[];
  readonly cloudActionsFreeEligible: boolean;
}

/** Single item within an atomic batch placement request. */
export interface BatchPlacementItem extends PlacementInput {
  readonly priority?: number;
}

/** Atomic placement plan computed across a batch of work items. */
export interface BatchPlacementPlan {
  readonly observedAt: string;
  readonly localSlotsAvailable: number;
  readonly localAssignedCount: number;
  readonly cloudRecommendedCount: number;
  readonly blockedCount: number;
  readonly evaluations: readonly PlacementEvaluation[];
}

/** Pure zero-I/O port governing local capacity checks and cloud placement decisions. */
export interface CapacityGuardPort {
  readonly evaluateSingle: (
    snapshot: LocalCapacitySnapshot,
    input: PlacementInput,
  ) => PortResult<PlacementEvaluation>;
  readonly evaluateBatch: (
    snapshot: LocalCapacitySnapshot,
    items: readonly BatchPlacementItem[],
  ) => PortResult<BatchPlacementPlan>;
}

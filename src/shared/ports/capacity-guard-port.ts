import type { PortResult } from "./observation-envelope.ts";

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

export type PlacementDecision =
  "allow-local" | "recommend-cloud-actions" | "block-capacity" | "block-private-billing";

export type PlacementRepoVisibility = "public" | "private" | "internal" | "unknown";

export interface PlacementInput {
  readonly itemId: string;
  readonly repository: string;
  readonly repoVisibility: PlacementRepoVisibility;
  readonly preferredLane?: "local" | "cloud-actions" | "auto";
  readonly sessionCategory?: "interactive-shell" | "autonomous-agent";
  readonly estimatedRamBytes?: number;
  readonly allowMeteredCloudBilling?: boolean;
}

export interface PlacementEvaluation {
  readonly itemId: string;
  readonly repository: string;
  readonly decision: PlacementDecision;
  readonly lane: "local" | "cloud-actions" | "none";
  readonly reasons: readonly string[];
  readonly cloudActionsFreeEligible: boolean;
}

export interface BatchPlacementItem extends PlacementInput {
  readonly priority?: number;
}

export interface BatchPlacementPlan {
  readonly observedAt: string;
  readonly localSlotsAvailable: number;
  readonly localAssignedCount: number;
  readonly cloudRecommendedCount: number;
  readonly blockedCount: number;
  readonly evaluations: readonly PlacementEvaluation[];
}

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

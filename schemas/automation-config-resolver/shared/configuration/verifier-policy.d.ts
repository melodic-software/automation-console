import type { CapabilityTier, StageExecutionConfig } from "./types.ts";
export interface VerifierPromotion {
    readonly stageId: string;
    readonly previousTier: CapabilityTier;
    readonly promotedTier: CapabilityTier;
    readonly reason: string;
}
export interface VerifierPolicyViolation {
    readonly stageId: string;
    readonly code: string;
    readonly message: string;
}
export interface VerifierPolicyOptions {
    readonly minimumTier?: CapabilityTier;
    readonly requireDistinctVerifierProvider?: boolean;
    readonly implementerModelId?: string;
}
export interface VerifierRoutingResult {
    readonly stages: Readonly<Record<string, StageExecutionConfig>>;
    readonly promotions: readonly VerifierPromotion[];
    readonly violations: readonly VerifierPolicyViolation[];
}
export declare function applyVerifierRoutingPolicy(stages: Readonly<Record<string, StageExecutionConfig>>, options?: VerifierPolicyOptions): VerifierRoutingResult;

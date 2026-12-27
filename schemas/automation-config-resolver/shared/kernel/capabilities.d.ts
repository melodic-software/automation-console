import { type AllowedEffect, type AutonomyTier, type CapabilityTier, type WorkType } from "./domain-values.ts";
export declare const CAPABILITY_IDS: readonly ["repository-checks", "work-triage", "exploration", "research", "work-implementation", "pull-request-review", "merge-risk-classifier", "diff-partitioning", "pull-request-unblocking", "pull-request-merging", "work-admission", "code-simplification", "code-tidying", "architecture-scanning", "mutation-testing", "telemetry-analysis", "ad-hoc"];
export type CapabilityId = (typeof CAPABILITY_IDS)[number];
export declare const STAGE_IDS: readonly ["repository-checks", "work-triage", "exploration", "research", "work-implementation", "pull-request-review", "merge-risk-classifier", "diff-partitioning", "pull-request-unblocking", "pull-request-merging", "work-admission", "code-simplification", "code-tidying", "architecture-scanning", "mutation-testing", "telemetry-analysis", "ad-hoc", "code-review", "security-review", "spec-verify", "checks", "merge", "merge-risk"];
export type StageId = (typeof STAGE_IDS)[number];
export declare const JUDGED_STAGE_IDS: readonly ["code-review", "security-review", "spec-verify", "work-triage", "triage-work-item"];
export type JudgedStageId = (typeof JUDGED_STAGE_IDS)[number];
export interface CapabilityMetadata {
    readonly id: CapabilityId;
    readonly workflowFile: string | null;
    readonly workType: WorkType | null;
    readonly defaultCapabilityTier: Exclude<CapabilityTier, "fast"> | null;
    readonly defaultAutonomyTier: AutonomyTier;
    readonly allowedEffects: readonly AllowedEffect[];
    readonly usesAgentInference: boolean;
    readonly requiresSplitRunners: boolean;
}
export declare const CAPABILITY_METADATA: Readonly<Record<CapabilityId, CapabilityMetadata>>;
export declare function isCapabilityId(value: string): value is CapabilityId;
export declare function isStageId(value: string): value is StageId;
export declare function isJudgedStageId(value: string): value is JudgedStageId;
export declare function inferWorkTypeForStage(stageOrCapability: string, explicitWorkType?: string, fallback?: WorkType): WorkType;
export declare function getCapabilityMetadata(id: CapabilityId): CapabilityMetadata;
export declare function inferAgentEffectsForStage(stageOrCapability: string): readonly AllowedEffect[];

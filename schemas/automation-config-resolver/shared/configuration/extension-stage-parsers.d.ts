import type { ArchitectureScanningConfig, MutationTestingConfig, Rejection, StageExecutionConfig, StageIncrementalConfig, StagePolicyEntry } from "./types.ts";
export declare const MUTATION_KEYS: readonly ["setupCommand", "coveringTestCommand", "mutateGlobs", "excludePaths", "partitionRules", "maxMutants", "maxMutantsPerPartition", "timeoutMs"];
export declare const ARCHITECTURE_KEYS: readonly ["maxOpenIssues", "maxProposalsPerRun", "cadenceDays", "labels", "telemetrySummaryEnabled", "telemetrySummaryPath", "sealPublicKey"];
export declare function parseMutationTestingConfig(raw: unknown, pathPrefix: string, rejections: Rejection[], base?: MutationTestingConfig): MutationTestingConfig | undefined;
export declare function parseArchitectureStageConfig(raw: Readonly<Record<string, unknown>>, pathPrefix: string, rejections: Rejection[], base?: ArchitectureScanningConfig): ArchitectureScanningConfig;
export declare const DEFAULT_STAGE_INCREMENTAL_CONFIG: StageIncrementalConfig;
export declare function parseStageIncrementalConfig(raw: unknown, pathPrefix: string, rejections: Rejection[], base?: StageIncrementalConfig): StageIncrementalConfig | undefined;
export declare function pickStageExtensionPolicyFields(execConfig: StageExecutionConfig, prevPolicy: StagePolicyEntry): Partial<StagePolicyEntry>;

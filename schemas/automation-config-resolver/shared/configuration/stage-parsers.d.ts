import type { Rejection, StageExecutionConfig, StagePolicyEntry } from "./types.ts";
export declare function parseSingleExecutionStage(mapPath: string, stageId: string, rawStage: unknown, base: StageExecutionConfig, rejections: Rejection[]): StageExecutionConfig;
export declare function parseStageConfigurations(rawStages: unknown, rejections: Rejection[], baseExecutionStages?: Readonly<Record<string, StageExecutionConfig>>): {
    readonly policyStages: Readonly<Record<string, StagePolicyEntry>>;
    readonly executionStages: Readonly<Record<string, StageExecutionConfig>>;
};

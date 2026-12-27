import type { Rejection, StageExecutionConfig, StagePolicyEntry } from "./types.ts";
export type StageMode = NonNullable<StagePolicyEntry["mode"]>;
export declare const HARNESS_SPEC: {
    allowed: ("claude-code" | "codex" | "gemini")[];
    label: string;
    notAFix: string;
};
export declare function parseSingleExecutionStage(mapPath: string, stageId: string, rawStage: unknown, base: StageExecutionConfig, rejections: Rejection[]): StageExecutionConfig;
export declare function parseStageConfigurations(rawStages: unknown, rejections: Rejection[], baseExecutionStages?: Readonly<Record<string, StageExecutionConfig>>): {
    readonly policyStages: Readonly<Record<string, StagePolicyEntry>>;
    readonly executionStages: Readonly<Record<string, StageExecutionConfig>>;
};

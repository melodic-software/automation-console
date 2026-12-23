import type { Rejection, StageExecutionConfig, StagePolicyEntry } from "./types.ts";
export declare const ACCEPTED_STAGE_NAMES: ReadonlySet<string>;
export declare function acceptedStageEntries(stageMap: Readonly<Record<string, unknown>>, path: string, rejections: Rejection[]): readonly (readonly [string, unknown])[];
export declare function normalizeStageKey(stageId: string): string;
export declare function buildCanonicalExecutionStages(baseExecutionStages: Readonly<Record<string, StageExecutionConfig>>): Record<string, StageExecutionConfig>;
export declare function mergeStageMode(enabled: boolean | undefined, mode: StagePolicyEntry["mode"], inherited: StagePolicyEntry["mode"]): StagePolicyEntry["mode"];
export declare function resolveStageEnabledAndMode(params: {
    readonly rawStage: Readonly<Record<string, unknown>>;
    readonly base: StageExecutionConfig;
    readonly path: string;
    readonly parseMode: (raw: unknown, path: string, rejections: Rejection[]) => StagePolicyEntry["mode"];
    readonly rejections: Rejection[];
}): {
    readonly enabled: boolean | undefined;
    readonly mode: StageExecutionConfig["mode"];
};

import type { EffectiveSwitches } from "./switches.ts";
import type { Rejection, StageExecutionConfig } from "./types.ts";
export declare function activeBreaker(provider: string, switches: EffectiveSwitches): string | undefined;
export declare function validateStageModel(stageId: string, stageConfig: StageExecutionConfig, switches: EffectiveSwitches, rejections: Rejection[]): void;
export declare function validateStageEscalation(stageId: string, stageConfig: StageExecutionConfig, rejections: Rejection[]): void;

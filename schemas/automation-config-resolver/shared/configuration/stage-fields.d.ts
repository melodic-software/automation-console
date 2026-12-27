import type { Rejection, StageExecutionConfig } from "./types.ts";
export type StageKey = keyof StageExecutionConfig;
export declare function rejectUnknownStageKeys(stage: Readonly<Record<string, unknown>>, mapPath: string, stageId: string, rejections: Rejection[]): void;

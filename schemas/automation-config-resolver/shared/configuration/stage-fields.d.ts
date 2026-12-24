import type { Rejection } from "./types.ts";
export declare function rejectUnknownStageKeys(stage: Readonly<Record<string, unknown>>, mapPath: string, stageId: string, rejections: Rejection[]): void;

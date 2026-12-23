import type { Rejection, ResolvedAutomationConfig } from "./types.ts";
export declare function parseConwipWatermarks(raw: unknown, base: ResolvedAutomationConfig["workAdmission"], rejections: Rejection[]): ResolvedAutomationConfig["workAdmission"];
export declare function parseInvestigationConfig(raw: unknown, rejections: Rejection[]): ResolvedAutomationConfig["investigation"];

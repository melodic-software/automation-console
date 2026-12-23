import type { Rejection, ResolvedAutomationConfig } from "./types.ts";
export declare function parseInvestigationConfig(raw: unknown, rejections: Rejection[]): ResolvedAutomationConfig["investigation"];
export declare function parseImplementationConfig(raw: unknown, rejections: Rejection[]): ResolvedAutomationConfig["implementation"];

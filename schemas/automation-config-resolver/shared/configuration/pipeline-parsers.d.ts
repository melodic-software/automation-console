import type { Rejection, ResolvedAutomationConfig } from "./types.ts";
export declare function parseChecksConfig(raw: unknown, rejections: Rejection[]): ResolvedAutomationConfig["checks"];
export declare function parseReviewersConfig(raw: unknown, rejections: Rejection[]): ResolvedAutomationConfig["reviewers"];
export declare function parseTelemetryConfig(raw: unknown, rejections: Rejection[]): ResolvedAutomationConfig["telemetry"];
export declare function parsePipelineConfig(raw: unknown, rejections: Rejection[]): ResolvedAutomationConfig["pipeline"];

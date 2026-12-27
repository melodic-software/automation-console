import type { GardeningConfig, Rejection, ResolvedAutomationConfig } from "./types.ts";
export declare function parseInvestigationConfig(raw: unknown, rejections: Rejection[]): ResolvedAutomationConfig["investigation"];
export declare function parseDiscoveryConfig(raw: unknown, rejections: Rejection[]): ResolvedAutomationConfig["discovery"];
export declare function parseGardeningConfig(raw: unknown, rejections: Rejection[]): GardeningConfig | undefined;
export declare function parseImplementationConfig(raw: unknown, rejections: Rejection[]): ResolvedAutomationConfig["implementation"];

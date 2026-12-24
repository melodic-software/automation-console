import type { Rejection, ResolvedAutomationConfig } from "./types.ts";
import { type TextShape } from "./validators.ts";
export declare function readStringMap(raw: unknown, fallback: Readonly<Record<string, string>>, path: string, rejections: Rejection[], shape?: TextShape): Readonly<Record<string, string>>;
export declare function parseSecretsSeam(raw: unknown, rejections: Rejection[]): ResolvedAutomationConfig["secrets"];
export declare function parseWorkTrackingSeam(raw: unknown, rejections: Rejection[]): ResolvedAutomationConfig["workTracking"];
export declare function parseComputeSeam(raw: unknown, rejections: Rejection[]): ResolvedAutomationConfig["compute"];
export declare function parseDependabotSection(raw: unknown, rejections: Rejection[]): ResolvedAutomationConfig["dependabot"];

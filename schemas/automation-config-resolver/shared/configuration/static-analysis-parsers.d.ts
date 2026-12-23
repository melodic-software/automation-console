import type { StaticAnalysisExclusion } from "../kernel/index.ts";
import type { Rejection, ResolvedAutomationConfig } from "./types.ts";
export declare const FILE_SCOPED_STATIC_ANALYSIS_TOOLS: readonly ["biome", "ruff", "vulture", "ast-grep", "ty", "hadolint", "yamllint", "tombi"];
export declare function requireStaticAnalysisExclusions(raw: unknown, path: string): readonly StaticAnalysisExclusion[];
export declare function parseStaticAnalysisChecksConfig(raw: unknown, rejections: Rejection[]): ResolvedAutomationConfig["checks"]["staticAnalysis"];

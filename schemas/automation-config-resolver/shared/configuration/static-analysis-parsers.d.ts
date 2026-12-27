import type { StaticAnalysisExclusion } from "../kernel/index.ts";
import type { Rejection, ResolvedAutomationConfig } from "./types.ts";
export declare const FILE_SCOPED_STATIC_ANALYSIS_TOOLS: readonly ["biome", "ruff", "ast-grep", "ty", "hadolint", "yamllint", "tombi"];
export declare const CHECKS_WITH_EXCLUSIONS: readonly ["biome", "ruff", "ast-grep", "ty", "hadolint", "yamllint", "tombi", "psscriptanalyzer"];
export declare function requireStaticAnalysisExclusions(raw: unknown, path: string): readonly StaticAnalysisExclusion[];
/** Parse `checks.staticAnalysis` configuration from `automation.json`. */
export declare function parseStaticAnalysisChecksConfig(raw: unknown, rejections: Rejection[]): ResolvedAutomationConfig["checks"]["staticAnalysis"];

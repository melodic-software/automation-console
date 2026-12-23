import type { PolicyCascadeConfig, Rejection, SemanticClassifierConfig } from "./types.ts";
export declare const DEFAULT_POLICY_CASCADE_CONFIG: PolicyCascadeConfig;
export declare const DEFAULT_SEMANTIC_CLASSIFIER_CONFIG: SemanticClassifierConfig;
export declare function parsePolicyCascadeConfig(raw: unknown, rejections: Rejection[]): PolicyCascadeConfig;
export declare function parseSemanticClassifierConfig(raw: unknown, pathPrefix: string, rejections: Rejection[], base?: SemanticClassifierConfig): SemanticClassifierConfig | undefined;

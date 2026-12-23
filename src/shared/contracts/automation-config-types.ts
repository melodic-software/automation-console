/**
 * Pure `automation.json` configuration types, validation error, and
 * primitive field validators. Zero Node builtins, zero I/O.
 */

import { isPlainObject } from "../guards.ts";
import type {
  AllowedEffect,
  AuthMode,
  EffortLevel,
  HarnessId,
  ProviderId,
  SecretProvider,
  WorkType,
} from "./domain-values.ts";

export const DEFAULT_CONFIG_PATH = "automation.json";
export type PipelineExecutionMode = "parallel" | "sync";
export type RatchetEnforcementMode = "auto" | "enforcing" | "advisory";
export type RatchetMode = "off" | "warn" | "error";
export type StageMode = "off" | "advisory" | "enforcing" | "deterministic" | "tiered" | "llm";

export interface Rejection {
  readonly path: string;
  readonly message: string;
  readonly code: string;
}

export class ConfigValidationError extends Error {
  readonly rejections: readonly Rejection[];

  constructor(rejections: readonly Rejection[], message?: string) {
    const summary =
      message ??
      `Automation configuration invalid (${rejections.length} rejection(s)): ${rejections.map((r) => `${r.path}: ${r.message}`).join("; ")}`;
    super(summary);
    this.name = "ConfigValidationError";
    this.rejections = rejections;
  }
}

export interface StageProfileConfig {
  readonly workType?: WorkType | undefined;
  readonly workload?: string | undefined;
}

export interface MutationPartitionRule {
  readonly name?: string | undefined;
  readonly paths: readonly string[];
  readonly excludePaths?: readonly string[] | undefined;
  readonly setupCommand?: string | undefined;
  readonly coveringTestCommand?: string | undefined;
  readonly maxMutants?: number | undefined;
}

export interface MutationCheckConfig {
  readonly setupCommand?: string | undefined;
  readonly coveringTestCommand?: string | undefined;
  readonly mutateGlobs?: readonly string[] | undefined;
  readonly excludePaths?: readonly string[] | undefined;
  readonly partitionRules?: readonly MutationPartitionRule[] | undefined;
  readonly maxMutants?: number | undefined;
  readonly maxMutantsPerPartition?: number | undefined;
  readonly timeoutMs?: number | undefined;
}

export interface CustomCheckConfig {
  readonly id: string;
  readonly command: string;
  readonly mode?: "advisory" | "enforcing" | undefined;
  readonly paths?: readonly string[] | undefined;
}

export interface StatefulVerificationConfig {
  readonly command: string;
  readonly mode: "tui" | "web" | "api";
  readonly seedFlag?: string | undefined;
}

export interface McpServerConfig {
  readonly name: string;
  readonly transport: "stdio" | "http" | "sse";
  readonly command?: string | undefined;
  readonly args?: readonly string[] | undefined;
  readonly url?: string | undefined;
  readonly envSecretRefs?: readonly string[] | undefined;
  readonly allowedStages?: readonly string[] | undefined;
}

export interface StageExecutionConfig {
  readonly enabled?: boolean | undefined;
  readonly harness?: HarnessId | undefined;
  readonly provider?: ProviderId | string | undefined;
  readonly profile?: StageProfileConfig | undefined;
  readonly command?: readonly string[] | undefined;
  readonly model?: string | undefined;
  readonly effort?: EffortLevel | undefined;
  readonly maxTurns?: number | undefined;
  readonly prompt?: string | undefined;
  readonly mode?: StageMode | undefined;
  readonly escalateOn?: readonly string[] | undefined;
  readonly skipPaths?: readonly string[] | undefined;
  readonly prePushSimplify?: boolean | undefined;
  readonly setupCommand?: string | undefined;
  readonly coveringTestCommand?: string | undefined;
  readonly mutateGlobs?: readonly string[] | undefined;
  readonly excludePaths?: readonly string[] | undefined;
  readonly partitionRules?: readonly MutationPartitionRule[] | undefined;
  readonly maxMutants?: number | undefined;
  readonly maxMutantsPerPartition?: number | undefined;
  readonly timeoutMs?: number | undefined;
  readonly maxOpenIssues?: number | undefined;
  readonly maxProposalsPerRun?: number | undefined;
  readonly cadenceDays?: number | undefined;
  readonly labels?: readonly string[] | undefined;
  readonly telemetrySummaryEnabled?: boolean | undefined;
  readonly telemetrySummaryPath?: string | undefined;
  readonly sealPublicKey?: string | undefined;
}

export interface StagePolicyEntry {
  readonly enabled: boolean;
  readonly mode?: StageMode | undefined;
  readonly escalateOn?: readonly string[] | undefined;
  readonly skipPaths?: readonly string[] | undefined;
}

export interface CapabilityGrantPolicy {
  readonly enabled?: boolean | undefined;
  readonly allowedEffects?: readonly AllowedEffect[] | undefined;
  readonly activities?:
    | Readonly<
        Record<
          string,
          {
            readonly enabled?: boolean | undefined;
            readonly effect: AllowedEffect;
          }
        >
      >
    | undefined;
}

export interface ResolvedAutomationConfig {
  readonly schemaVersion: 1;
  readonly policy: { readonly path: string };
  readonly secrets: {
    readonly provider: SecretProvider;
    readonly credentialModes: Readonly<Record<string, AuthMode>>;
    readonly command?: readonly string[] | undefined;
    readonly envMapping: Readonly<Record<string, string>>;
  };
  readonly workTracking: {
    readonly provider: "github-issues" | "linear" | "jira" | "azure-devops" | "custom";
    readonly statusField: string;
    readonly project?: string | undefined;
  };
  readonly compute: {
    readonly agentRunner: string;
    readonly controlRunner: string;
    readonly tokenBrokerRunner: string;
    readonly harnessRunners: Readonly<Record<string, string>>;
  };
  readonly checks: {
    readonly languages: readonly string[];
    readonly tools: readonly string[] | Readonly<Record<string, boolean>>;
    readonly affectedTestCommand?: string | undefined;
    readonly ratchets: {
      readonly mode?: RatchetEnforcementMode | undefined;
      readonly maxInlineRunLines: number;
      readonly maxInlineScriptLines: number;
      readonly maxParams: number;
      readonly bidiUnicode: RatchetMode;
      readonly bidiUnicodeExclude: readonly string[];
      readonly noDeepParentTraversal: RatchetMode;
      readonly cantFailTests: RatchetMode;
      readonly banEnvScripts?: RatchetMode | undefined;
      readonly maxIfOperators?: number | undefined;
      readonly maxWorkflowInputs?: number | undefined;
      readonly maxWorkflowInputsByFile?: Readonly<Record<string, number>> | undefined;
      readonly maxActionInputs?: number | undefined;
      readonly zeroWorkflowComments?: RatchetMode | undefined;
      readonly maxWorkflowLines?: number | undefined;
      readonly requireJobTimeout?: RatchetMode | undefined;
      readonly requireShaPins?: RatchetMode | undefined;
      readonly requireShaPinsStrict?: boolean | undefined;
      readonly banLegacyGithubJs?: RatchetMode | undefined;
      readonly contextBudgetsKb: Readonly<Record<string, number>>;
    };
    readonly runChecks?:
      | Readonly<Record<string, string | number | boolean | readonly string[]>>
      | undefined;
    readonly staticAnalysis?: Readonly<Record<string, unknown>> | undefined;
    readonly mutation?: MutationCheckConfig | undefined;
    readonly customChecks?: readonly CustomCheckConfig[] | undefined;
    readonly statefulVerification?: StatefulVerificationConfig | undefined;
  };
  readonly execution: {
    readonly defaultHarness: HarnessId;
    readonly harnesses: readonly HarnessId[];
    readonly mcpServers?: readonly McpServerConfig[] | undefined;
    readonly stages: Readonly<Record<string, StageExecutionConfig>>;
    readonly promptOverrides: Readonly<Record<string, string>>;
  };
  readonly stages: Readonly<Record<string, StagePolicyEntry>>;
  readonly explicitStages: Readonly<Record<string, StagePolicyEntry>>;
  readonly pipeline: {
    readonly executionMode: PipelineExecutionMode;
    readonly stageOrder: readonly string[];
  };
  readonly capabilities: Readonly<Record<string, CapabilityGrantPolicy>>;
  readonly workAdmission: {
    readonly enabled: boolean;
    readonly lowWater: number;
    readonly highWater: number;
    readonly bypassTags: readonly string[];
    readonly scopeMemoryPaths: readonly string[];
  };
  readonly investigation: {
    readonly enabled: boolean;
    readonly branchPrefix: string;
  };
  readonly implementation: {
    readonly inlineRefine: { readonly enabled: boolean };
  };
  readonly simplification: {
    readonly cadence: {
      readonly kind: "commit-count" | "merge-count" | "interval-hours";
      readonly threshold: number;
    };
    readonly trigger: "pre-review" | "post-merge-count" | "post-merge-interval";
    readonly everyMerges: number;
    readonly intervalHours: number;
  };
  readonly telemetry: {
    readonly otel: boolean;
    readonly stepSummary: boolean;
    readonly sink: "step-summary" | "jsonl-artifact" | "otlp-http";
  };
  readonly dependabot: {
    readonly autoTierEnabled: boolean;
    readonly reviewOnlyDependencies: readonly string[];
    readonly protectedPathPrefixes: readonly string[];
  };
  readonly reviewers: {
    readonly trustedBots: readonly string[];
  };
  readonly extensions: Readonly<Record<string, unknown>>;
}

export { isPlainObject };

export function expectObject(
  raw: unknown,
  path: string,
  rejections: Rejection[],
): raw is Record<string, unknown> {
  if (isPlainObject(raw)) return true;
  rejections.push({ path, message: "Expected object", code: "invalid-object" });
  return false;
}

export function readOptBool(
  obj: Readonly<Record<string, unknown>>,
  key: string,
  pathPrefix: string,
  rejections: Rejection[],
): boolean | undefined {
  const val = obj[key];
  if (val === undefined) return undefined;
  if (typeof val !== "boolean") {
    rejections.push({
      path: `${pathPrefix}.${key}`,
      message: "Expected boolean",
      code: "invalid-boolean",
    });
    return undefined;
  }
  return val;
}

export function readOptStr(
  obj: Readonly<Record<string, unknown>>,
  key: string,
  pathPrefix: string,
  rejections: Rejection[],
): string | undefined {
  const val = obj[key];
  if (val === undefined) return undefined;
  if (typeof val !== "string" || val.trim().length === 0) {
    rejections.push({
      path: `${pathPrefix}.${key}`,
      message: "Expected non-empty string",
      code: "invalid-string",
    });
    return undefined;
  }
  return val.trim();
}

export function readOptInt(
  obj: Readonly<Record<string, unknown>>,
  key: string,
  pathPrefix: string,
  rejections: Rejection[],
  min = 0,
): number | undefined {
  const val = obj[key];
  if (val === undefined) return undefined;
  if (typeof val !== "number" || !Number.isInteger(val) || val < min) {
    rejections.push({
      path: `${pathPrefix}.${key}`,
      message: `Expected integer >= ${min}`,
      code: "invalid-integer",
    });
    return undefined;
  }
  return val;
}

export function readBoundedInt(
  obj: Readonly<Record<string, unknown>>,
  key: string,
  pathPrefix: string,
  rejections: Rejection[],
  bounds: { readonly min: number; readonly max: number },
): number | undefined {
  const val = readOptInt(obj, key, pathPrefix, rejections, bounds.min);
  if (val !== undefined && val > bounds.max) {
    rejections.push({
      path: `${pathPrefix}.${key}`,
      message: `Expected integer <= ${bounds.max}`,
      code: "invalid-integer",
    });
    return undefined;
  }
  return val;
}

export function readOptStrArr(
  obj: Readonly<Record<string, unknown>>,
  key: string,
  pathPrefix: string,
  rejections: Rejection[],
): readonly string[] | undefined {
  const val = obj[key];
  if (val === undefined) return undefined;
  if (!Array.isArray(val) || val.some((item) => typeof item !== "string")) {
    rejections.push({
      path: `${pathPrefix}.${key}`,
      message: "Expected array of strings",
      code: "invalid-string-array",
    });
    return undefined;
  }
  return val.map((s) => s.trim()).filter((s) => s.length > 0);
}

export function readOptEnum<T extends string>(
  raw: string | undefined,
  allowed: readonly T[],
  path: string,
  rejections: Rejection[],
): T | undefined {
  if (raw === undefined) return undefined;
  if ((allowed as readonly string[]).includes(raw)) return raw as T;
  rejections.push({
    path,
    message: `Invalid enum value "${raw}"`,
    code: "invalid-enum",
  });
  return undefined;
}

export function readOptEnumField<T extends string>(
  obj: Readonly<Record<string, unknown>>,
  key: string,
  allowed: readonly T[],
  pathPrefix: string,
  rejections: Rejection[],
): T | undefined {
  return readOptEnum(
    readOptStr(obj, key, pathPrefix, rejections),
    allowed,
    `${pathPrefix}.${key}`,
    rejections,
  );
}

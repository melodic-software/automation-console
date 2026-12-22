/**
 * Pure immutable registry and live repository metadata types shared across
 * discovery, classification, and dashboard conventions. Zero Node builtins, zero I/O.
 */

import type { RepoOuterLoopAdoption } from "./kpi-devex-types.ts";

export type KpiSpendCategory = "automation" | "evals" | "maintenance";

export interface CollectorErrorEntry {
  readonly repository: string;
  readonly message: string;
}

export interface CoverageGap {
  readonly source: string;
  readonly reason: string;
  readonly pr?: number;
}

export interface RepositoryEvidence {
  readonly gaps?: readonly CoverageGap[];
  readonly stale?: boolean;
  readonly lastSuccessAt?: string;
  readonly defaultLimit?: boolean;
}

export interface VocabularyStageEntry {
  readonly name: string;
  readonly purpose?: string;
}

export interface VocabularyFunctionEntry {
  readonly name: string;
  readonly status?: string;
}

export interface WorkflowVocabulary {
  readonly stages: readonly VocabularyStageEntry[];
  readonly functions: Readonly<Record<string, readonly VocabularyFunctionEntry[]>>;
  readonly capabilities: readonly VocabularyFunctionEntry[];
  readonly engines: readonly string[];
}

export interface TrustedActorEntry {
  readonly login: string;
  readonly kind: "human" | "bot";
}

export interface ModelProviderTransport {
  readonly transport: string;
  readonly localRunnerLabel?: string;
}

export interface ModelCatalogEntry {
  readonly id: string;
  readonly provider: string;
  readonly capabilityTier: string;
  readonly status: string;
  readonly contextWindowTokens?: number;
}

export interface OrgRegistrySnapshot {
  readonly source: "remote" | "default";
  readonly loadedAt: string | null;
  readonly vocabulary: WorkflowVocabulary;
  readonly trustedActors: readonly TrustedActorEntry[];
  readonly trustedBotLogins: ReadonlySet<string>;
  readonly trustedHumanLogins: ReadonlySet<string>;
  readonly providerTransports: Readonly<Record<string, ModelProviderTransport>>;
  readonly modelsById: Readonly<Record<string, ModelCatalogEntry>>;
}

export interface DiscoveredWorkflow {
  readonly path: string;
  readonly fileName: string;
  readonly stem: string;
  readonly name: string;
  readonly state: string;
}

export interface DiscoveredLabel {
  readonly name: string;
  readonly description?: string;
}

export interface RepoLiveMetadata {
  readonly repository: string;
  readonly workflows: readonly DiscoveredWorkflow[];
  readonly labels: readonly DiscoveredLabel[];
  readonly hasPolicyFile?: boolean;
}

export type RepoVisibility = "public" | "private" | "internal";

export type RepoOwnerType = "Organization" | "User";

export interface RepoCapabilities {
  readonly repository: string;
  readonly visibility: RepoVisibility | "unknown";
  readonly ownerType: RepoOwnerType | "unknown";
  readonly hasMergeQueue: boolean;
  readonly requiredStatusChecks: readonly string[];
  readonly supportsIssueFields: boolean;
  readonly rulesetProbed: boolean;
}

export interface MonitoredRepoConfig {
  readonly owner: string;
  readonly repo: string;
  readonly configPath?: string;
  readonly defaultBranch?: string;
  readonly maxConcurrent?: number;
  readonly visibility?: RepoVisibility;
  readonly ownerType?: RepoOwnerType;
  readonly host?: string;
}

export interface RepoConventionSummary {
  readonly repository: string;
  readonly hasAutomationConfig: boolean;
  readonly configValid: boolean;
  readonly configError: string | null;
  readonly enabledStages: readonly string[];
  readonly disabledStages: readonly string[];
  readonly explicitEnabledStages?: readonly string[];
  readonly explicitDisabledStages?: readonly string[];
  readonly declaredCapabilities?: readonly string[];
  readonly workStatusField?: string;
  readonly investigationBranchPrefix?: string;
  readonly discoveredWorkflows?: readonly DiscoveredWorkflow[];
  readonly discoveredLabels?: readonly DiscoveredLabel[];
  readonly hasPolicyFile?: boolean;
  readonly outerLoop?: RepoOuterLoopAdoption;
  readonly conwipEnabled: boolean;
  readonly conwipLowWater: number | null;
  readonly conwipHighWater: number | null;
  readonly defaultAdapter: string;
  readonly configuredReviewers: readonly string[];
  readonly executionMode: string;
  readonly runnerDefault: string;
}

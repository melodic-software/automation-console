/**
 * Pure immutable empirical DevEx & outer-loop KPI types, title classifiers,
 * and outer-loop adoption derivation helpers. Zero Node builtins, zero I/O.
 */

export interface KpiLatencyPhaseStats {
  readonly count: number;
  readonly p50Ms: number | null;
  readonly p90Ms: number | null;
}

export interface KpiDevExLatency {
  readonly pushToApprovalMs: KpiLatencyPhaseStats;
  readonly approvalToMergeMs: KpiLatencyPhaseStats;
  readonly mergeToReleaseMs: KpiLatencyPhaseStats;
  readonly pendingReleaseCount: number;
}

export interface KpiRepoReviewRounds {
  readonly repository: string;
  readonly prCount: number;
  readonly reviewRoundsP50: number | null;
  readonly reviewRoundsP95: number | null;
  readonly maxReviewRounds: number | null;
}

export interface KpiReviewRounds {
  readonly prCount: number;
  readonly reviewRoundsP50: number | null;
  readonly reviewRoundsP95: number | null;
  readonly maxReviewRounds: number | null;
  readonly byRepo: readonly KpiRepoReviewRounds[];
}

export interface KpiRepoRevertRework {
  readonly repository: string;
  readonly totalMerges: number;
  readonly explicitReverts: number;
  readonly labeledReverts: number;
  readonly silentReverts: number;
  readonly totalReverts: number;
  readonly revertRate: number;
  readonly revertRatePer1k: number;
  readonly fixForwardMerges: number;
  readonly fixForwardRate: number;
}

export interface KpiRevertTrendBucket {
  readonly window: string;
  readonly totalMerges: number;
  readonly totalReverts: number;
  readonly explicitReverts: number;
  readonly labeledReverts: number;
  readonly silentReverts: number;
  readonly revertRatePer1k: number;
  readonly fixForwardMerges: number;
  readonly fixForwardRate: number;
}

export interface KpiPostMergeRevert {
  readonly totalMerges: number;
  readonly revertedMerges: number;
  readonly revertRate: number;
  readonly explicitReverts?: number | undefined;
  readonly labeledReverts?: number | undefined;
  readonly silentReverts?: number | undefined;
  readonly revertRatePer1k?: number | undefined;
  readonly fixForwardMerges?: number | undefined;
  readonly fixForwardRate?: number | undefined;
  readonly byRepo?: readonly KpiRepoRevertRework[] | undefined;
  readonly byWindow?: readonly KpiRevertTrendBucket[] | undefined;
}

export interface ComputedKpiPostMergeRevert extends KpiPostMergeRevert {
  readonly explicitReverts: number;
  readonly labeledReverts: number;
  readonly silentReverts: number;
  readonly revertRatePer1k: number;
  readonly fixForwardMerges: number;
  readonly fixForwardRate: number;
  readonly byRepo: readonly KpiRepoRevertRework[];
  readonly byWindow: readonly KpiRevertTrendBucket[];
}

export interface KpiEvalBaselineSuite {
  readonly suite: string;
  readonly repository: string;
  readonly recall: number | null;
  readonly precision: number | null;
  readonly baselinePass: boolean | null;
  readonly casesEvaluated: number;
  readonly lastRunAt: string | null;
  readonly runCount: number;
}

export interface KpiEvalBaselines {
  readonly recall: number | null;
  readonly precision: number | null;
  readonly baselinePass: boolean | null;
  readonly casesEvaluated: number;
  readonly lastRunAt: string | null;
  readonly runCount: number;
  readonly failingSuites: number;
  readonly suites: readonly KpiEvalBaselineSuite[];
}

export interface RepoOuterLoopAdoption {
  readonly incremental: boolean;
  readonly unblock: boolean;
  readonly redMainRecovery: boolean;
  readonly telemetrySchedule: boolean;
  readonly policyFile: boolean;
}

interface OuterLoopAdoptionEntry extends RepoOuterLoopAdoption {
  readonly repository: string;
}

export interface OuterLoopAdoptionSummary {
  readonly totalRepos: number;
  readonly incrementalCount: number;
  readonly unblockCount: number;
  readonly redMainRecoveryCount: number;
  readonly telemetryScheduleCount: number;
  readonly policyFileCount: number;
  readonly byRepo: readonly OuterLoopAdoptionEntry[];
}

const CONVENTIONAL_REVERT_RE = /^revert(?:\([^)]*\))?!?\s*:/iu;
const QUOTED_OR_PR_REVERT_RE = /^revert\s+(?:["'\u201c]|(?:pr\s*)?#\d+)/iu;
const PLAIN_REVERT_PREFIX_RE = /^revert\s+/iu;
const REVERT_TOOLING_AFTER_RE =
  /^revert(?:s|ed|ing)?[-\s]+(?:detector|detection|canary|eval|evals|metric|metrics|rate|tracker|tracking|audit|check|checks|test|tests|workflow|workflows|script|scripts|policy|docs|documentation|dashboard|classifier|report|fixture|fixtures|signal|signals|alert|alerts|rule|rules)\b/iu;
const FIX_FORWARD_TITLE_RE = /^(?:fix|hotfix)(?:\([^)]*\))?!?\s*:/iu;
const REVERTED_LABELS = new Set(["post-merge: reverted", "post-merge:reverted", "reverted"]);

/**
 * Detect genuine explicit revert PR titles while filtering out revert-tooling
 * false positives (for example `feat: add silent-revert detector`).
 */
export function isExplicitRevertTitle(title: string): boolean {
  const trimmed = title.trim();
  if (!trimmed) return false;
  if (CONVENTIONAL_REVERT_RE.test(trimmed)) return true;
  if (QUOTED_OR_PR_REVERT_RE.test(trimmed)) return true;
  return PLAIN_REVERT_PREFIX_RE.test(trimmed) && !REVERT_TOOLING_AFTER_RE.test(trimmed);
}

/** Detect conventional `fix:` / `hotfix:` fix-forward PR titles (excluding explicit reverts). */
export function isFixForwardTitle(title: string): boolean {
  const trimmed = title.trim();
  if (!trimmed || isExplicitRevertTitle(trimmed)) return false;
  return FIX_FORWARD_TITLE_RE.test(trimmed);
}

/** Detect whether normalized label names mark a PR as post-merge reverted. */
export function hasRevertedLabel(labels: readonly string[]): boolean {
  return labels.some((label) => REVERTED_LABELS.has(label.trim().toLowerCase()));
}

const UNBLOCK_WORKFLOW_STEMS = new Set([
  "unblock-pull-request",
  "on-pull-request-unblock",
  "pull-request-unblock",
  "pr-unblock",
]);
const RED_MAIN_WORKFLOW_STEMS = new Set([
  "recover-red-main",
  "on-red-main-recovery",
  "red-main-recovery",
  "file-demotion-issues",
  "post-merge-file-demotion-issues",
]);
const TELEMETRY_WORKFLOW_STEMS = new Set([
  "on-telemetry-schedule",
  "telemetry-schedule",
  "analyze-telemetry",
]);

function asPlainObj(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readIncrementalFlag(
  rawConfig: Record<string, unknown> | null | undefined,
): boolean | undefined {
  if (!rawConfig) return undefined;
  const stages = asPlainObj(rawConfig.stages);
  const codeReview = asPlainObj(stages?.["code-review"]);
  const stageInc = asPlainObj(codeReview?.incremental);
  if (typeof stageInc?.enabled === "boolean") return stageInc.enabled;
  const execution = asPlainObj(rawConfig.execution);
  const execStages = asPlainObj(execution?.stages);
  const execReview = asPlainObj(execStages?.["code-review"]);
  const execInc = asPlainObj(execReview?.incremental);
  if (typeof execInc?.enabled === "boolean") return execInc.enabled;
  const topInc = asPlainObj(rawConfig.incremental);
  if (typeof topInc?.enabled === "boolean") return topInc.enabled;
  return undefined;
}

function isExplicitTrue(value: unknown): boolean {
  return typeof value === "boolean" && value;
}

function hasPolicyConfig(rawConfig: Record<string, unknown> | null | undefined): boolean {
  if (!rawConfig) return false;
  const policy = asPlainObj(rawConfig.policy);
  if (typeof policy?.path === "string" && policy.path.trim() !== "") return true;
  const cascade = asPlainObj(rawConfig.policyCascade);
  if (isExplicitTrue(cascade?.enabled)) return true;
  const stages = asPlainObj(rawConfig.stages);
  const review = asPlainObj(stages?.["code-review"]);
  return isExplicitTrue(asPlainObj(review?.policyCascade)?.enabled);
}

interface DeriveOuterLoopInput {
  readonly enabledStages?: readonly string[] | undefined;
  readonly disabledStages?: readonly string[] | undefined;
  readonly explicitEnabledStages?: readonly string[] | undefined;
  readonly declaredCapabilities?: readonly string[] | undefined;
  readonly discoveredWorkflows?: readonly { readonly stem: string; readonly state: string }[];
  readonly rawConfig?: Record<string, unknown> | null | undefined;
  readonly hasPolicyFile?: boolean | undefined;
  readonly existing?: Partial<RepoOuterLoopAdoption> | undefined;
}

function toLowerSet(items: readonly string[] | undefined): ReadonlySet<string> {
  return new Set((items ?? []).map((s) => s.trim().toLowerCase()));
}

function resolveStageFlag(params: {
  readonly disabled: boolean;
  readonly existing?: boolean | undefined;
  readonly stageEnabled: boolean;
  readonly capabilityDeclared: boolean;
  readonly workflowPresent: boolean;
}): boolean {
  if (params.disabled) return false;
  return Boolean(
    params.existing || params.stageEnabled || params.capabilityDeclared || params.workflowPresent,
  );
}

/**
 * Derive per-repository outer-loop capability adoption flags from `automation.json`,
 * discovered GitHub Actions workflows, and repository policy file checks.
 */
export function deriveOuterLoopAdoption(input: DeriveOuterLoopInput): RepoOuterLoopAdoption {
  const stageSet = toLowerSet(input.enabledStages);
  const disabledSet = toLowerSet(input.disabledStages);
  const declaredStageSet = toLowerSet(input.explicitEnabledStages ?? input.enabledStages);
  const capSet = toLowerSet(input.declaredCapabilities);
  const activeStems = new Set(
    (input.discoveredWorkflows ?? [])
      .filter((wf) => wf.state === "active")
      .map((wf) => wf.stem.trim().toLowerCase()),
  );
  const hasStem = (set: ReadonlySet<string>) => [...set].some((stem) => activeStems.has(stem));

  const explicitInc = readIncrementalFlag(input.rawConfig);
  const incremental =
    explicitInc === undefined
      ? typeof input.existing?.incremental === "boolean"
        ? input.existing.incremental
        : stageSet.has("incremental-review") || stageSet.has("code-review")
      : explicitInc;
  const unblock = resolveStageFlag({
    disabled: disabledSet.has("pull-request-unblocking"),
    existing: input.existing?.unblock,
    stageEnabled: stageSet.has("pull-request-unblocking"),
    capabilityDeclared: capSet.has("unblock-pull-request"),
    workflowPresent: hasStem(UNBLOCK_WORKFLOW_STEMS),
  });
  const redMainRecovery = resolveStageFlag({
    disabled: disabledSet.has("red-main-recovery"),
    existing: input.existing?.redMainRecovery,
    stageEnabled: stageSet.has("red-main-recovery"),
    capabilityDeclared: capSet.has("recover-red-main"),
    workflowPresent: hasStem(RED_MAIN_WORKFLOW_STEMS),
  });
  const telemetrySchedule = resolveStageFlag({
    disabled: disabledSet.has("telemetry-analysis"),
    existing: input.existing?.telemetrySchedule,
    stageEnabled: declaredStageSet.has("telemetry-analysis"),
    capabilityDeclared: capSet.has("analyze-telemetry"),
    workflowPresent: hasStem(TELEMETRY_WORKFLOW_STEMS),
  });
  const policyFile = Boolean(
    input.existing?.policyFile || input.hasPolicyFile || hasPolicyConfig(input.rawConfig),
  );

  return Object.freeze({
    incremental,
    unblock,
    redMainRecovery,
    telemetrySchedule,
    policyFile,
  });
}

/** Aggregate fleet-wide outer-loop capability adoption counts from repository conventions. */
export function summarizeOuterLoopAdoption(
  conventions: readonly {
    readonly repository: string;
    readonly enabledStages: readonly string[];
    readonly disabledStages?: readonly string[];
    readonly explicitEnabledStages?: readonly string[];
    readonly declaredCapabilities?: readonly string[];
    readonly discoveredWorkflows?: readonly { readonly stem: string; readonly state: string }[];
    readonly hasPolicyFile?: boolean;
    readonly outerLoop?: RepoOuterLoopAdoption;
  }[],
): OuterLoopAdoptionSummary {
  const byRepo: OuterLoopAdoptionEntry[] = [];
  let incrementalCount = 0;
  let unblockCount = 0;
  let redMainRecoveryCount = 0;
  let telemetryScheduleCount = 0;
  let policyFileCount = 0;

  for (const conv of conventions) {
    const flags = deriveOuterLoopAdoption({
      enabledStages: conv.enabledStages,
      disabledStages: conv.disabledStages,
      explicitEnabledStages: conv.explicitEnabledStages,
      declaredCapabilities: conv.declaredCapabilities,
      ...(conv.discoveredWorkflows ? { discoveredWorkflows: conv.discoveredWorkflows } : {}),
      hasPolicyFile: conv.hasPolicyFile,
      existing: conv.outerLoop,
    });
    if (flags.incremental) incrementalCount += 1;
    if (flags.unblock) unblockCount += 1;
    if (flags.redMainRecovery) redMainRecoveryCount += 1;
    if (flags.telemetrySchedule) telemetryScheduleCount += 1;
    if (flags.policyFile) policyFileCount += 1;
    byRepo.push(Object.freeze({ repository: conv.repository, ...flags }));
  }

  byRepo.sort((a, b) => a.repository.localeCompare(b.repository));
  return Object.freeze({
    totalRepos: byRepo.length,
    incrementalCount,
    unblockCount,
    redMainRecoveryCount,
    telemetryScheduleCount,
    policyFileCount,
    byRepo: Object.freeze(byRepo),
  });
}

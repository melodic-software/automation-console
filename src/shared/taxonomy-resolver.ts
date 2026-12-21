/**
 * Single pure taxonomy resolver for workflow stems, lifecycle stages, spend categories,
 * deterministic check classification, and merge-queue / main-branch exclusions.
 * Precedence: explicit OTel attributes -> live org vocabulary grammar -> minimal fallback.
 * Zero Node builtins, zero I/O.
 */

import {
  CANONICAL_LANE_BY_STEM,
  CAPABILITY_BY_LANE,
  CORE_STAGE_SET,
  type CoreLifecycleStageId,
  DEFAULT_ORG_REGISTRY,
  DETERMINISTIC_CHECK_EXACT,
  MAINTENANCE_EXACT,
  MAINTENANCE_PREFIXES,
  NON_AI_CAPABILITIES,
  STAGE_EXACT_MAP,
} from "./registry-defaults.ts";
import type { KpiSpendCategory, OrgRegistrySnapshot } from "./registry-types.ts";

export type { CoreLifecycleStageId };

export interface ResolvedWorkflowClassification {
  readonly lifecycleStage: CoreLifecycleStageId | null;
  readonly rawStage: string;
  readonly lane: string;
  readonly capability: string;
  readonly spendCategory: KpiSpendCategory;
  readonly isDeterministicCheck: boolean;
  readonly usesAgentInference: boolean;
}

const EVAL_TOKEN_RE = /(?:^|[-_\s])(?:eval|evals|benchmark|ablation)(?:$|[-_\s])/u;
const AUTOMERGE_PREFIX_RE = /^(?:pr-)?automerge(?:-|$)/u;
const PR_ONLY_GATE_STEM_RE =
  /^pr-(?:check|title|label(?:er)?|contract|automerge|audit|lint|scan|review|rate|unblock|merge)(?:-|$)/u;
const MAINTENANCE_BOUNDED_RE =
  /(?:^|[-_\s])(?:release|bump|repin|hygiene|janitor|housekeeping|audit-workflows|dependabot|check-links|docs-sync|mutation|telemetry|tidy-code|scan-architecture)(?:$|[-_\s])/u;

/** Canonical primary default-branch CI workflow stems shared across daemon resolvers. */
export const CANONICAL_MAIN_CI_STEMS: ReadonlySet<string> = new Set([
  "pr-require-checks",
  "run-checks",
  "ci",
  "ci-status",
  "build",
  "test",
]);

/** Normalize a workflow path, filename, or stem to its lowercase extension-free stem. */
export function normalizeWorkflowStem(raw: string): string {
  const base = raw.trim().replaceAll("\\", "/").split("/").pop() ?? "";
  return base.replace(/\.ya?ml$/iu, "").toLowerCase();
}

function stripCallerPrefix(stem: string): string {
  return stem.startsWith("on-") && stem.length > 3 ? stem.slice(3) : stem;
}

function matchesVocabStage(
  stripped: string,
  stageKey: string,
  registry: OrgRegistrySnapshot,
): boolean {
  const fns = registry.vocabulary.functions[stageKey];
  if (!fns) return false;
  for (const fn of fns) {
    const fnName = fn.name.toLowerCase();
    if (stripped === `${stageKey}-${fnName}` || stripped === fnName) return true;
  }
  return false;
}

function isMaintenanceToken(raw: string, registry: OrgRegistrySnapshot): boolean {
  const stem = normalizeWorkflowStem(raw);
  if (!stem) return false;
  const stripped = stripCallerPrefix(stem);
  if (MAINTENANCE_EXACT.has(stem) || MAINTENANCE_EXACT.has(stripped)) return true;
  if (MAINTENANCE_PREFIXES.some((p) => stem.startsWith(p) || stripped.startsWith(p))) return true;
  if (MAINTENANCE_BOUNDED_RE.test(stem) || MAINTENANCE_BOUNDED_RE.test(stripped)) return true;
  return (
    matchesVocabStage(stripped, "maintenance", registry) ||
    matchesVocabStage(stripped, "upstream", registry) ||
    matchesVocabStage(stripped, "post-merge", registry) ||
    matchesVocabStage(stripped, "release", registry)
  );
}

/** Check whether a workflow stem or lane represents a deterministic check suite. */
export function isDeterministicCheckWorkflow(
  stemOrLane: string,
  _registry: OrgRegistrySnapshot = DEFAULT_ORG_REGISTRY,
): boolean {
  const stem = normalizeWorkflowStem(stemOrLane);
  if (!stem) return false;
  const stripped = stripCallerPrefix(stem);
  return (
    DETERMINISTIC_CHECK_EXACT.has(stem) ||
    DETERMINISTIC_CHECK_EXACT.has(stripped) ||
    stripped.startsWith("checks-") ||
    stripped.startsWith("pr-run-checks") ||
    stripped.startsWith("pr-check-") ||
    stem.startsWith("automation.checks.")
  );
}

/** Check whether a `merge_group` workflow stem is a non-gating automerge helper. */
export function isNonGatingMergeQueueWorkflow(stem: string): boolean {
  const normalized = normalizeWorkflowStem(stem);
  if (!normalized) return false;
  return AUTOMERGE_PREFIX_RE.test(stripCallerPrefix(normalized));
}

/** Classify a lane/stage/workType into `automation | evals | maintenance`. */
export function resolveSpendCategory(
  input: {
    readonly lane?: string | undefined;
    readonly stage?: string | undefined;
    readonly workType?: string | undefined;
    readonly explicitCategory?: unknown;
  },
  registry: OrgRegistrySnapshot = DEFAULT_ORG_REGISTRY,
): KpiSpendCategory {
  const explicit = input.explicitCategory;
  if (explicit === "automation" || explicit === "evals" || explicit === "maintenance") {
    return explicit;
  }
  const lane = (input.lane ?? "").trim().toLowerCase();
  const stage = (input.stage ?? "").trim().toLowerCase();
  const workType = (input.workType ?? "").trim().toLowerCase();
  if (stage === "evals" || lane === "evals") return "evals";
  const combined = `${lane} ${stage} ${workType}`;
  if (EVAL_TOKEN_RE.test(combined)) return "evals";
  if (stage === "maintenance" || lane === "maintenance") return "maintenance";
  if (
    workType === "mutation-testing" ||
    workType === "tidying" ||
    workType === "architecture" ||
    workType === "telemetry"
  ) {
    return "maintenance";
  }
  if (isMaintenanceToken(lane, registry) || isMaintenanceToken(stage, registry)) {
    return "maintenance";
  }
  return "automation";
}

function resolveStageByPrefix(
  stripped: string,
  registry: OrgRegistrySnapshot,
): CoreLifecycleStageId | null {
  if (AUTOMERGE_PREFIX_RE.test(stripped)) return "merge";
  if (stripped.startsWith("intake-")) return "intake";
  if (stripped.startsWith("dossier") || stripped.startsWith("investigation")) return "dossier";
  if (stripped.startsWith("work-") && stripped !== "work-admission" && stripped !== "work-triage") {
    return "work";
  }
  if (isDeterministicCheckWorkflow(stripped, registry) || stripped.startsWith("pr-")) {
    return "pr-pipeline";
  }
  return null;
}

function resolveStageByVocab(
  stripped: string,
  registry: OrgRegistrySnapshot,
): CoreLifecycleStageId | null {
  const pairs: readonly (readonly [string, CoreLifecycleStageId])[] = [
    ["intake", "intake"],
    ["work", "work"],
    ["pr", "pr-pipeline"],
  ];
  for (const [vocabKey, stageId] of pairs) {
    if (matchesVocabStage(stripped, vocabKey, registry)) return stageId;
  }
  return null;
}

function resolveStageToken(
  raw: string,
  registry: OrgRegistrySnapshot,
): CoreLifecycleStageId | null {
  const stem = normalizeWorkflowStem(raw);
  if (!stem) return null;
  if (CORE_STAGE_SET.has(stem)) return stem as CoreLifecycleStageId;
  const stripped = stripCallerPrefix(stem);
  if (EVAL_TOKEN_RE.test(stripped) || isMaintenanceToken(stripped, registry)) return null;
  return (
    STAGE_EXACT_MAP[stem] ??
    STAGE_EXACT_MAP[stripped] ??
    resolveStageByPrefix(stripped, registry) ??
    resolveStageByVocab(stripped, registry)
  );
}

/** Resolve `(stage, lane)` to one of the 7 core automation lifecycle stages (or `null` for auxiliary). */
export function resolveLifecycleStage(
  stage: string,
  lane: string,
  registry: OrgRegistrySnapshot = DEFAULT_ORG_REGISTRY,
): CoreLifecycleStageId | null {
  const cleanStage = stage.trim().toLowerCase();
  const cleanLane = lane.trim().toLowerCase();
  if (CORE_STAGE_SET.has(cleanStage)) return cleanStage as CoreLifecycleStageId;
  return (
    resolveStageToken(cleanLane, registry) ??
    resolveStageToken(cleanStage, registry) ??
    (CORE_STAGE_SET.has(cleanLane) ? (cleanLane as CoreLifecycleStageId) : null)
  );
}

function resolveLaneAndCapability(
  stem: string,
  inputLane: string | undefined,
  inputCapability: string | undefined,
): { readonly lane: string; readonly capability: string } {
  const stripped = stripCallerPrefix(stem);
  const canonicalLane = CANONICAL_LANE_BY_STEM[stem] ?? CANONICAL_LANE_BY_STEM[stripped];
  const lane = (inputLane ?? "").trim() || canonicalLane || stripped || stem;
  const capability = (inputCapability ?? "").trim() || CAPABILITY_BY_LANE[lane] || lane;
  return { lane, capability };
}

/** Resolve full workflow classification from explicit attributes, stem, and org vocabulary. */
export function resolveWorkflowClassification(
  input: {
    readonly stem?: string | undefined;
    readonly stage?: string | undefined;
    readonly lane?: string | undefined;
    readonly capability?: string | undefined;
    readonly workType?: string | undefined;
    readonly spendCategory?: unknown;
  },
  registry: OrgRegistrySnapshot = DEFAULT_ORG_REGISTRY,
): ResolvedWorkflowClassification | null {
  const stem = normalizeWorkflowStem(input.stem ?? "");
  const { lane, capability } = resolveLaneAndCapability(stem, input.lane, input.capability);
  const lookupLane = lane || stem;
  const spendCategory = resolveSpendCategory(
    {
      lane: lookupLane,
      stage: input.stage,
      workType: input.workType,
      explicitCategory: input.spendCategory,
    },
    registry,
  );
  const lifecycleStage =
    spendCategory === "automation"
      ? resolveLifecycleStage(input.stage ?? "", lookupLane, registry)
      : null;

  if (lifecycleStage === null && spendCategory === "automation") return null;

  const rawStage = lifecycleStage ?? spendCategory;
  const isDetCheck =
    isDeterministicCheckWorkflow(stem, registry) || isDeterministicCheckWorkflow(lane, registry);
  return Object.freeze({
    lifecycleStage,
    rawStage,
    lane: lane || rawStage,
    capability: capability || lane || rawStage,
    spendCategory,
    isDeterministicCheck: isDetCheck,
    usesAgentInference: !isDetCheck && !NON_AI_CAPABILITIES.has(capability),
  });
}

/** Determine whether a workflow stem is a PR-only gate unsuitable as primary default-branch CI. */
export function isPrOnlyGateWorkflow(stem: string): boolean {
  const norm = normalizeWorkflowStem(stem);
  if (!norm) return false;
  return PR_ONLY_GATE_STEM_RE.test(stripCallerPrefix(norm));
}

/** Determine whether a workflow stem should be excluded from default-branch (`main`) CI red calculations. */
export function isExcludedFromMainBranchCi(
  stem: string,
  registry: OrgRegistrySnapshot = DEFAULT_ORG_REGISTRY,
): boolean {
  const norm = normalizeWorkflowStem(stem);
  if (!norm || isDeterministicCheckWorkflow(norm, registry)) return false;
  if (
    isMaintenanceToken(norm, registry) ||
    EVAL_TOKEN_RE.test(norm) ||
    isNonGatingMergeQueueWorkflow(norm)
  ) {
    return true;
  }
  return resolveStageToken(norm, registry) !== null;
}

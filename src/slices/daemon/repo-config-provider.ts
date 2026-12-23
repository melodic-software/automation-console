/**
 * Decoupled per-repository `automation.json` convention adapter for `slices/daemon`.
 * Reads each repository's `automation.json` via ETag-cached GitHub API calls and
 * summarizes enabled stages, work admission caps, default harness, and configured reviewers.
 */

import {
  DEFAULT_CONFIG_PATH,
  inferWorkTypeForStage,
  loadConfig,
  type ResolvedAutomationConfig,
} from "../../shared/contracts/index.ts";
import { deriveOuterLoopAdoption } from "../../shared/kpi-types.ts";
import { asObj, readTrimmedStr } from "../../shared/telemetry-usage.ts";
import type { MonitoredRepoConfig, RepoConventionSummary } from "../../shared/types.ts";
import type { GitHubEtagClient } from "./github-etag-client.ts";
import { fetchRepoFileText } from "./repo-contents.ts";

function isReviewStageName(stage: string): boolean {
  if (stage === "merge-risk") return true;
  const workType = inferWorkTypeForStage(stage);
  return workType === "review" || workType === "security";
}

export interface RepoConfigResult {
  readonly summary: RepoConventionSummary;
  readonly rawConfig: Record<string, unknown> | null;
  readonly resolvedConfig: ResolvedAutomationConfig | null;
}

export interface RepoConfigProvider {
  readonly loadRepoConfig: (target: MonitoredRepoConfig) => Promise<RepoConfigResult>;
}

function extractExplicitReviewers(raw: Record<string, unknown> | null): string[] {
  if (!raw) return [];
  const reviewersRec = asObj(raw.reviewers);
  const rawReviewers = Array.isArray(raw.reviewers)
    ? raw.reviewers
    : Array.isArray(reviewersRec?.trustedBots)
      ? reviewersRec.trustedBots
      : [];
  return rawReviewers
    .filter((entry): entry is string => typeof entry === "string")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function deriveReviewersFromResolved(
  resolved: ResolvedAutomationConfig,
  raw: Record<string, unknown> | null,
): readonly string[] {
  const reviewers = new Set<string>([
    ...resolved.reviewers.trustedBots,
    ...extractExplicitReviewers(raw),
  ]);
  const ordered = [...resolved.pipeline.stageOrder, ...Object.keys(resolved.stages)];
  const seen = new Set<string>();
  for (const stage of ordered) {
    if (seen.has(stage) || !isReviewStageName(stage)) continue;
    seen.add(stage);
    const toggle = resolved.stages[stage];
    if (toggle && !toggle.enabled) continue;
    const execStage = resolved.execution.stages[stage];
    if (execStage && !execStage.enabled) continue;
    const provider =
      execStage?.mode === "deterministic"
        ? "deterministic"
        : (execStage?.provider ?? execStage?.harness ?? resolved.execution.defaultHarness);
    const suffix = execStage?.model ? `${provider}/${execStage.model}` : provider;
    reviewers.add(`${stage}:${suffix}`);
  }
  return Object.freeze([...reviewers]);
}

function readNullableFinite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function parseLenientStages(raw: Record<string, unknown> | null): {
  readonly enabledStages: readonly string[];
  readonly disabledStages: readonly string[];
} {
  const stagesObj = asObj(raw?.stages) ?? {};
  const enabledStages: string[] = [];
  const disabledStages: string[] = [];
  for (const [stage, val] of Object.entries(stagesObj)) {
    const rec = asObj(val);
    if (typeof rec?.enabled !== "boolean") continue;
    if (rec.enabled) enabledStages.push(stage);
    else disabledStages.push(stage);
  }
  return {
    enabledStages: Object.freeze(enabledStages),
    disabledStages: Object.freeze(disabledStages),
  };
}

function collectLenientReviewers(
  raw: Record<string, unknown> | null,
  enabledStages: readonly string[],
  defaultAdapter: string,
): readonly string[] {
  const reviewers = new Set<string>(extractExplicitReviewers(raw));
  const execution = asObj(raw?.execution);
  const execStages = asObj(execution?.stages) ?? {};
  for (const stage of enabledStages) {
    if (!isReviewStageName(stage)) continue;
    const execStage = asObj(execStages[stage]);
    const adapter =
      readTrimmedStr(execStage?.provider) ?? readTrimmedStr(execStage?.harness) ?? defaultAdapter;
    reviewers.add(`${stage}:${adapter}`);
  }
  return Object.freeze([...reviewers]);
}

function extractLenientSummary(
  repository: string,
  raw: Record<string, unknown> | null,
  configError: string,
): RepoConventionSummary {
  const { enabledStages, disabledStages } = parseLenientStages(raw);
  const workAdmission = asObj(raw?.workAdmission);
  const execution = asObj(raw?.execution);
  const pipeline = asObj(raw?.pipeline);
  const compute = asObj(raw?.compute);
  const workTracking = asObj(raw?.workTracking);
  const investigation = asObj(raw?.investigation);
  const defaultAdapter = readTrimmedStr(execution?.defaultHarness) ?? "unknown";
  const capabilitiesObj = asObj(raw?.capabilities) ?? {};
  const declaredCapabilities = Object.keys(capabilitiesObj).filter((k) => k.trim() !== "");
  const workStatusField = readTrimmedStr(workTracking?.statusField);
  const investigationBranchPrefix = readTrimmedStr(investigation?.branchPrefix);

  return Object.freeze({
    repository,
    hasAutomationConfig: true,
    configValid: false,
    configError,
    enabledStages,
    disabledStages,
    explicitEnabledStages: enabledStages,
    explicitDisabledStages: disabledStages,
    ...(declaredCapabilities.length > 0
      ? { declaredCapabilities: Object.freeze(declaredCapabilities) }
      : {}),
    ...(workStatusField ? { workStatusField } : {}),
    ...(investigationBranchPrefix ? { investigationBranchPrefix } : {}),
    outerLoop: deriveOuterLoopAdoption({
      enabledStages,
      declaredCapabilities,
      rawConfig: raw,
    }),
    conwipEnabled: typeof workAdmission?.enabled === "boolean" && workAdmission.enabled,
    conwipLowWater: readNullableFinite(workAdmission?.lowWater),
    conwipHighWater: readNullableFinite(workAdmission?.highWater),
    defaultAdapter,
    configuredReviewers: collectLenientReviewers(raw, enabledStages, defaultAdapter),
    executionMode: readTrimmedStr(pipeline?.executionMode) ?? "unknown",
    runnerDefault: readTrimmedStr(compute?.agentRunner) ?? "unknown",
  });
}

function stageNames(
  stages: Readonly<Record<string, { readonly enabled: boolean }>>,
  enabled: boolean,
): string[] {
  return Object.entries(stages)
    .filter(([, cfg]) => Boolean(cfg.enabled) === enabled)
    .map(([name]) => name);
}

/**
 * Pure parser converting raw `automation.json` text (or `null` when absent) into a `RepoConfigResult`.
 */
export function summarizeAutomationConfig(
  repository: string,
  rawText: string | null,
  configPath: string = DEFAULT_CONFIG_PATH,
): RepoConfigResult {
  if (rawText === null) {
    return Object.freeze({
      summary: Object.freeze({
        repository,
        hasAutomationConfig: false,
        configValid: false,
        configError: null,
        enabledStages: Object.freeze([]),
        disabledStages: Object.freeze([]),
        conwipEnabled: false,
        conwipLowWater: null,
        conwipHighWater: null,
        defaultAdapter: "none",
        configuredReviewers: Object.freeze([]),
        executionMode: "none",
        runnerDefault: "none",
      }),
      rawConfig: null,
      resolvedConfig: null,
    });
  }

  let parsedRaw: Record<string, unknown> | null = null;
  try {
    parsedRaw = asObj(JSON.parse(rawText) as unknown);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return Object.freeze({
      summary: extractLenientSummary(repository, null, `Invalid JSON: ${message}`),
      rawConfig: null,
      resolvedConfig: null,
    });
  }

  try {
    const resolved = loadConfig({
      jsonText: rawText,
      sourcePath: configPath,
      strict: false,
    });
    const enabledStages = stageNames(resolved.stages, true);
    const disabledStages = stageNames(resolved.stages, false);
    const explicitEnabledStages = stageNames(resolved.explicitStages, true);
    const explicitDisabledStages = stageNames(resolved.explicitStages, false);
    const declaredCapabilities = Object.keys(resolved.capabilities);

    return Object.freeze({
      summary: Object.freeze({
        repository,
        hasAutomationConfig: true,
        configValid: true,
        configError: null,
        enabledStages: Object.freeze(enabledStages),
        disabledStages: Object.freeze(disabledStages),
        explicitEnabledStages: Object.freeze(explicitEnabledStages),
        explicitDisabledStages: Object.freeze(explicitDisabledStages),
        ...(declaredCapabilities.length > 0
          ? { declaredCapabilities: Object.freeze(declaredCapabilities) }
          : {}),
        workStatusField: resolved.workTracking.statusField,
        investigationBranchPrefix: resolved.investigation.branchPrefix,
        outerLoop: deriveOuterLoopAdoption({
          enabledStages,
          declaredCapabilities,
          rawConfig: parsedRaw,
        }),
        conwipEnabled: resolved.workAdmission.enabled,
        conwipLowWater: resolved.workAdmission.lowWater,
        conwipHighWater: resolved.workAdmission.highWater,
        defaultAdapter: resolved.execution.defaultHarness,
        configuredReviewers: deriveReviewersFromResolved(resolved, parsedRaw),
        executionMode: resolved.pipeline.executionMode,
        runnerDefault: resolved.compute.agentRunner,
      }),
      rawConfig: parsedRaw,
      resolvedConfig: resolved,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return Object.freeze({
      summary: extractLenientSummary(repository, parsedRaw, message),
      rawConfig: parsedRaw,
      resolvedConfig: null,
    });
  }
}

/**
 * Create a GitHub Contents API `RepoConfigProvider` backed by the conditional ETag client.
 */
export function createGitHubRepoConfigProvider(client: GitHubEtagClient): RepoConfigProvider {
  return Object.freeze({
    async loadRepoConfig(target: MonitoredRepoConfig): Promise<RepoConfigResult> {
      const configPath = target.configPath ?? DEFAULT_CONFIG_PATH;
      const repository = `${target.owner}/${target.repo}`;
      try {
        const decoded = await fetchRepoFileText(client, target.owner, target.repo, configPath);
        return summarizeAutomationConfig(repository, decoded, configPath);
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        if (/\bHTTP 404\b/u.test(msg)) {
          return summarizeAutomationConfig(repository, null, configPath);
        }
        throw error;
      }
    },
  });
}

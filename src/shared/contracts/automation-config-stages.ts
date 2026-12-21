/**
 * Execution and stage-policy section parsers for `automation.json`.
 * Zero Node builtins, zero I/O.
 */

import { compactObject } from "../guards.ts";
import { DEFAULT_AUTOMATION_CONFIG, DEFAULT_STAGE_ROUTING } from "./automation-config-defaults.ts";
import { parseMcpServers, parseSpecializedStageFields } from "./automation-config-extensions.ts";
import {
  isPlainObject,
  type McpServerConfig,
  type Rejection,
  type ResolvedAutomationConfig,
  readOptBool,
  readOptEnum,
  readOptInt,
  readOptStr,
  readOptStrArr,
  type StageExecutionConfig,
  type StageMode,
  type StagePolicyEntry,
  type StageProfileConfig,
} from "./automation-config-types.ts";
import {
  CAPABILITY_TIERS,
  type CapabilityTier,
  EFFORT_LEVELS,
  type EffortLevel,
  HARNESS_IDS,
  type HarnessId,
  WORK_TYPES,
  type WorkType,
} from "./domain-values.ts";

const STAGE_KEY_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  specVerify: "spec-verify",
  mutationTesting: "mutation-testing",
  scanArchitecture: "architecture-scanning",
  implementation: "work-implementation",
  simplification: "code-simplification",
});

const STAGE_MODES: readonly StageMode[] = [
  "off",
  "advisory",
  "enforcing",
  "deterministic",
  "tiered",
  "llm",
];

function normalizeStageKey(stageId: string): string {
  return Object.hasOwn(STAGE_KEY_ALIASES, stageId)
    ? (STAGE_KEY_ALIASES[stageId] ?? stageId)
    : stageId;
}

function resolveStageEnablement(
  rawStage: Readonly<Record<string, unknown>>,
  base: StageExecutionConfig,
  path: string,
  rejections: Rejection[],
): { readonly enabled: boolean | undefined; readonly mode: StageMode | undefined } {
  const explicitEnabled = readOptBool(rawStage, "enabled", path, rejections);
  const explicitMode = readOptEnum(
    readOptStr(rawStage, "mode", path, rejections),
    STAGE_MODES,
    `${path}.mode`,
    rejections,
  );
  let enabled = explicitEnabled ?? base.enabled;
  if (explicitEnabled === undefined && explicitMode === "off") enabled = false;
  else if (explicitEnabled === undefined && explicitMode !== undefined && base.mode === "off") {
    enabled = true;
  }
  const clearedOff = Boolean(explicitEnabled) && explicitMode === undefined && base.mode === "off";
  return { enabled, mode: clearedOff ? undefined : (explicitMode ?? base.mode) };
}

function parseStageProfile(
  rawProfile: unknown,
  baseProfile: StageProfileConfig | undefined,
  path: string,
  rejections: Rejection[],
): StageProfileConfig | undefined {
  if (rawProfile === undefined) return baseProfile;
  if (!isPlainObject(rawProfile)) {
    rejections.push({
      path: `${path}.profile`,
      message: "Expected object",
      code: "invalid-object",
    });
    return baseProfile;
  }
  const capTier =
    readOptEnum(
      readOptStr(rawProfile, "capabilityTier", `${path}.profile`, rejections),
      CAPABILITY_TIERS,
      `${path}.profile.capabilityTier`,
      rejections,
    ) ?? baseProfile?.capabilityTier;
  const workType =
    readOptEnum(
      readOptStr(rawProfile, "workType", `${path}.profile`, rejections),
      WORK_TYPES,
      `${path}.profile.workType`,
      rejections,
    ) ?? baseProfile?.workType;
  const workload =
    readOptStr(rawProfile, "workload", `${path}.profile`, rejections) ?? baseProfile?.workload;
  return {
    ...(capTier === undefined ? {} : { capabilityTier: capTier as CapabilityTier }),
    ...(workType === undefined ? {} : { workType: workType as WorkType }),
    ...(workload === undefined ? {} : { workload }),
  };
}

function parseSingleStage(
  stageId: string,
  rawStage: unknown,
  base: StageExecutionConfig,
  rejections: Rejection[],
): StageExecutionConfig {
  const path = `stages.${stageId}`;
  if (!isPlainObject(rawStage)) {
    rejections.push({ path, message: "Expected stage object", code: "invalid-object" });
    return base;
  }
  const { enabled, mode } = resolveStageEnablement(rawStage, base, path, rejections);
  const harness =
    readOptEnum(
      readOptStr(rawStage, "harness", path, rejections),
      HARNESS_IDS,
      `${path}.harness`,
      rejections,
    ) ?? base.harness;
  const effort =
    readOptEnum(
      readOptStr(rawStage, "effort", path, rejections),
      EFFORT_LEVELS,
      `${path}.effort`,
      rejections,
    ) ?? base.effort;
  const profile = parseStageProfile(rawStage.profile, base.profile, path, rejections);
  const provider = readOptStr(rawStage, "provider", path, rejections) ?? base.provider;
  const command = readOptStrArr(rawStage, "command", path, rejections) ?? base.command;
  const model = readOptStr(rawStage, "model", path, rejections) ?? base.model;
  const maxTurns = readOptInt(rawStage, "maxTurns", path, rejections, 1) ?? base.maxTurns;
  const prompt = readOptStr(rawStage, "prompt", path, rejections) ?? base.prompt;
  const skipPaths = readOptStrArr(rawStage, "skipPaths", path, rejections) ?? base.skipPaths;
  const escalateOn = readOptStrArr(rawStage, "escalateOn", path, rejections) ?? base.escalateOn;
  const prePushSimplify =
    readOptBool(rawStage, "prePushSimplify", path, rejections) ?? base.prePushSimplify;
  const specialized = parseSpecializedStageFields(
    normalizeStageKey(stageId),
    rawStage,
    base,
    path,
    rejections,
  );

  return compactObject({
    enabled,
    harness: harness as HarnessId | undefined,
    provider,
    profile,
    command,
    model,
    effort: effort as EffortLevel | undefined,
    maxTurns,
    prompt,
    mode,
    escalateOn,
    skipPaths,
    prePushSimplify,
    ...specialized,
  });
}

interface ParsedExecutionFields {
  readonly catalogRef: string;
  readonly blockedCapabilityTiers: readonly CapabilityTier[];
  readonly defaultHarness: HarnessId;
  readonly harnesses: readonly HarnessId[];
  readonly mcpServers?: readonly McpServerConfig[] | undefined;
  readonly promptOverrides: Readonly<Record<string, string>>;
}

function mergeStageMapEntries(
  mapVal: unknown,
  executionStages: Record<string, StageExecutionConfig>,
  explicitExecStages: Set<string>,
  rejections: Rejection[],
): void {
  if (mapVal === undefined) return;
  if (!isPlainObject(mapVal)) {
    rejections.push({
      path: "execution.stages",
      message: "Expected object",
      code: "invalid-object",
    });
    return;
  }
  for (const [id, val] of Object.entries(mapVal)) {
    const cid = normalizeStageKey(id);
    explicitExecStages.add(cid);
    executionStages[cid] = parseSingleStage(id, val, executionStages[cid] ?? {}, rejections);
  }
}

function parseExecutionObject(
  rawExec: Readonly<Record<string, unknown>>,
  executionStages: Record<string, StageExecutionConfig>,
  explicitExecStages: Set<string>,
  rejections: Rejection[],
): ParsedExecutionFields {
  const dExec = DEFAULT_AUTOMATION_CONFIG.execution;
  const catalogRef = readOptStr(rawExec, "catalogRef", "execution", rejections) ?? dExec.catalogRef;
  const defaultHarness =
    readOptEnum(
      readOptStr(rawExec, "defaultHarness", "execution", rejections),
      HARNESS_IDS,
      "execution.defaultHarness",
      rejections,
    ) ?? dExec.defaultHarness;
  const hRaw = readOptStrArr(rawExec, "harnesses", "execution", rejections);
  const harnesses =
    hRaw === undefined
      ? dExec.harnesses
      : hRaw
          .map((h) => readOptEnum(h, HARNESS_IDS, "execution.harnesses", rejections))
          .filter((h): h is HarnessId => h !== undefined);
  const tiersObj = isPlainObject(rawExec.policy) ? rawExec.policy : rawExec;
  const tierPath = isPlainObject(rawExec.policy) ? "execution.policy" : "execution";
  const tiersRaw = readOptStrArr(tiersObj, "blockedCapabilityTiers", tierPath, rejections);
  const blockedCapabilityTiers =
    tiersRaw === undefined
      ? dExec.blockedCapabilityTiers
      : tiersRaw
          .map((t) =>
            readOptEnum(t, CAPABILITY_TIERS, `${tierPath}.blockedCapabilityTiers`, rejections),
          )
          .filter((t): t is CapabilityTier => t !== undefined);
  const mcpServers = parseMcpServers(rawExec.mcpServers, rejections);
  mergeStageMapEntries(rawExec.stageOverrides, executionStages, explicitExecStages, rejections);
  mergeStageMapEntries(rawExec.stages, executionStages, explicitExecStages, rejections);
  const promptOverrides: Record<string, string> = {};
  if (isPlainObject(rawExec.promptOverrides)) {
    for (const [k, v] of Object.entries(rawExec.promptOverrides)) {
      if (typeof v === "string") promptOverrides[k] = v;
    }
  }
  return {
    catalogRef,
    blockedCapabilityTiers,
    defaultHarness,
    harnesses,
    ...(mcpServers === undefined ? {} : { mcpServers }),
    promptOverrides,
  };
}

function buildPolicyEntry(
  prev: StagePolicyEntry,
  cfg: StageExecutionConfig,
  useStageLists: boolean,
): StagePolicyEntry {
  const nextMode = cfg.mode ?? prev.mode;
  const nextEscalateOn = useStageLists ? (cfg.escalateOn ?? prev.escalateOn) : prev.escalateOn;
  const nextSkipPaths = useStageLists ? (cfg.skipPaths ?? prev.skipPaths) : prev.skipPaths;
  return {
    enabled: cfg.enabled ?? prev.enabled,
    ...(nextMode === undefined ? {} : { mode: nextMode }),
    ...(nextEscalateOn === undefined ? {} : { escalateOn: nextEscalateOn }),
    ...(nextSkipPaths === undefined ? {} : { skipPaths: nextSkipPaths }),
  };
}

function applyTopLevelStages(
  rawStages: unknown,
  executionStages: Record<string, StageExecutionConfig>,
  policyStages: Record<string, StagePolicyEntry>,
  explicitPolicyStages: Record<string, StagePolicyEntry>,
  rejections: Rejection[],
): void {
  if (rawStages === undefined) return;
  if (!isPlainObject(rawStages)) {
    rejections.push({ path: "stages", message: "Expected object", code: "invalid-object" });
    return;
  }
  for (const [id, val] of Object.entries(rawStages)) {
    const cid = normalizeStageKey(id);
    const parsed = parseSingleStage(id, val, executionStages[cid] ?? {}, rejections);
    executionStages[cid] = parsed;
    const entry = buildPolicyEntry(policyStages[cid] ?? { enabled: true }, parsed, true);
    policyStages[cid] = entry;
    explicitPolicyStages[cid] = entry;
  }
}

export function parseExecutionAndStages(
  rawExec: unknown,
  rawStages: unknown,
  rejections: Rejection[],
): {
  readonly execution: ResolvedAutomationConfig["execution"];
  readonly stages: Readonly<Record<string, StagePolicyEntry>>;
  readonly explicitStages: Readonly<Record<string, StagePolicyEntry>>;
} {
  const dExec = DEFAULT_AUTOMATION_CONFIG.execution;
  const executionStages: Record<string, StageExecutionConfig> = { ...DEFAULT_STAGE_ROUTING };
  const explicitExecStages = new Set<string>();
  let execFields: ParsedExecutionFields = {
    catalogRef: dExec.catalogRef,
    blockedCapabilityTiers: dExec.blockedCapabilityTiers,
    defaultHarness: dExec.defaultHarness,
    harnesses: dExec.harnesses,
    promptOverrides: {},
  };

  if (rawExec !== undefined) {
    if (isPlainObject(rawExec)) {
      execFields = parseExecutionObject(rawExec, executionStages, explicitExecStages, rejections);
    } else {
      rejections.push({ path: "execution", message: "Expected object", code: "invalid-object" });
    }
  }

  const policyStages: Record<string, StagePolicyEntry> = { ...DEFAULT_AUTOMATION_CONFIG.stages };
  const explicitPolicyStages: Record<string, StagePolicyEntry> = {};
  for (const [id, execCfg] of Object.entries(executionStages)) {
    const cid = normalizeStageKey(id);
    const entry = buildPolicyEntry(
      policyStages[cid] ?? { enabled: true },
      execCfg,
      explicitExecStages.has(cid),
    );
    policyStages[cid] = entry;
    if (explicitExecStages.has(cid)) explicitPolicyStages[cid] = entry;
  }

  applyTopLevelStages(rawStages, executionStages, policyStages, explicitPolicyStages, rejections);

  return {
    execution: { ...execFields, stages: executionStages },
    stages: policyStages,
    explicitStages: explicitPolicyStages,
  };
}

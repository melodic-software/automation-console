import { EFFORT_ESCALATION, HARNESS_SET, normalizeCapabilityTier, } from "./catalog.js";
import { DEFAULT_AUTOMATION_CONFIG, DEFAULT_STAGE_ROUTING, } from "./defaults.js";
import { parseArchitectureStageConfig, parseMutationTestingConfig, parseStageIncrementalConfig, pickStageExtensionPolicyFields, } from "./extension-stage-parsers.js";
import { parseSemanticClassifierConfig } from "./policy-cascade-parsers.js";
import { validateStageEscalation, validateStageModel, } from "./routing-policy.js";
import { acceptedStageEntries, buildCanonicalExecutionStages, mergeStageMode, normalizeStageKey, resolveStageEnabledAndMode, } from "./stage-normalization.js";
import { isPlainObject, readOptionalBoolean, readOptionalEnum, readOptionalPositiveInt, readOptionalString, readOptionalStringArray, } from "./validators.js";
const EFFORT_SET = new Set(EFFORT_ESCALATION);
const STAGE_MODES = new Set([
    "off",
    "advisory",
    "enforcing",
    "deterministic",
    "tiered",
    "llm",
]);
function parseStageMode(raw, path, rejections) {
    if (typeof raw !== "string") {
        return undefined;
    }
    if (STAGE_MODES.has(raw)) {
        return raw;
    }
    rejections.push({
        path,
        message: `Invalid stage mode "${raw}"`,
        code: "invalid-enum",
    });
    return undefined;
}
function parseStageProfile(raw, fallbackTier, path, rejections) {
    if (raw === undefined && fallbackTier === undefined) {
        return undefined;
    }
    const obj = isPlainObject(raw) ? raw : {};
    const tierRaw = readOptionalString(obj, "capabilityTier", path, rejections) ?? fallbackTier;
    let capabilityTier;
    if (tierRaw !== undefined) {
        capabilityTier = normalizeCapabilityTier(tierRaw);
        if (capabilityTier === undefined) {
            rejections.push({
                path: `${path}.capabilityTier`,
                message: "Invalid capability tier",
                code: "invalid-enum",
            });
        }
    }
    const workload = readOptionalString(obj, "workload", path, rejections);
    return {
        ...(capabilityTier === undefined ? {} : { capabilityTier }),
        ...(workload === undefined ? {} : { workload }),
    };
}
export function parseSingleExecutionStage(stageId, rawStage, base, rejections) {
    const path = `stages.${stageId}`;
    if (!isPlainObject(rawStage)) {
        rejections.push({
            path,
            message: "Expected stage object",
            code: "invalid-object",
        });
        return base;
    }
    const { enabled, mode } = resolveStageEnabledAndMode({
        rawStage,
        base,
        path,
        parseMode: parseStageMode,
        rejections,
    });
    const legacyTierRaw = readOptionalString(rawStage, "tier", path, rejections);
    const legacyTier = legacyTierRaw === undefined
        ? undefined
        : normalizeCapabilityTier(legacyTierRaw);
    if (legacyTierRaw !== undefined && legacyTier === undefined) {
        rejections.push({
            path: `${path}.tier`,
            message: "Invalid tier",
            code: "invalid-enum",
        });
    }
    const profile = parseStageProfile(rawStage.profile, legacyTier ?? base.profile?.capabilityTier, `${path}.profile`, rejections) ?? base.profile;
    const effort = readOptionalEnum(rawStage, "effort", path, { allowed: EFFORT_SET, message: "Invalid effort" }, rejections) ?? base.effort;
    const escalationEffort = readOptionalEnum(rawStage, "escalationEffort", path, { allowed: EFFORT_SET, message: "Invalid escalationEffort" }, rejections) ?? base.escalationEffort;
    const provider = readOptionalString(rawStage, "provider", path, rejections) ?? base.provider;
    const command = readOptionalStringArray(rawStage, "command", path, rejections) ??
        base.command;
    const prompt = readOptionalString(rawStage, "prompt", path, rejections) ?? base.prompt;
    const model = readOptionalString(rawStage, "model", path, rejections) ?? base.model;
    const maxTurns = readOptionalPositiveInt(rawStage, "maxTurns", path, rejections, 1) ??
        base.maxTurns;
    const harness = readOptionalEnum(rawStage, "harness", path, { allowed: HARNESS_SET, message: "Unknown harness" }, rejections) ?? base.harness;
    const skipPaths = readOptionalStringArray(rawStage, "skipPaths", path, rejections) ??
        base.skipPaths;
    const escalateOn = readOptionalStringArray(rawStage, "escalateOn", path, rejections) ??
        base.escalateOn;
    const prePushSimplify = readOptionalBoolean(rawStage, "prePushSimplify", path, rejections) ??
        base.prePushSimplify;
    const incremental = parseStageIncrementalConfig(rawStage.incremental, path, rejections, base.incremental);
    const semanticClassifier = parseSemanticClassifierConfig(rawStage.semanticClassifier, path, rejections, base.semanticClassifier);
    const mutationExt = parseMutationTestingConfig(rawStage, path, rejections, base);
    const archExt = parseArchitectureStageConfig(rawStage, path, rejections, base);
    return {
        ...(enabled === undefined ? {} : { enabled }),
        ...(harness === undefined ? {} : { harness }),
        ...(provider === undefined ? {} : { provider }),
        ...(profile === undefined ? {} : { profile }),
        ...(command === undefined ? {} : { command }),
        ...(model === undefined ? {} : { model }),
        ...(effort === undefined ? {} : { effort }),
        ...(escalationEffort === undefined ? {} : { escalationEffort }),
        ...(maxTurns === undefined ? {} : { maxTurns }),
        ...(prompt === undefined ? {} : { prompt }),
        ...(base.schema === undefined ? {} : { schema: base.schema }),
        ...(mode === undefined ? {} : { mode }),
        ...(escalateOn === undefined ? {} : { escalateOn }),
        ...(skipPaths === undefined ? {} : { skipPaths }),
        ...(incremental === undefined ? {} : { incremental }),
        ...(semanticClassifier === undefined ? {} : { semanticClassifier }),
        ...(prePushSimplify === undefined ? {} : { prePushSimplify }),
        ...mutationExt,
        ...archExt,
    };
}
function mergePolicyFromExecution(prevPolicy, execConfig) {
    const nextMode = mergeStageMode(execConfig.enabled, execConfig.mode, prevPolicy.mode);
    return {
        enabled: execConfig.enabled ?? prevPolicy.enabled,
        ...(nextMode === undefined ? {} : { mode: nextMode }),
        ...pickStageExtensionPolicyFields(execConfig, prevPolicy),
    };
}
export function parseStageConfigurations(rawStages, switches, rejections, baseExecutionStages = DEFAULT_STAGE_ROUTING) {
    const policyStages = {
        ...DEFAULT_AUTOMATION_CONFIG.stages,
    };
    const executionStages = buildCanonicalExecutionStages(baseExecutionStages);
    for (const [stageId, execConfig] of Object.entries(baseExecutionStages)) {
        const canonicalId = normalizeStageKey(stageId);
        const prevPolicy = policyStages[canonicalId] ?? { enabled: true };
        policyStages[canonicalId] = mergePolicyFromExecution(prevPolicy, execConfig);
    }
    const overrides = rawStages === undefined ? {} : rawStages;
    if (!isPlainObject(overrides)) {
        rejections.push({
            path: "stages",
            message: "Expected stages map object",
            code: "invalid-object",
        });
        return { policyStages, executionStages };
    }
    const overridden = new Set();
    for (const [stageId, rawStage] of acceptedStageEntries(overrides, "stages", rejections)) {
        const canonicalId = normalizeStageKey(stageId);
        overridden.add(canonicalId);
        const baseExec = executionStages[canonicalId] ?? {};
        const parsedExec = parseSingleExecutionStage(stageId, rawStage, baseExec, rejections);
        validateStageModel(canonicalId, parsedExec, switches, rejections);
        validateStageEscalation(canonicalId, parsedExec, rejections);
        executionStages[canonicalId] = parsedExec;
        const prevPolicy = policyStages[canonicalId] ?? { enabled: true };
        policyStages[canonicalId] = mergePolicyFromExecution(prevPolicy, parsedExec);
    }
    for (const [stageId, execConfig] of Object.entries(baseExecutionStages)) {
        const canonicalId = normalizeStageKey(stageId);
        if (!overridden.has(canonicalId)) {
            validateStageModel(canonicalId, execConfig, switches, rejections);
            validateStageEscalation(canonicalId, execConfig, rejections);
        }
    }
    return { policyStages, executionStages };
}

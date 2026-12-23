import { WORK_TYPES } from "../kernel/index.js";
import { EFFORT_ESCALATION, HARNESS_SET, higherEffort, normalizeCapabilityTier, } from "./catalog.js";
import { DEFAULT_AUTOMATION_CONFIG, DEFAULT_STAGE_ROUTING, } from "./defaults.js";
import { parseArchitectureStageConfig, parseMutationTestingConfig, parseStageIncrementalConfig, pickStageExtensionPolicyFields, } from "./extension-stage-parsers.js";
import { parseSemanticClassifierConfig } from "./policy-cascade-parsers.js";
import { validateStageEscalation } from "./routing-policy.js";
import { acceptedStageEntries, buildCanonicalExecutionStages, mergeStageMode, normalizeStageKey, resolveStageEnabledAndMode, } from "./stage-normalization.js";
import { DEFAULT_THEN_APPLIES, isPlainObject, readObject, readOptionalBoolean, readOptionalEnum, readOptionalEnumValue, readOptionalPositiveInt, readOptionalString, readOptionalStringArray, } from "./validators.js";
const SPEC_VERIFY_MODES = [
    "off",
    "advisory",
    "enforcing",
];
const STAGE_MODES = [
    ...SPEC_VERIFY_MODES,
    "deterministic",
    "tiered",
    "llm",
];
const WORK_TYPE_SPEC = {
    allowed: WORK_TYPES,
    label: "work type",
    notAFix: DEFAULT_THEN_APPLIES,
};
const EFFORT_SPEC = {
    allowed: EFFORT_ESCALATION,
    label: "effort",
    notAFix: DEFAULT_THEN_APPLIES,
};
function parseStageProfile(raw, base, legacyTier, path, rejections) {
    if (raw === undefined && legacyTier === undefined) {
        return base;
    }
    const obj = raw === undefined ? {} : readObject(raw, path, "profile", rejections);
    if (obj === undefined) {
        return base;
    }
    const tierRaw = readOptionalString(obj, "capabilityTier", path, rejections);
    const capabilityTier = tierRaw === undefined ? legacyTier : normalizeCapabilityTier(tierRaw);
    if (tierRaw !== undefined && capabilityTier === undefined) {
        rejections.push({
            path: `${path}.capabilityTier`,
            message: "Invalid capability tier",
            code: "invalid-enum",
        });
    }
    const workType = readOptionalEnumValue(obj.workType, `${path}.workType`, WORK_TYPE_SPEC, rejections);
    const workload = readOptionalString(obj, "workload", path, rejections);
    return {
        ...base,
        ...(workType === undefined ? {} : { workType }),
        ...(capabilityTier === undefined ? {} : { capabilityTier }),
        ...(workload === undefined ? {} : { workload }),
    };
}
export function parseSingleExecutionStage(mapPath, stageId, rawStage, base, rejections) {
    const path = `${mapPath}.${stageId}`;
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
        allowedModes: normalizeStageKey(stageId) === "spec-verify"
            ? SPEC_VERIFY_MODES
            : STAGE_MODES,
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
    const profile = parseStageProfile(rawStage.profile, base.profile, legacyTier, `${path}.profile`, rejections);
    const effort = readOptionalEnumValue(rawStage.effort, `${path}.effort`, EFFORT_SPEC, rejections) ?? base.effort;
    const escalationEffort = higherEffort(readOptionalEnumValue(rawStage.escalationEffort, `${path}.escalationEffort`, EFFORT_SPEC, rejections) ?? base.escalationEffort, effort);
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
export function parseStageConfigurations(rawStages, rejections, baseExecutionStages = DEFAULT_STAGE_ROUTING) {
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
        const parsedExec = parseSingleExecutionStage("stages", stageId, rawStage, baseExec, rejections);
        validateStageEscalation(canonicalId, parsedExec, rejections);
        executionStages[canonicalId] = parsedExec;
        const prevPolicy = policyStages[canonicalId] ?? { enabled: true };
        policyStages[canonicalId] = mergePolicyFromExecution(prevPolicy, parsedExec);
    }
    for (const [stageId, execConfig] of Object.entries(baseExecutionStages)) {
        const canonicalId = normalizeStageKey(stageId);
        if (!overridden.has(canonicalId)) {
            validateStageEscalation(canonicalId, execConfig, rejections);
        }
    }
    return { policyStages, executionStages };
}

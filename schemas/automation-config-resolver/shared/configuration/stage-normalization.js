import { DEFAULT_STAGE_ROUTING } from "./defaults.js";
import { readOptionalBoolean } from "./validators.js";
const STAGE_KEY_ALIASES = Object.freeze({
    specVerify: "spec-verify",
    mutationTesting: "mutation-testing",
    scanArchitecture: "architecture-scanning",
    mergeRisk: "merge-risk",
    mergeRiskClassifier: "merge-risk-classifier",
});
export function normalizeStageKey(stageId) {
    return Object.hasOwn(STAGE_KEY_ALIASES, stageId)
        ? (STAGE_KEY_ALIASES[stageId] ?? stageId)
        : stageId;
}
export function buildCanonicalExecutionStages(baseExecutionStages) {
    const executionStages = {};
    for (const [stageId, execConfig] of Object.entries(DEFAULT_STAGE_ROUTING)) {
        const canonicalId = normalizeStageKey(stageId);
        if (canonicalId === stageId || executionStages[canonicalId] === undefined) {
            executionStages[canonicalId] = execConfig;
        }
    }
    for (const [stageId, execConfig] of Object.entries(baseExecutionStages)) {
        const canonicalId = normalizeStageKey(stageId);
        executionStages[canonicalId] = {
            ...(executionStages[canonicalId] ?? {}),
            ...execConfig,
        };
    }
    return executionStages;
}
export function mergeStageMode(enabled, mode, inherited) {
    const clearsInheritedOff = Boolean(enabled) && mode === undefined && inherited === "off";
    return clearsInheritedOff ? undefined : (mode ?? inherited);
}
export function resolveStageEnabledAndMode(params) {
    const explicitEnabled = readOptionalBoolean(params.rawStage, "enabled", params.path, params.rejections);
    const explicitMode = params.parseMode(params.rawStage.mode, `${params.path}.mode`, params.rejections);
    let enabled = params.base.enabled;
    if (explicitEnabled !== undefined) {
        enabled = explicitEnabled;
    }
    else if (explicitMode === "off") {
        enabled = false;
    }
    else if (explicitMode !== undefined && params.base.mode === "off") {
        enabled = true;
    }
    const mode = mergeStageMode(explicitEnabled, explicitMode, params.base.mode);
    return { enabled, mode };
}

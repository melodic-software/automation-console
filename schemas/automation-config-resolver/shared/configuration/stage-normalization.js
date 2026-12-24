import { compareCodeUnits, STAGE_IDS } from "../kernel/index.js";
import { closestName } from "./closest-name.js";
import { DEFAULT_STAGE_ROUTING } from "./defaults.js";
import { DEFAULT_THEN_APPLIES, readOptionalBoolean, readOptionalEnumValue, unknownKeyMessage, } from "./validators.js";
const STAGE_KEY_ALIASES = Object.freeze({
    specVerify: "spec-verify",
    mutationTesting: "mutation-testing",
    scanArchitecture: "architecture-scanning",
    mergeRisk: "merge-risk",
    mergeRiskClassifier: "merge-risk-classifier",
});
export const ACCEPTED_STAGE_NAMES = new Set([
    ...STAGE_IDS,
    ...Object.keys(DEFAULT_STAGE_ROUTING),
    ...Object.keys(STAGE_KEY_ALIASES),
]);
const CANONICAL_STAGE_NAMES = [...ACCEPTED_STAGE_NAMES]
    .filter((name) => normalizeStageKey(name) === name)
    .sort(compareCodeUnits);
function stageNameHint(name) {
    const closest = closestName(name, CANONICAL_STAGE_NAMES);
    return closest === undefined
        ? `accepted names: ${CANONICAL_STAGE_NAMES.join(", ")}`
        : `closest accepted name: "${closest}"`;
}
export function acceptedStageEntries(stageMap, path, rejections) {
    return Object.entries(stageMap).filter(([name]) => {
        if (ACCEPTED_STAGE_NAMES.has(name))
            return true;
        rejections.push({
            path: `${path}.${name}`,
            message: unknownKeyMessage("stage", name, stageNameHint(name)),
            code: "unknown-property",
        });
        return false;
    });
}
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
    const explicitMode = readOptionalEnumValue(params.rawStage.mode, `${params.path}.mode`, {
        allowed: params.allowedModes,
        label: "stage mode",
        notAFix: DEFAULT_THEN_APPLIES,
    }, params.rejections);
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

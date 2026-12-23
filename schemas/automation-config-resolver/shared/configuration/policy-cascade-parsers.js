import { isPlainObject, readOptionalBoolean, readOptionalString, readOptionalStringArray, rejectUnknownKeys, } from "./validators.js";
const POLICY_CASCADE_KNOWN_KEYS = new Set([
    "enabled",
    "orgDefaultsPath",
    "repoPolicyPath",
    "fallbackThreatModelPath",
    "nestedFilename",
    "failClosedOnSelfEdit",
    "breakGlassLabels",
]);
const SEMANTIC_CLASSIFIER_KNOWN_KEYS = new Set([
    "enabled",
    "mode",
    "confidenceThreshold",
    "allowScopeDeltaCarryForward",
]);
const SEMANTIC_CLASSIFIER_MODES = new Set([
    "off",
    "advisory",
    "enforcing",
]);
export const DEFAULT_POLICY_CASCADE_CONFIG = Object.freeze({
    enabled: true,
    orgDefaultsPath: "standards/review/policy-defaults.md",
    repoPolicyPath: "docs/review/policy.md",
    fallbackThreatModelPath: "docs/review/owner-threat-model.md",
    nestedFilename: "REVIEW-POLICY.md",
    failClosedOnSelfEdit: true,
    breakGlassLabels: Object.freeze(["break-glass", "auto-revert"]),
});
export const DEFAULT_SEMANTIC_CLASSIFIER_CONFIG = Object.freeze({
    enabled: true,
    mode: "advisory",
    confidenceThreshold: 0.7,
    allowScopeDeltaCarryForward: true,
});
function readOptionalUnitInterval(raw, key, pathPrefix, rejections) {
    const value = raw[key];
    if (value === undefined)
        return undefined;
    if (typeof value !== "number" ||
        !Number.isFinite(value) ||
        value < 0 ||
        value > 1) {
        rejections.push({
            path: `${pathPrefix}.${key}`,
            message: `${key} must be a finite number between 0 and 1`,
            code: "out-of-range",
        });
        return undefined;
    }
    return value;
}
export function parsePolicyCascadeConfig(raw, rejections) {
    if (raw === undefined) {
        return DEFAULT_POLICY_CASCADE_CONFIG;
    }
    if (!isPlainObject(raw)) {
        rejections.push({
            path: "policyCascade",
            message: "Expected policyCascade configuration object",
            code: "invalid-object",
        });
        return DEFAULT_POLICY_CASCADE_CONFIG;
    }
    rejectUnknownKeys(raw, POLICY_CASCADE_KNOWN_KEYS, "policyCascade", rejections);
    return Object.freeze({
        enabled: readOptionalBoolean(raw, "enabled", "policyCascade", rejections) ??
            DEFAULT_POLICY_CASCADE_CONFIG.enabled,
        orgDefaultsPath: readOptionalString(raw, "orgDefaultsPath", "policyCascade", rejections) ??
            DEFAULT_POLICY_CASCADE_CONFIG.orgDefaultsPath,
        repoPolicyPath: readOptionalString(raw, "repoPolicyPath", "policyCascade", rejections) ??
            DEFAULT_POLICY_CASCADE_CONFIG.repoPolicyPath,
        fallbackThreatModelPath: readOptionalString(raw, "fallbackThreatModelPath", "policyCascade", rejections) ?? DEFAULT_POLICY_CASCADE_CONFIG.fallbackThreatModelPath,
        nestedFilename: readOptionalString(raw, "nestedFilename", "policyCascade", rejections) ??
            DEFAULT_POLICY_CASCADE_CONFIG.nestedFilename,
        failClosedOnSelfEdit: readOptionalBoolean(raw, "failClosedOnSelfEdit", "policyCascade", rejections) ?? DEFAULT_POLICY_CASCADE_CONFIG.failClosedOnSelfEdit,
        breakGlassLabels: Object.freeze(readOptionalStringArray(raw, "breakGlassLabels", "policyCascade", rejections) ?? [...DEFAULT_POLICY_CASCADE_CONFIG.breakGlassLabels]),
    });
}
export function parseSemanticClassifierConfig(raw, pathPrefix, rejections, base) {
    if (raw === undefined)
        return base;
    const scPath = `${pathPrefix}.semanticClassifier`;
    if (!isPlainObject(raw)) {
        rejections.push({
            path: scPath,
            message: "Expected semanticClassifier configuration object",
            code: "invalid-object",
        });
        return base;
    }
    rejectUnknownKeys(raw, SEMANTIC_CLASSIFIER_KNOWN_KEYS, scPath, rejections);
    const fallback = base ?? DEFAULT_SEMANTIC_CLASSIFIER_CONFIG;
    const rawMode = readOptionalString(raw, "mode", scPath, rejections);
    let mode = fallback.mode;
    if (rawMode !== undefined) {
        if (SEMANTIC_CLASSIFIER_MODES.has(rawMode)) {
            mode = rawMode;
        }
        else {
            rejections.push({
                path: `${scPath}.mode`,
                message: `Invalid semanticClassifier mode "${rawMode}"`,
                code: "invalid-enum",
            });
        }
    }
    const explicitEnabled = readOptionalBoolean(raw, "enabled", scPath, rejections);
    const enabled = explicitEnabled !== undefined
        ? explicitEnabled
        : mode === "off"
            ? false
            : fallback.enabled;
    return Object.freeze({
        enabled,
        mode: enabled ? mode : "off",
        confidenceThreshold: readOptionalUnitInterval(raw, "confidenceThreshold", scPath, rejections) ?? fallback.confidenceThreshold,
        allowScopeDeltaCarryForward: readOptionalBoolean(raw, "allowScopeDeltaCarryForward", scPath, rejections) ?? fallback.allowScopeDeltaCarryForward,
    });
}
export function resolveSemanticClassifierConfig(config) {
    return (config.execution.stages["merge-risk"]?.semanticClassifier ??
        config.stages["merge-risk"]?.semanticClassifier);
}

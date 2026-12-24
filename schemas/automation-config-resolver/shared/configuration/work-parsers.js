import { DEFAULT_AUTOMATION_CONFIG } from "./defaults.js";
import { isPlainObject, readObject, readOptionalBoolean, readShapedText, rejectUnknownKeys, } from "./validators.js";
const INVESTIGATION_KEYS = new Set([
    "enabled",
    "branchPrefix",
]);
const BRANCH_PREFIX = {
    pattern: /^[a-z0-9][a-z0-9/_-]{0,63}$/u,
    description: 'a branch prefix of at most 64 lower-case letters, digits, "/", "_" and "-" that starts with a letter or digit',
};
const IMPLEMENTATION_KEYS = new Set([
    "inlineRefine",
]);
const INLINE_REFINE_KEYS = new Set([
    "enabled",
]);
export function parseInvestigationConfig(raw, rejections) {
    const defaults = DEFAULT_AUTOMATION_CONFIG.investigation;
    if (raw === undefined) {
        return defaults;
    }
    if (!isPlainObject(raw)) {
        rejections.push({
            path: "investigation",
            message: "Expected investigation to be an object",
            code: "invalid-object",
        });
        return defaults;
    }
    rejectUnknownKeys(raw, INVESTIGATION_KEYS, "investigation", rejections, "investigation property");
    return {
        enabled: readOptionalBoolean(raw, "enabled", "investigation", rejections) ?? defaults.enabled,
        branchPrefix: readShapedText(raw.branchPrefix, "investigation.branchPrefix", BRANCH_PREFIX, rejections) ??
            defaults.branchPrefix,
    };
}
export function parseImplementationConfig(raw, rejections) {
    const defaults = DEFAULT_AUTOMATION_CONFIG.implementation;
    if (raw === undefined) {
        return defaults;
    }
    const implementation = readObject(raw, "implementation", "implementation", rejections);
    if (implementation === undefined) {
        return defaults;
    }
    rejectUnknownKeys(implementation, IMPLEMENTATION_KEYS, "implementation", rejections, "implementation property");
    if (implementation.inlineRefine === undefined) {
        return defaults;
    }
    const inlineRefine = readObject(implementation.inlineRefine, "implementation.inlineRefine", "inlineRefine", rejections);
    if (inlineRefine === undefined) {
        return defaults;
    }
    rejectUnknownKeys(inlineRefine, INLINE_REFINE_KEYS, "implementation.inlineRefine", rejections, "inlineRefine property");
    return {
        inlineRefine: {
            enabled: readOptionalBoolean(inlineRefine, "enabled", "implementation.inlineRefine", rejections) ??
                defaults.inlineRefine.enabled,
        },
    };
}

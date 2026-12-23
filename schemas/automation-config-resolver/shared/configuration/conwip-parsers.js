import { DEFAULT_AUTOMATION_CONFIG } from "./defaults.js";
import { isPlainObject, readOptionalPositiveInt, readOptionalString, } from "./validators.js";
export function parseConwipWatermarks(raw, base, rejections) {
    if (raw === undefined) {
        return base;
    }
    if (!isPlainObject(raw)) {
        rejections.push({
            path: "conwip",
            message: "Expected conwip section to be an object",
            code: "invalid-object",
        });
        return base;
    }
    const highWater = readOptionalPositiveInt(raw, "maxOpenWorkPullRequests", "conwip", rejections, 1) ??
        readOptionalPositiveInt(raw, "highWater", "conwip", rejections, 1) ??
        base.highWater;
    const lowWater = readOptionalPositiveInt(raw, "lowWater", "conwip", rejections, 0) ??
        Math.min(base.lowWater, highWater);
    return {
        ...base,
        lowWater,
        highWater,
    };
}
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
    return {
        enabled: typeof raw.enabled === "boolean" ? raw.enabled : defaults.enabled,
        branchPrefix: readOptionalString(raw, "branchPrefix", "investigation", rejections) ??
            defaults.branchPrefix,
    };
}

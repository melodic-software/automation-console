import { DEFAULT_AUTOMATION_CONFIG } from "./defaults.js";
import { isPlainObject, readOptionalBoolean, readOptionalInteger, readOptionalStringArray, rejectUnknownKeys, } from "./validators.js";
const WORK_ADMISSION_KEYS = new Set([
    "enabled",
    "lowWater",
    "highWater",
    "bypassTags",
    "scopeMemoryPaths",
]);
export function parseAdmissionConfig(raw, rejections) {
    const defaults = DEFAULT_AUTOMATION_CONFIG.workAdmission;
    if (raw === undefined) {
        return defaults;
    }
    if (!isPlainObject(raw)) {
        rejections.push({
            path: "workAdmission",
            message: "Expected workAdmission section to be an object",
            code: "invalid-object",
        });
        return defaults;
    }
    rejectUnknownKeys(raw, WORK_ADMISSION_KEYS, "workAdmission", rejections, "workAdmission property");
    const lowWater = readOptionalInteger(raw, "lowWater", "workAdmission", rejections, { min: 0, max: 500 }) ??
        defaults.lowWater;
    const highWater = readOptionalInteger(raw, "highWater", "workAdmission", rejections, { min: 1, max: 1000 }) ??
        defaults.highWater;
    if (highWater < lowWater) {
        rejections.push({
            path: "workAdmission.highWater",
            message: `highWater (${highWater}) cannot be lower than lowWater (${lowWater})`,
            code: "invalid-watermarks",
        });
    }
    return {
        enabled: readOptionalBoolean(raw, "enabled", "workAdmission", rejections) ?? defaults.enabled,
        lowWater,
        highWater,
        bypassTags: readOptionalStringArray(raw, "bypassTags", "workAdmission", rejections) ??
            defaults.bypassTags,
        scopeMemoryPaths: readOptionalStringArray(raw, "scopeMemoryPaths", "workAdmission", rejections) ??
            defaults.scopeMemoryPaths,
    };
}

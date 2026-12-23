import { ALLOWED_EFFECTS } from "../kernel/index.js";
import { DEFAULT_AUTOMATION_CONFIG } from "./defaults.js";
import { isPlainObject, readEnumValue, readObject, readOptionalBoolean, rejectUnknownKeys, } from "./validators.js";
const CAPABILITY_KEYS = new Set([
    "enabled",
    "allowedEffects",
    "activities",
]);
const CAPABILITY_ACTIVITY_KEYS = new Set([
    "enabled",
    "effect",
]);
const EFFECT_SPEC = {
    allowed: ALLOWED_EFFECTS,
    label: "effect",
    notAFix: "naming a wider effect than the work needs",
};
function parseAllowedEffects(raw, path, rejections) {
    if (raw === undefined) {
        return undefined;
    }
    if (!Array.isArray(raw) ||
        raw.length === 0 ||
        new Set(raw).size !== raw.length) {
        rejections.push({
            path,
            message: `Expected a non-empty list of distinct effects. Fix: use ${ALLOWED_EFFECTS.join(", ")}; to permit none, replace it with "enabled": false. Not a fix: only deleting it, which permits every effect`,
            code: "invalid-array",
        });
        return undefined;
    }
    return raw.flatMap((effect, index) => readEnumValue(effect, `${path}[${index}]`, EFFECT_SPEC, rejections) ?? []);
}
function parseActivity(raw, path, rejections) {
    const activity = readObject(raw, path, "activity", rejections);
    if (activity === undefined) {
        return undefined;
    }
    rejectUnknownKeys(activity, CAPABILITY_ACTIVITY_KEYS, path, rejections, "activity property");
    const enabled = readOptionalBoolean(activity, "enabled", path, rejections);
    const effect = readEnumValue(activity.effect, `${path}.effect`, EFFECT_SPEC, rejections);
    return effect === undefined
        ? undefined
        : { ...(enabled === undefined ? {} : { enabled }), effect };
}
function parseActivities(raw, path, rejections) {
    if (raw === undefined) {
        return undefined;
    }
    const activities = readObject(raw, path, "activities", rejections);
    if (activities === undefined) {
        return undefined;
    }
    return Object.fromEntries(Object.entries(activities).flatMap(([name, entry]) => {
        const activity = parseActivity(entry, `${path}.${name}`, rejections);
        return activity === undefined ? [] : [[name, activity]];
    }));
}
export function parseCapabilitiesConfig(raw, rejections) {
    if (raw === undefined) {
        return DEFAULT_AUTOMATION_CONFIG.capabilities;
    }
    if (!isPlainObject(raw)) {
        rejections.push({
            path: "capabilities",
            message: "Expected capabilities to be an object",
            code: "invalid-object",
        });
        return DEFAULT_AUTOMATION_CONFIG.capabilities;
    }
    const capabilities = [];
    for (const [id, entry] of Object.entries(raw)) {
        const path = `capabilities.${id}`;
        if (!isPlainObject(entry)) {
            rejections.push({
                path,
                message: "Expected capability to be an object",
                code: "invalid-object",
            });
            continue;
        }
        rejectUnknownKeys(entry, CAPABILITY_KEYS, path, rejections, "capability property");
        const enabled = readOptionalBoolean(entry, "enabled", path, rejections);
        const allowedEffects = parseAllowedEffects(entry.allowedEffects, `${path}.allowedEffects`, rejections);
        const activities = parseActivities(entry.activities, `${path}.activities`, rejections);
        capabilities.push([
            id,
            {
                ...(enabled === undefined ? {} : { enabled }),
                ...(allowedEffects === undefined ? {} : { allowedEffects }),
                ...(activities === undefined ? {} : { activities }),
            },
        ]);
    }
    return Object.fromEntries(capabilities);
}

import { ALLOWED_EFFECTS, isValidAllowedPrefetchHost, MAX_ALLOWED_PREFETCH_HOSTS, } from "../kernel/index.js";
import { DEFAULT_AUTOMATION_CONFIG } from "./defaults.js";
import { rejectRepeatedItem } from "./list-readers.js";
import { acceptsObject, DEFAULT_THEN_APPLIES, readEnumValue, readObject, readOptionalBoolean, rejectFound, rejectUnknownKeys, } from "./validators.js";
const CAPABILITY_KEY_LIST = [
    "enabled",
    "allowedEffects",
    "activities",
];
const CAPABILITY_KEYS = new Set(CAPABILITY_KEY_LIST);
const AD_HOC_AGENT_CAPABILITY_KEYS = new Set([
    ...CAPABILITY_KEY_LIST,
    "allowedPrefetchHosts",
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
    if (!Array.isArray(raw) || raw.length === 0 || new Set(raw).size !== raw.length) {
        return rejectFound(raw, path, {
            expected: "a non-empty list of distinct effects",
            fix: `use ${ALLOWED_EFFECTS.join(", ")}; to permit none, replace it with "enabled": false`,
            notAFix: "only deleting it, which permits every effect",
            code: "invalid-array",
        }, rejections);
    }
    return raw.flatMap((effect, index) => readEnumValue(effect, `${path}[${index}]`, EFFECT_SPEC, rejections) ?? []);
}
function parseAllowedPrefetchHostsConfig(raw, path, rejections) {
    if (raw === undefined) {
        return undefined;
    }
    if (!Array.isArray(raw)) {
        return rejectFound(raw, path, {
            expected: `a list of up to ${MAX_ALLOWED_PREFETCH_HOSTS} distinct lowercase HTTPS hostnames`,
            fix: 'write public lowercase hostnames such as ["docs.example.com"] in square brackets, or delete the setting',
            notAFix: DEFAULT_THEN_APPLIES,
            code: "invalid-array",
        }, rejections);
    }
    if (raw.length > MAX_ALLOWED_PREFETCH_HOSTS) {
        return rejectFound(raw, path, {
            expected: `at most ${MAX_ALLOWED_PREFETCH_HOSTS} distinct lowercase HTTPS hostnames`,
            fix: `keep at most ${MAX_ALLOWED_PREFETCH_HOSTS} entries`,
            notAFix: DEFAULT_THEN_APPLIES,
            code: "invalid-array",
        }, rejections);
    }
    if (rejectRepeatedItem(raw, path, rejections)) {
        return undefined;
    }
    const hosts = [];
    for (const [index, entry] of raw.entries()) {
        if (isValidAllowedPrefetchHost(entry)) {
            hosts.push(entry);
        }
        else {
            rejectFound(entry, `${path}[${index}]`, {
                expected: "a lowercase HTTPS hostname without scheme, port, path, wildcard, IP literal, or internal suffix",
                fix: 'write a public lowercase FQDN such as "docs.example.com"',
                notAFix: "using wildcards, IP addresses, localhost, or internal domains",
                code: "invalid-string",
            }, rejections);
        }
    }
    return hosts;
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
function parseSingleCapability(id, entry, rejections) {
    const path = `capabilities.${id}`;
    if (!acceptsObject(entry, path, "capability", rejections))
        return undefined;
    const allowedKeys = id === "ad-hoc-agent" ? AD_HOC_AGENT_CAPABILITY_KEYS : CAPABILITY_KEYS;
    rejectUnknownKeys(entry, allowedKeys, path, rejections, "capability property");
    const enabled = readOptionalBoolean(entry, "enabled", path, rejections);
    const allowedEffects = parseAllowedEffects(entry.allowedEffects, `${path}.allowedEffects`, rejections);
    const activities = parseActivities(entry.activities, `${path}.activities`, rejections);
    const allowedPrefetchHosts = id === "ad-hoc-agent"
        ? parseAllowedPrefetchHostsConfig(entry.allowedPrefetchHosts, `${path}.allowedPrefetchHosts`, rejections)
        : undefined;
    return {
        ...(enabled === undefined ? {} : { enabled }),
        ...(allowedEffects === undefined ? {} : { allowedEffects }),
        ...(activities === undefined ? {} : { activities }),
        ...(allowedPrefetchHosts === undefined ? {} : { allowedPrefetchHosts }),
    };
}
export function parseCapabilitiesConfig(raw, rejections) {
    if (raw === undefined) {
        return DEFAULT_AUTOMATION_CONFIG.capabilities;
    }
    if (!acceptsObject(raw, "capabilities", "capabilities", rejections))
        return DEFAULT_AUTOMATION_CONFIG.capabilities;
    const capabilities = [];
    for (const [id, entry] of Object.entries(raw)) {
        const parsed = parseSingleCapability(id, entry, rejections);
        if (parsed !== undefined)
            capabilities.push([id, parsed]);
    }
    return Object.fromEntries(capabilities);
}

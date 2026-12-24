import { DEFAULT_AUTOMATION_CONFIG } from "./defaults.js";
import { COMMAND_RULES, readOptionalStringArray } from "./list-readers.js";
import { acceptsObject, DEFAULT_THEN_APPLIES, ENTRY_IN_USE, isPlainObject, NON_EMPTY_TEXT, readEnumValue, readOptionalBoolean, readOptionalEnumValue, readOptionalString, readRequiredText, readShapedText, rejectFound, rejectUnknownKeys, } from "./validators.js";
const SECRETS_KEYS = new Set([
    "provider",
    "credentialModes",
    "command",
    "envMapping",
]);
const WORK_TRACKING_KEYS = new Set([
    "provider",
    "statusField",
    "project",
]);
const COMPUTE_KEYS = new Set([
    "agentRunner",
    "controlRunner",
    "tokenBrokerRunner",
    "harnessRunners",
]);
const DEPENDABOT_KEYS = new Set([
    "autoTierEnabled",
    "reviewOnlyDependencies",
    "protectedPathPrefixes",
]);
const RUNNER_LABEL = {
    pattern: /^[a-z0-9][a-z0-9._-]{0,63}$/u,
    description: 'a runner label of at most 64 lower-case letters, digits, ".", "_" and "-" that starts with a letter or digit',
};
const SECRET_PROVIDERS = [
    "oidc-token-broker",
    "vault-exec",
    "custom-command",
    "env",
];
const WORK_TRACKING_PROVIDERS = [
    "github-issues",
    "linear",
    "jira",
    "azure-devops",
    "custom",
];
const AUTH_MODES = [
    "oauth-secret",
    "local-session",
    "metered-api-key",
    "self-hosted-none",
];
const AUTH_MODE_SPEC = {
    allowed: AUTH_MODES,
    label: "credential mode",
    notAFix: ENTRY_IN_USE,
};
export function readStringMap(raw, fallback, path, rejections, shape = NON_EMPTY_TEXT) {
    if (raw === undefined) {
        return fallback;
    }
    if (!isPlainObject(raw)) {
        rejectFound(raw, path, {
            expected: "names with their texts",
            fix: 'write it as {"name": "text"}',
            notAFix: DEFAULT_THEN_APPLIES,
            code: "invalid-object",
        }, rejections);
        return fallback;
    }
    const map = {};
    for (const [key, val] of Object.entries(raw)) {
        const text = readRequiredText(val, `${path}.${key}`, shape, ENTRY_IN_USE, rejections);
        if (text !== undefined)
            map[key] = text;
    }
    return map;
}
export function parseSecretsSeam(raw, rejections) {
    const defaults = DEFAULT_AUTOMATION_CONFIG.secrets;
    if (raw === undefined) {
        return defaults;
    }
    if (!acceptsObject(raw, "secrets", "secrets", rejections))
        return defaults;
    rejectUnknownKeys(raw, SECRETS_KEYS, "secrets", rejections, "secrets property");
    const provider = readOptionalEnumValue(raw.provider, "secrets.provider", { allowed: SECRET_PROVIDERS, label: "secrets provider", notAFix: DEFAULT_THEN_APPLIES }, rejections) ?? defaults.provider;
    const credentialModes = {
        ...defaults.credentialModes,
    };
    const rawModes = raw.credentialModes;
    if (rawModes !== undefined &&
        acceptsObject(rawModes, "secrets.credentialModes", "credentialModes", rejections)) {
        for (const [key, value] of Object.entries(rawModes)) {
            const mode = readEnumValue(value, `secrets.credentialModes.${key}`, AUTH_MODE_SPEC, rejections);
            if (mode !== undefined)
                credentialModes[key] = mode;
        }
    }
    const command = readOptionalStringArray(raw, "command", "secrets", rejections, COMMAND_RULES);
    const envMapping = readStringMap(raw.envMapping, defaults.envMapping, "secrets.envMapping", rejections);
    return {
        provider,
        credentialModes,
        ...(command === undefined ? {} : { command }),
        envMapping,
    };
}
export function parseWorkTrackingSeam(raw, rejections) {
    const defaults = DEFAULT_AUTOMATION_CONFIG.workTracking;
    if (raw === undefined) {
        return defaults;
    }
    if (!acceptsObject(raw, "workTracking", "workTracking", rejections))
        return defaults;
    rejectUnknownKeys(raw, WORK_TRACKING_KEYS, "workTracking", rejections, "workTracking property");
    const provider = readOptionalEnumValue(raw.provider, "workTracking.provider", {
        allowed: WORK_TRACKING_PROVIDERS,
        label: "work tracking provider",
        notAFix: DEFAULT_THEN_APPLIES,
    }, rejections) ?? defaults.provider;
    const statusField = readOptionalString(raw, "statusField", "workTracking", rejections) ?? defaults.statusField;
    const project = readOptionalString(raw, "project", "workTracking", rejections);
    return {
        provider,
        statusField,
        ...(project === undefined ? {} : { project }),
    };
}
export function parseComputeSeam(raw, rejections) {
    const defaults = DEFAULT_AUTOMATION_CONFIG.compute;
    if (raw === undefined) {
        return defaults;
    }
    if (!acceptsObject(raw, "compute", "compute", rejections))
        return defaults;
    rejectUnknownKeys(raw, COMPUTE_KEYS, "compute", rejections, "compute property");
    const readRunner = (key) => readShapedText(raw[key], `compute.${key}`, RUNNER_LABEL, rejections) ?? defaults[key];
    return {
        agentRunner: readRunner("agentRunner"),
        controlRunner: readRunner("controlRunner"),
        tokenBrokerRunner: readRunner("tokenBrokerRunner"),
        harnessRunners: readStringMap(raw.harnessRunners, defaults.harnessRunners, "compute.harnessRunners", rejections, RUNNER_LABEL),
    };
}
export function parseDependabotSection(raw, rejections) {
    const defaults = DEFAULT_AUTOMATION_CONFIG.dependabot;
    if (raw === undefined) {
        return defaults;
    }
    if (!acceptsObject(raw, "dependabot", "dependabot", rejections))
        return defaults;
    rejectUnknownKeys(raw, DEPENDABOT_KEYS, "dependabot", rejections, "dependabot property");
    return {
        autoTierEnabled: readOptionalBoolean(raw, "autoTierEnabled", "dependabot", rejections) ??
            defaults.autoTierEnabled,
        reviewOnlyDependencies: readOptionalStringArray(raw, "reviewOnlyDependencies", "dependabot", rejections) ??
            defaults.reviewOnlyDependencies,
        protectedPathPrefixes: readOptionalStringArray(raw, "protectedPathPrefixes", "dependabot", rejections) ??
            defaults.protectedPathPrefixes,
    };
}

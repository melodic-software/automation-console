import { DEFAULT_AUTOMATION_CONFIG } from "./defaults.js";
import { isPlainObject, readOptionalBoolean, readOptionalEnum, readOptionalString, readOptionalStringArray, } from "./validators.js";
const SECRET_PROVIDERS = new Set([
    "oidc-token-broker",
    "vault-exec",
    "custom-command",
    "env",
]);
const WORK_TRACKING_PROVIDERS = new Set(["github-issues", "linear", "jira", "azure-devops", "custom"]);
const AUTH_MODES = new Set([
    "oauth-secret",
    "local-session",
    "metered-api-key",
    "self-hosted-none",
]);
export function readStringMap(raw, fallback, path, rejections) {
    if (raw === undefined) {
        return fallback;
    }
    if (!isPlainObject(raw)) {
        rejections.push({
            path,
            message: "Expected string map",
            code: "invalid-object",
        });
        return fallback;
    }
    const map = {};
    for (const [key, val] of Object.entries(raw)) {
        if (typeof val === "string") {
            map[key] = val;
        }
        else {
            rejections.push({
                path: `${path}.${key}`,
                message: "Expected string",
                code: "invalid-string",
            });
        }
    }
    return map;
}
export function parseSecretsSeam(raw, rejections) {
    const defaults = DEFAULT_AUTOMATION_CONFIG.secrets;
    if (raw === undefined) {
        return defaults;
    }
    if (!isPlainObject(raw)) {
        rejections.push({
            path: "secrets",
            message: "Expected secrets seam to be an object",
            code: "invalid-object",
        });
        return defaults;
    }
    const provider = readOptionalEnum(raw, "provider", "secrets", { allowed: SECRET_PROVIDERS, message: "Unknown secrets provider" }, rejections) ?? defaults.provider;
    const credentialModes = {
        ...defaults.credentialModes,
    };
    if (isPlainObject(raw.credentialModes)) {
        for (const [key, value] of Object.entries(raw.credentialModes)) {
            if (typeof value === "string" && AUTH_MODES.has(value)) {
                credentialModes[key] = value;
            }
            else {
                rejections.push({
                    path: `secrets.credentialModes.${key}`,
                    message: "Invalid AuthMode",
                    code: "invalid-enum",
                });
            }
        }
    }
    else if (raw.credentialModes !== undefined) {
        rejections.push({
            path: "secrets.credentialModes",
            message: "Expected credentialModes to be an object",
            code: "invalid-object",
        });
    }
    const command = readOptionalStringArray(raw, "command", "secrets", rejections);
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
    if (!isPlainObject(raw)) {
        rejections.push({
            path: "workTracking",
            message: "Expected workTracking seam to be an object",
            code: "invalid-object",
        });
        return defaults;
    }
    const provider = readOptionalEnum(raw, "provider", "workTracking", {
        allowed: WORK_TRACKING_PROVIDERS,
        message: "Unknown workTracking provider",
    }, rejections) ?? defaults.provider;
    const statusField = readOptionalString(raw, "statusField", "workTracking", rejections) ??
        defaults.statusField;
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
    if (!isPlainObject(raw)) {
        rejections.push({
            path: "compute",
            message: "Expected compute seam to be an object",
            code: "invalid-object",
        });
        return defaults;
    }
    return {
        agentRunner: readOptionalString(raw, "agentRunner", "compute", rejections) ??
            defaults.agentRunner,
        controlRunner: readOptionalString(raw, "controlRunner", "compute", rejections) ??
            defaults.controlRunner,
        tokenBrokerRunner: readOptionalString(raw, "tokenBrokerRunner", "compute", rejections) ??
            defaults.tokenBrokerRunner,
        harnessRunners: readStringMap(raw.harnessRunners, defaults.harnessRunners, "compute.harnessRunners", rejections),
    };
}
export function parseDependabotSection(raw, rejections) {
    const defaults = DEFAULT_AUTOMATION_CONFIG.dependabot;
    if (raw === undefined) {
        return defaults;
    }
    if (!isPlainObject(raw)) {
        rejections.push({
            path: "dependabot",
            message: "Expected dependabot to be an object",
            code: "invalid-object",
        });
        return defaults;
    }
    return {
        autoTierEnabled: readOptionalBoolean(raw, "autoTierEnabled", "dependabot", rejections) ??
            defaults.autoTierEnabled,
        reviewOnlyDependencies: readOptionalStringArray(raw, "reviewOnlyDependencies", "dependabot", rejections) ?? defaults.reviewOnlyDependencies,
        protectedPathPrefixes: readOptionalStringArray(raw, "protectedPathPrefixes", "dependabot", rejections) ?? defaults.protectedPathPrefixes,
    };
}

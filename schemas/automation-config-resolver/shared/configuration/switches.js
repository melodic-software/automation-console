export const CONFIGURATION_SWITCH_DEFINITIONS = [
    {
        canonicalName: "AUTOMATION_LANES_ENABLED",
        kind: "kill-switch",
        defaultValue: false,
        legacyAliases: [],
        invertedLegacyAliases: [],
    },
    {
        canonicalName: "AUTOMATION_LANES_REPO_ENABLED",
        kind: "opt-in-feature",
        defaultValue: false,
        legacyAliases: [],
        invertedLegacyAliases: [],
    },
    {
        canonicalName: "METERED_API_KEYS_ENABLED",
        kind: "opt-in-feature",
        defaultValue: false,
        legacyAliases: [],
        invertedLegacyAliases: [],
    },
    {
        canonicalName: "LOCAL_CODEX_RUNNER_ENABLED",
        kind: "operational-toggle",
        defaultValue: false,
        legacyAliases: [],
        invertedLegacyAliases: [],
    },
    {
        canonicalName: "LOCAL_GEMINI_RUNNER_ENABLED",
        kind: "operational-toggle",
        defaultValue: false,
        legacyAliases: [],
        invertedLegacyAliases: [],
    },
    {
        canonicalName: "PR_REVIEW_DISABLED",
        kind: "kill-switch",
        defaultValue: false,
        legacyAliases: [],
        invertedLegacyAliases: [],
    },
    {
        canonicalName: "SECURITY_REVIEW_DISABLED",
        kind: "kill-switch",
        defaultValue: false,
        legacyAliases: [],
        invertedLegacyAliases: [],
    },
    {
        canonicalName: "ANTHROPIC_PROVIDER_DISABLED",
        kind: "kill-switch",
        defaultValue: false,
        legacyAliases: [],
        invertedLegacyAliases: [],
    },
    {
        canonicalName: "OPENAI_PROVIDER_DISABLED",
        kind: "kill-switch",
        defaultValue: false,
        legacyAliases: [],
        invertedLegacyAliases: [],
    },
    {
        canonicalName: "GOOGLE_PROVIDER_DISABLED",
        kind: "kill-switch",
        defaultValue: false,
        legacyAliases: [],
        invertedLegacyAliases: [],
    },
];
export const CONFIGURATION_SWITCH_NAMES = CONFIGURATION_SWITCH_DEFINITIONS.map((item) => item.canonicalName);
function resolveSingleSwitch(definition, env) {
    const canonicalRaw = env[definition.canonicalName];
    if (canonicalRaw !== undefined && canonicalRaw.length > 0) {
        return { value: canonicalRaw === "true", source: "canonical" };
    }
    return { value: definition.defaultValue, source: "default" };
}
export function resolveEffectiveSwitches(env = {}) {
    const values = new Map();
    const resolvedFrom = {};
    for (const def of CONFIGURATION_SWITCH_DEFINITIONS) {
        const outcome = resolveSingleSwitch(def, env);
        values.set(def.canonicalName, outcome.value);
        resolvedFrom[def.canonicalName] = outcome.source;
    }
    return {
        automationLanesEnabled: values.get("AUTOMATION_LANES_ENABLED") ?? false,
        automationLanesRepoEnabled: values.get("AUTOMATION_LANES_REPO_ENABLED") ?? false,
        meteredApiKeysEnabled: values.get("METERED_API_KEYS_ENABLED") ?? false,
        localCodexRunnerEnabled: values.get("LOCAL_CODEX_RUNNER_ENABLED") ?? false,
        localGeminiRunnerEnabled: values.get("LOCAL_GEMINI_RUNNER_ENABLED") ?? false,
        prReviewDisabled: values.get("PR_REVIEW_DISABLED") ?? false,
        securityReviewDisabled: values.get("SECURITY_REVIEW_DISABLED") ?? false,
        anthropicProviderDisabled: values.get("ANTHROPIC_PROVIDER_DISABLED") ?? false,
        openaiProviderDisabled: values.get("OPENAI_PROVIDER_DISABLED") ?? false,
        googleProviderDisabled: values.get("GOOGLE_PROVIDER_DISABLED") ?? false,
        resolvedFrom,
    };
}

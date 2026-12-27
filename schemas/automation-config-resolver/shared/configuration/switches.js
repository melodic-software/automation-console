import { CONFIGURATION_SWITCHES, } from "../kernel/index.js";
export { CONFIGURATION_SWITCHES };
export const CONFIGURATION_SWITCH_NAMES = Object.freeze(CONFIGURATION_SWITCHES.map((item) => item.name));
function resolveSingleSwitch(definition, env) {
    const canonicalRaw = env[definition.name];
    if (canonicalRaw !== undefined && canonicalRaw.length > 0) {
        return {
            value: canonicalRaw === definition.activationValue,
            source: "canonical",
        };
    }
    return { value: false, source: "default" };
}
export function resolveEffectiveSwitches(env = {}) {
    const values = new Map();
    const resolvedFrom = {};
    for (const def of CONFIGURATION_SWITCHES) {
        const outcome = resolveSingleSwitch(def, env);
        values.set(def.name, outcome.value);
        resolvedFrom[def.name] = outcome.source;
    }
    return {
        automationLanesEnabled: values.get("AUTOMATION_LANES_ENABLED") ?? false,
        automationLanesRepoEnabled: values.get("AUTOMATION_LANES_REPO_ENABLED") ?? false,
        dependabotReviewEnabled: values.get("DEPENDABOT_REVIEW_ENABLED") ?? false,
        queueReuseEnabled: values.get("QUEUE_REUSE_ENABLED") ?? false,
        meteredApiKeysEnabled: values.get("METERED_API_KEYS_ENABLED") ?? false,
        prReviewDisabled: values.get("PR_REVIEW_DISABLED") ?? false,
        securityReviewDisabled: values.get("SECURITY_REVIEW_DISABLED") ?? false,
        anthropicProviderDisabled: values.get("ANTHROPIC_PROVIDER_DISABLED") ?? false,
        openaiProviderDisabled: values.get("OPENAI_PROVIDER_DISABLED") ?? false,
        resolvedFrom,
    };
}

import { CAPABILITY_TIER_RANK, DEFAULT_CAPABILITY_TIER, EFFORT_ESCALATION, MODEL_CATALOG, } from "./catalog.js";
export function activeBreaker(provider, switches) {
    switch (provider) {
        case "anthropic":
            return switches.anthropicProviderDisabled
                ? "ANTHROPIC_PROVIDER_DISABLED"
                : undefined;
        case "openai":
        case "openai-compatible":
            return switches.openaiProviderDisabled
                ? "OPENAI_PROVIDER_DISABLED"
                : undefined;
        case "google":
            return switches.googleProviderDisabled
                ? "GOOGLE_PROVIDER_DISABLED"
                : undefined;
        default:
            return undefined;
    }
}
export function validateStageModel(stageId, stageConfig, switches, rejections) {
    if (stageConfig.model === undefined) {
        return;
    }
    const catalogEntry = MODEL_CATALOG.find((entry) => entry.id === stageConfig.model);
    if (catalogEntry === undefined) {
        rejections.push({
            path: `stages.${stageId}.model`,
            message: `Unknown model "${stageConfig.model}" is not present in routing catalog`,
            code: "unknown-catalog-model",
        });
        return;
    }
    if (activeBreaker(catalogEntry.provider, switches) !== undefined) {
        rejections.push({
            path: `stages.${stageId}.model`,
            message: `Provider "${catalogEntry.provider}" for model "${catalogEntry.id}" is disabled by environment switch`,
            code: "disabled-provider-model",
        });
    }
}
export function validateStageEscalation(stageId, stageConfig, rejections) {
    if (stageConfig.effort !== undefined &&
        !EFFORT_ESCALATION.includes(stageConfig.effort)) {
        rejections.push({
            path: `stages.${stageId}.effort`,
            message: `Invalid effort "${stageConfig.effort}"`,
            code: "invalid-escalation-effort",
        });
    }
    const tier = stageConfig.profile?.capabilityTier ?? DEFAULT_CAPABILITY_TIER;
    if (!(tier in CAPABILITY_TIER_RANK)) {
        rejections.push({
            path: `stages.${stageId}.profile.capabilityTier`,
            message: `Invalid capability tier "${tier}"`,
            code: "invalid-escalation-tier",
        });
    }
    if (stageConfig.escalateOn !== undefined &&
        stageConfig.escalateOn.length === 0) {
        rejections.push({
            path: `stages.${stageId}.escalateOn`,
            message: "escalateOn triggers list should omit empty arrays",
            code: "empty-escalation-triggers",
        });
    }
}

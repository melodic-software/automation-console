import { CAPABILITY_TIER_RANK, DEFAULT_CAPABILITY_TIER, resolveCatalogModel, } from "./catalog.js";
const VERIFIER_STAGE_IDS = new Set([
    "code-review",
    "security-review",
    "spec-verify",
    "specVerify",
]);
function checkDistinctProvider(stageId, stage, implementerModelId, requireDistinct) {
    if (!requireDistinct ||
        implementerModelId === undefined ||
        stage.model === undefined) {
        return undefined;
    }
    const implementerEntry = resolveCatalogModel({ modelId: implementerModelId });
    const verifierEntry = resolveCatalogModel({ modelId: stage.model });
    if (implementerEntry !== undefined &&
        verifierEntry !== undefined &&
        implementerEntry.provider === verifierEntry.provider) {
        return {
            stageId,
            code: "same-provider-verifier",
            message: `Verifier stage "${stageId}" uses provider "${verifierEntry.provider}" matching implementer model "${implementerEntry.id}"`,
        };
    }
    return undefined;
}
export function applyVerifierRoutingPolicy(stages, options = {}) {
    const minimumTier = options.minimumTier ?? DEFAULT_CAPABILITY_TIER;
    const requireDistinct = options.requireDistinctVerifierProvider ?? true;
    const updatedStages = { ...stages };
    const promotions = [];
    const violations = [];
    const minRank = CAPABILITY_TIER_RANK[minimumTier];
    for (const [stageId, stage] of Object.entries(stages)) {
        if (!VERIFIER_STAGE_IDS.has(stageId)) {
            continue;
        }
        const currentTier = stage.profile?.capabilityTier ?? DEFAULT_CAPABILITY_TIER;
        if (CAPABILITY_TIER_RANK[currentTier] < minRank) {
            updatedStages[stageId] = {
                ...stage,
                profile: {
                    ...stage.profile,
                    capabilityTier: minimumTier,
                },
            };
            promotions.push({
                stageId,
                previousTier: currentTier,
                promotedTier: minimumTier,
                reason: `Promoted verifier stage "${stageId}" to minimum tier "${minimumTier}"`,
            });
        }
        const providerViolation = checkDistinctProvider(stageId, updatedStages[stageId] ?? stage, options.implementerModelId, requireDistinct);
        if (providerViolation !== undefined) {
            violations.push(providerViolation);
        }
    }
    return {
        stages: updatedStages,
        promotions,
        violations,
    };
}

import { MODEL_CATALOG_ENTRIES, MODEL_CATALOG_UPDATED_AT, } from "./catalog-data.js";
export const CAPABILITY_TIERS = [
    "frontier",
    "balanced",
    "fast",
];
export const DEFAULT_CAPABILITY_TIER = "balanced";
export const CAPABILITY_TIER_RANK = {
    fast: 1,
    balanced: 2,
    frontier: 3,
};
export const EFFORT_ESCALATION = [
    "low",
    "medium",
    "high",
    "xhigh",
];
export const PROVIDER_CREDENTIAL_ENV = {
    anthropic: "ANTHROPIC_API_KEY",
    openai: "OPENAI_API_KEY",
    google: "GEMINI_API_KEY",
    ollama: "OLLAMA_API_KEY",
    vllm: "VLLM_API_KEY",
    "openai-compatible": "OPENAI_COMPATIBLE_API_KEY",
    "custom-command": "CUSTOM_AGENT_TOKEN",
};
export const HARNESS_PROVIDER_MAP = {
    "claude-code": "anthropic",
    "codex-cli": "openai",
    "gemini-cli": "google",
    opencode: "openai-compatible",
    "openai-compatible-http": "openai-compatible",
};
export const HARNESS_SET = new Set(Object.keys(HARNESS_PROVIDER_MAP));
export { MODEL_CATALOG_UPDATED_AT };
export const MODEL_CATALOG = MODEL_CATALOG_ENTRIES;
export function normalizeCapabilityTier(tier) {
    if (tier === "frontier" || tier === "balanced" || tier === "fast") {
        return tier;
    }
    if (tier === "strong") {
        return "frontier";
    }
    if (tier === "standard") {
        return "balanced";
    }
    return undefined;
}
export function promoteCapabilityTier(tier) {
    switch (tier) {
        case "fast":
            return "balanced";
        case "balanced":
        case "frontier":
            return "frontier";
    }
}
export function resolveTierForAdapter(requestedTier, minimumTier = DEFAULT_CAPABILITY_TIER) {
    const requestedRank = CAPABILITY_TIER_RANK[requestedTier];
    const minRank = CAPABILITY_TIER_RANK[minimumTier];
    return requestedRank >= minRank ? requestedTier : minimumTier;
}
export function resolveCatalogModel(options, catalog = MODEL_CATALOG) {
    if (options.modelId !== undefined && options.modelId.trim().length > 0) {
        const exact = catalog.find((entry) => entry.id === options.modelId);
        if (exact !== undefined) {
            return exact;
        }
    }
    const resolvedProvider = options.provider ??
        (options.harness === undefined
            ? undefined
            : HARNESS_PROVIDER_MAP[options.harness]);
    const tier = options.tier ?? DEFAULT_CAPABILITY_TIER;
    if (resolvedProvider !== undefined) {
        const exactPair = catalog.find((entry) => entry.provider === resolvedProvider && entry.tier === tier);
        if (exactPair !== undefined) {
            return exactPair;
        }
    }
    return (catalog.find((entry) => entry.tier === tier) ??
        catalog.find((entry) => entry.tier === DEFAULT_CAPABILITY_TIER));
}
export function requireCatalogModel(options, catalog = MODEL_CATALOG) {
    const entry = resolveCatalogModel(options, catalog);
    if (entry === undefined) {
        throw new Error(`No catalog model matched ${JSON.stringify(options)}`);
    }
    return entry;
}

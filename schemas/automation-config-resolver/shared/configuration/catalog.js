export const CAPABILITY_TIERS = [
    "frontier",
    "strong",
    "balanced",
    "fast",
];
export const DEFAULT_CAPABILITY_TIER = "balanced";
export const CAPABILITY_TIER_RANK = {
    fast: 1,
    balanced: 2,
    strong: 3,
    frontier: 4,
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
export function normalizeCapabilityTier(tier) {
    return tier === "standard"
        ? "balanced"
        : CAPABILITY_TIERS.find((known) => known === tier);
}
export function resolveTierForAdapter(requestedTier, minimumTier = DEFAULT_CAPABILITY_TIER) {
    const requestedRank = CAPABILITY_TIER_RANK[requestedTier];
    const minRank = CAPABILITY_TIER_RANK[minimumTier];
    return requestedRank >= minRank ? requestedTier : minimumTier;
}

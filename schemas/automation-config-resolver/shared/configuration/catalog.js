import { DEFAULT_MODEL_LEVEL, MODEL_LEVELS } from "../kernel/index.js";
export { DEFAULT_MODEL_LEVEL, MODEL_LEVELS };
export const MODEL_LEVEL_RANK = {
    fast: 1,
    balanced: 2,
    strong: 3,
    frontier: 4,
};
export const EFFORT_ESCALATION = ["low", "medium", "high", "xhigh"];
export function higherEffort(escalation, effort) {
    if (escalation === undefined || effort === undefined)
        return escalation;
    return EFFORT_ESCALATION.indexOf(effort) > EFFORT_ESCALATION.indexOf(escalation)
        ? effort
        : escalation;
}
export const PROVIDER_CREDENTIAL_ENV = {
    anthropic: "ANTHROPIC_API_KEY",
    openai: "OPENAI_API_KEY",
    google: "GEMINI_API_KEY",
};
export const HARNESS_PROVIDER_MAP = {
    "claude-code": "anthropic",
    codex: "openai",
    gemini: "google",
};
export const HARNESS_SET = new Set(Object.keys(HARNESS_PROVIDER_MAP));
export function resolveModelLevelForAdapter(requestedLevel, minimumLevel = DEFAULT_MODEL_LEVEL) {
    const requestedRank = MODEL_LEVEL_RANK[requestedLevel];
    const minRank = MODEL_LEVEL_RANK[minimumLevel];
    return requestedRank >= minRank ? requestedLevel : minimumLevel;
}

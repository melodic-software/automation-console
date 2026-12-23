import { HARNESS_PROVIDER_MAP, PROVIDER_CREDENTIAL_ENV } from "./catalog.js";
import { normalizeStageKey } from "./stage-normalization.js";
const READ_ONLY_CAPABILITY_STAGES = new Set([
    "repository-checks",
    "code-review",
    "security-review",
    "spec-verify",
    "exploration",
    "architecture-scanning",
    "telemetry-analysis",
]);
export function resolveStageGrants(stageId, config, switches) {
    const canonicalId = normalizeStageKey(stageId);
    const stageExec = config.execution.stages[canonicalId] ?? config.execution.stages[stageId];
    const harness = stageExec?.harness ?? config.execution.defaultHarness;
    const provider = HARNESS_PROVIDER_MAP[harness];
    const credentialEnvVar = config.secrets.envMapping[provider] ?? PROVIDER_CREDENTIAL_ENV[provider];
    const configuredEffects = config.capabilities[canonicalId]?.allowedEffects ??
        config.capabilities[stageId]?.allowedEffects;
    const allowedEffects = configuredEffects ??
        (READ_ONLY_CAPABILITY_STAGES.has(canonicalId)
            ? ["read-only"]
            : ["read-only", "comment", "pull-request-write"]);
    return {
        stageId: canonicalId,
        harness,
        provider,
        meteredApiKeysEnabled: switches.meteredApiKeysEnabled,
        credentialEnvVar,
        allowedEffects,
    };
}

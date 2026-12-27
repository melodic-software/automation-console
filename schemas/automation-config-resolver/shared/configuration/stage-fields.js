import { ARCHITECTURE_KEYS, MUTATION_KEYS } from "./extension-stage-parsers.js";
import { normalizeStageKey } from "./stage-normalization.js";
import { DEFAULT_THEN_APPLIES, unknownKeyMessage } from "./validators.js";
const POLICY_KEYS = ["enabled", "mode", "escalateOn", "skipPaths"];
const REVIEW_KEYS = [
    "incremental",
    "semanticClassifier",
    "activeAuthorCooldownMinutes",
];
const RUN_KEYS = [
    ...POLICY_KEYS,
    "harness",
    "provider",
    "profile",
    "command",
    "model",
    "effort",
    "escalationEffort",
    "maxTurns",
    "prompt",
];
const EXECUTION_STAGE_KEYS = new Set([
    ...RUN_KEYS,
    ...REVIEW_KEYS,
    "prePushSimplify",
]);
const DEFAULT_POLICY_STAGE_KEYS = new Set([...POLICY_KEYS, ...REVIEW_KEYS]);
const POLICY_STAGE_KEYS = new Map([
    ["spec-verify", new Set(POLICY_KEYS)],
    ["mutation-testing", new Set([...RUN_KEYS, ...MUTATION_KEYS])],
    ["architecture-scanning", new Set([...RUN_KEYS, ...ARCHITECTURE_KEYS])],
]);
const acceptedStageKeys = (mapPath, stageId) => mapPath === "stages"
    ? (POLICY_STAGE_KEYS.get(normalizeStageKey(stageId)) ?? DEFAULT_POLICY_STAGE_KEYS)
    : EXECUTION_STAGE_KEYS;
export function rejectUnknownStageKeys(stage, mapPath, stageId, rejections) {
    const accepted = acceptedStageKeys(mapPath, stageId);
    const otherMapPath = mapPath === "stages" ? "execution.stages" : "stages";
    const acceptedElsewhere = acceptedStageKeys(otherMapPath, stageId);
    for (const key of Object.keys(stage).filter((name) => !accepted.has(name))) {
        rejections.push({
            path: `${mapPath}.${stageId}.${key}`,
            message: acceptedElsewhere.has(key)
                ? `"${key}" is not a setting of ${mapPath}.${stageId}. Fix: move it to ${otherMapPath}.${stageId}. Not a fix: ${DEFAULT_THEN_APPLIES}`
                : unknownKeyMessage("stage property", key),
            code: "unknown-property",
        });
    }
}

import { DEFAULT_THEN_APPLIES, isPlainObject, readOptionalBoolean, readOptionalEnumValue, readOptionalInteger, readOptionalString, readOptionalStringArray, rejectUnknownKeys, } from "./validators.js";
const PARTITION_RULE_KEYS = new Set([
    "name",
    "paths",
    "excludePaths",
    "setupCommand",
    "coveringTestCommand",
    "maxMutants",
]);
export const MUTATION_KEYS = [
    "setupCommand",
    "coveringTestCommand",
    "mutateGlobs",
    "excludePaths",
    "partitionRules",
    "maxMutants",
    "maxMutantsPerPartition",
    "timeoutMs",
];
export const ARCHITECTURE_KEYS = [
    "maxOpenIssues",
    "maxProposalsPerRun",
    "cadenceDays",
    "labels",
    "telemetrySummaryEnabled",
    "telemetrySummaryPath",
    "sealPublicKey",
];
const MAX_MUTANTS_RANGE = { min: 1, max: 500 };
function parsePartitionRules(rawRules, pathPrefix, rejections) {
    if (rawRules === undefined) {
        return undefined;
    }
    if (!Array.isArray(rawRules)) {
        rejections.push({
            path: `${pathPrefix}.partitionRules`,
            message: "Expected partitionRules array",
            code: "invalid-array",
        });
        return undefined;
    }
    const rules = [];
    for (let index = 0; index < rawRules.length; index += 1) {
        const item = rawRules[index];
        const itemPath = `${pathPrefix}.partitionRules[${index}]`;
        if (!isPlainObject(item)) {
            rejections.push({
                path: itemPath,
                message: "Expected partition rule object",
                code: "invalid-object",
            });
            continue;
        }
        rejectUnknownKeys(item, PARTITION_RULE_KEYS, itemPath, rejections, "partition rule property");
        if (item.paths === undefined) {
            rejections.push({
                path: `${itemPath}.paths`,
                message: "Expected the paths of this partition rule, found nothing. Fix: list the globs it covers. Not a fix: a glob that matches no file",
                code: "missing-required-field",
            });
            continue;
        }
        const paths = readOptionalStringArray(item, "paths", itemPath, rejections, { minItems: 1 });
        if (paths === undefined)
            continue;
        const name = readOptionalString(item, "name", itemPath, rejections);
        const excludePaths = readOptionalStringArray(item, "excludePaths", itemPath, rejections);
        const setupCommand = readOptionalString(item, "setupCommand", itemPath, rejections);
        const coveringTestCommand = readOptionalString(item, "coveringTestCommand", itemPath, rejections);
        const maxMutants = readOptionalInteger(item, "maxMutants", itemPath, rejections, MAX_MUTANTS_RANGE);
        rules.push({
            ...(name === undefined ? {} : { name }),
            paths,
            ...(excludePaths === undefined ? {} : { excludePaths }),
            ...(setupCommand === undefined ? {} : { setupCommand }),
            ...(coveringTestCommand === undefined ? {} : { coveringTestCommand }),
            ...(maxMutants === undefined ? {} : { maxMutants }),
        });
    }
    return rules;
}
export function parseMutationTestingConfig(raw, pathPrefix, rejections, base = {}) {
    if (raw === undefined) {
        return Object.keys(base).length === 0 ? undefined : base;
    }
    if (!isPlainObject(raw)) {
        rejections.push({
            path: pathPrefix,
            message: "Expected mutation configuration object",
            code: "invalid-object",
        });
        return undefined;
    }
    const setupCommand = readOptionalString(raw, "setupCommand", pathPrefix, rejections) ?? base.setupCommand;
    const coveringTestCommand = readOptionalString(raw, "coveringTestCommand", pathPrefix, rejections) ??
        base.coveringTestCommand;
    const mutateGlobs = readOptionalStringArray(raw, "mutateGlobs", pathPrefix, rejections) ?? base.mutateGlobs;
    const excludePaths = readOptionalStringArray(raw, "excludePaths", pathPrefix, rejections) ?? base.excludePaths;
    const partitionRules = parsePartitionRules(raw.partitionRules, pathPrefix, rejections) ?? base.partitionRules;
    const maxMutants = readOptionalInteger(raw, "maxMutants", pathPrefix, rejections, MAX_MUTANTS_RANGE) ??
        base.maxMutants;
    const maxMutantsPerPartition = readOptionalInteger(raw, "maxMutantsPerPartition", pathPrefix, rejections, {
        min: 1,
        max: 100,
    }) ?? base.maxMutantsPerPartition;
    const timeoutMs = readOptionalInteger(raw, "timeoutMs", pathPrefix, rejections, { min: 1000, max: 1800000 }) ??
        base.timeoutMs;
    return {
        ...(setupCommand === undefined ? {} : { setupCommand }),
        ...(coveringTestCommand === undefined ? {} : { coveringTestCommand }),
        ...(mutateGlobs === undefined ? {} : { mutateGlobs }),
        ...(excludePaths === undefined ? {} : { excludePaths }),
        ...(partitionRules === undefined ? {} : { partitionRules }),
        ...(maxMutants === undefined ? {} : { maxMutants }),
        ...(maxMutantsPerPartition === undefined ? {} : { maxMutantsPerPartition }),
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
    };
}
export function parseArchitectureStageConfig(raw, pathPrefix, rejections, base = {}) {
    const maxOpenIssues = readOptionalInteger(raw, "maxOpenIssues", pathPrefix, rejections, { min: 1, max: 100 }) ??
        base.maxOpenIssues;
    const maxProposalsPerRun = readOptionalInteger(raw, "maxProposalsPerRun", pathPrefix, rejections, { min: 1, max: 50 }) ??
        base.maxProposalsPerRun;
    const cadenceDays = readOptionalInteger(raw, "cadenceDays", pathPrefix, rejections, { min: 1, max: 365 }) ??
        base.cadenceDays;
    const labels = readOptionalStringArray(raw, "labels", pathPrefix, rejections) ?? base.labels;
    const telemetrySummaryEnabled = readOptionalBoolean(raw, "telemetrySummaryEnabled", pathPrefix, rejections) ??
        base.telemetrySummaryEnabled;
    const telemetrySummaryPath = readOptionalString(raw, "telemetrySummaryPath", pathPrefix, rejections) ??
        base.telemetrySummaryPath;
    const sealPublicKey = readOptionalString(raw, "sealPublicKey", pathPrefix, rejections) ?? base.sealPublicKey;
    return {
        ...(maxOpenIssues === undefined ? {} : { maxOpenIssues }),
        ...(maxProposalsPerRun === undefined ? {} : { maxProposalsPerRun }),
        ...(cadenceDays === undefined ? {} : { cadenceDays }),
        ...(labels === undefined ? {} : { labels }),
        ...(telemetrySummaryEnabled === undefined ? {} : { telemetrySummaryEnabled }),
        ...(telemetrySummaryPath === undefined ? {} : { telemetrySummaryPath }),
        ...(sealPublicKey === undefined ? {} : { sealPublicKey }),
    };
}
const INCREMENTAL_FOLLOW_UP_MODES = [
    "full",
    "delta-focused",
    "blocking-only",
];
const INCREMENTAL_KNOWN_KEYS = new Set([
    "enabled",
    "partitionCache",
    "carryForwardSecurityOnNonSensitiveDelta",
    "allowTestOnlyDelta",
    "followUpMode",
    "convergeAfterRound",
]);
export const DEFAULT_STAGE_INCREMENTAL_CONFIG = Object.freeze({
    enabled: true,
    partitionCache: true,
    carryForwardSecurityOnNonSensitiveDelta: true,
    allowTestOnlyDelta: false,
    followUpMode: "delta-focused",
    convergeAfterRound: 2,
});
export function parseStageIncrementalConfig(raw, pathPrefix, rejections, base) {
    if (raw === undefined)
        return base;
    const incPath = `${pathPrefix}.incremental`;
    if (!isPlainObject(raw)) {
        rejections.push({
            path: incPath,
            message: "Expected incremental configuration object",
            code: "invalid-object",
        });
        return base;
    }
    rejectUnknownKeys(raw, INCREMENTAL_KNOWN_KEYS, incPath, rejections, "incremental option");
    const fallback = base ?? DEFAULT_STAGE_INCREMENTAL_CONFIG;
    const convergeAfterRound = readOptionalInteger(raw, "convergeAfterRound", incPath, rejections, { min: 1, max: 20 }) ??
        fallback.convergeAfterRound;
    return Object.freeze({
        enabled: readOptionalBoolean(raw, "enabled", incPath, rejections) ?? fallback.enabled,
        partitionCache: readOptionalBoolean(raw, "partitionCache", incPath, rejections) ?? fallback.partitionCache,
        carryForwardSecurityOnNonSensitiveDelta: readOptionalBoolean(raw, "carryForwardSecurityOnNonSensitiveDelta", incPath, rejections) ??
            fallback.carryForwardSecurityOnNonSensitiveDelta,
        allowTestOnlyDelta: readOptionalBoolean(raw, "allowTestOnlyDelta", incPath, rejections) ??
            fallback.allowTestOnlyDelta,
        followUpMode: readOptionalEnumValue(raw.followUpMode, `${incPath}.followUpMode`, {
            allowed: INCREMENTAL_FOLLOW_UP_MODES,
            label: "incremental followUpMode",
            notAFix: DEFAULT_THEN_APPLIES,
        }, rejections) ?? fallback.followUpMode,
        convergeAfterRound,
    });
}
const STAGE_POLICY_FIELDS = [
    "escalateOn",
    "skipPaths",
    "incremental",
    "semanticClassifier",
    "setupCommand",
    "coveringTestCommand",
    "mutateGlobs",
    "excludePaths",
    "partitionRules",
    "maxMutants",
    "maxMutantsPerPartition",
    "timeoutMs",
    "maxOpenIssues",
    "maxProposalsPerRun",
    "cadenceDays",
    "labels",
    "telemetrySummaryEnabled",
    "telemetrySummaryPath",
    "sealPublicKey",
];
export function pickStageExtensionPolicyFields(execConfig, prevPolicy) {
    return Object.fromEntries(STAGE_POLICY_FIELDS.map((key) => [key, execConfig[key] ?? prevPolicy[key]]).filter(([, value]) => value !== undefined));
}

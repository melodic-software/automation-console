import { parseAdmissionConfig } from "./admission-parsers.js";
import { parseConwipWatermarks, parseInvestigationConfig, } from "./conwip-parsers.js";
import { DEFAULT_AUTOMATION_CONFIG, DEFAULT_CONFIG_PATH } from "./defaults.js";
import { parseExecutionSeam } from "./execution-seam-parser.js";
import { parseChecksConfig, parsePipelineConfig, parseReviewersConfig, parseTelemetryConfig, } from "./pipeline-parsers.js";
import { parsePolicyCascadeConfig } from "./policy-cascade-parsers.js";
import { parseCapabilitySwitches, parseComputeSeam, parseDependabotSection, parseSecretsSeam, parseWorkTrackingSeam, } from "./seam-parsers.js";
import { parseSimplifyConfig } from "./simplify-parsers.js";
import { parseStageConfigurations } from "./stage-parsers.js";
import { resolveEffectiveSwitches, } from "./switches.js";
import { ConfigValidationError, isPlainObject, validateRawRootObject, } from "./validators.js";
const KNOWN_TOP_LEVEL_KEYS = new Set([
    "$schema",
    "schemaVersion",
    "policy",
    "secrets",
    "workTracking",
    "compute",
    "checks",
    "execution",
    "stages",
    "pipeline",
    "capabilities",
    "workAdmission",
    "investigation",
    "implementation",
    "simplification",
    "telemetry",
    "dependabot",
    "reviewers",
    "policyCascade",
]);
function collectVendorExtensions(rawObj, rejections) {
    const extensions = {};
    for (const [key, value] of Object.entries(rawObj)) {
        if (key.startsWith("x-")) {
            extensions[key] = value;
            continue;
        }
        if (!KNOWN_TOP_LEVEL_KEYS.has(key)) {
            rejections.push({
                path: key,
                message: `Unknown top-level key "${key}" (prefix vendor extensions with "x-")`,
                code: "unknown-top-level-key",
            });
        }
    }
    return extensions;
}
function decodeRawInput(input, rejections) {
    if (typeof input === "string") {
        return decodeRawInput({ jsonText: input }, rejections);
    }
    if (isPlainObject(input) &&
        !("raw" in input) &&
        !("jsonText" in input) &&
        !("sourcePath" in input) &&
        !("env" in input) &&
        !("strict" in input)) {
        return { raw: input, options: { raw: input } };
    }
    const opts = input;
    if (opts.jsonText !== undefined) {
        try {
            return { raw: JSON.parse(opts.jsonText), options: opts };
        }
        catch (error) {
            rejections.push({
                path: "$",
                message: `Invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
                code: "invalid-json",
            });
            return { raw: undefined, options: opts };
        }
    }
    return { raw: opts.raw ?? {}, options: opts };
}
export function parseAutomationConfig(input = {}) {
    const rejections = [];
    const warnings = [];
    const sourceFormat = "automation";
    const decoded = decodeRawInput(input, rejections);
    if (rejections.length > 0) {
        return { ok: false, rejections, warnings, sourceFormat };
    }
    const switches = resolveEffectiveSwitches(decoded.options.env ?? {});
    if (!validateRawRootObject(decoded.raw, rejections)) {
        return { ok: false, rejections, warnings, sourceFormat };
    }
    const root = decoded.raw;
    const checks = parseChecksConfig(root.checks, rejections);
    const reviewers = parseReviewersConfig(root.reviewers, rejections);
    const telemetry = parseTelemetryConfig(root.telemetry, rejections);
    const secrets = parseSecretsSeam(root.secrets, rejections);
    const workTracking = parseWorkTrackingSeam(root.workTracking, rejections);
    const compute = parseComputeSeam(root.compute, rejections);
    const executionBase = parseExecutionSeam(root.execution, rejections);
    const admissionBase = parseAdmissionConfig(root.workAdmission, rejections);
    const workAdmission = parseConwipWatermarks(root.conwip, admissionBase, rejections);
    const investigation = parseInvestigationConfig(root.investigation, rejections);
    const simplification = parseSimplifyConfig(root.simplification, rejections);
    const pipeline = parsePipelineConfig(root.pipeline, rejections);
    const dependabot = parseDependabotSection(root.dependabot, rejections);
    const policyCascade = parsePolicyCascadeConfig(root.policyCascade, rejections);
    const capabilities = parseCapabilitySwitches(root.capabilities, rejections);
    const { policyStages, executionStages } = parseStageConfigurations(root.stages, switches, rejections, executionBase.stages);
    const execution = {
        ...executionBase,
        stages: executionStages,
    };
    const extensions = collectVendorExtensions(root, rejections);
    if (rejections.length > 0) {
        return { ok: false, rejections, warnings, sourceFormat };
    }
    return {
        ok: true,
        config: {
            schemaVersion: 1,
            policy: {
                path: decoded.options.sourcePath ?? DEFAULT_CONFIG_PATH,
            },
            secrets,
            workTracking,
            compute,
            checks,
            execution,
            stages: policyStages,
            pipeline,
            capabilities,
            workAdmission,
            investigation,
            implementation: DEFAULT_AUTOMATION_CONFIG.implementation,
            simplification,
            telemetry,
            dependabot,
            reviewers,
            policyCascade,
            extensions,
        },
        warnings,
        sourceFormat,
        switches,
    };
}
export function loadConfig(input = {}) {
    if (isPlainObject(input) && Object.keys(input).length === 0) {
        return DEFAULT_AUTOMATION_CONFIG;
    }
    const outcome = parseAutomationConfig(input);
    if (!outcome.ok) {
        throw new ConfigValidationError(outcome.rejections);
    }
    return outcome.config;
}
export function loadConfigStrict(input) {
    const options = typeof input === "string"
        ? { jsonText: input, strict: true }
        : isPlainObject(input) && "raw" in input
            ? { ...input, strict: true }
            : { raw: input, strict: true };
    return loadConfig(options);
}

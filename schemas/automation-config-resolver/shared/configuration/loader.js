import { parseAdmissionConfig } from "./admission-parsers.js";
import { parseCapabilitiesConfig } from "./capability-parsers.js";
import { parseConventionsConfig } from "./conventions-parser.js";
import { DEFAULT_AUTOMATION_CONFIG, DEFAULT_CONFIG_PATH } from "./defaults.js";
import { parseExecutionSeam } from "./execution-seam-parser.js";
import { invalidJsonMessage } from "./json-syntax.js";
import { parseChecksConfig, parsePipelineConfig, parseReviewersConfig, parseTelemetryConfig, } from "./pipeline-parsers.js";
import { parsePolicyCascadeConfig } from "./policy-cascade-parsers.js";
import { parseComputeSeam, parseDependabotSection, parseSecretsSeam, parseWorkTrackingSeam, } from "./seam-parsers.js";
import { parseSimplifyConfig } from "./simplify-parsers.js";
import { parseStageConfigurations } from "./stage-parsers.js";
import { resolveEffectiveSwitches } from "./switches.js";
import { ConfigValidationError, isAddress, isPlainObject, rejectFound, requireSchemaVersion, unknownKeyMessage, validateRawRootObject, } from "./validators.js";
import { parseDiscoveryConfig, parseGardeningConfig, parseImplementationConfig, parseInvestigationConfig, } from "./work-parsers.js";
const KNOWN_TOP_LEVEL_KEYS = new Set([
    "$schema",
    "schemaVersion",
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
    "discovery",
    "gardening",
    "implementation",
    "simplification",
    "telemetry",
    "dependabot",
    "reviewers",
    "policyCascade",
    "conventions",
]);
const LOAD_CONFIG_INPUT_KEYS = [
    "raw",
    "jsonText",
    "sourcePath",
    "env",
];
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
                message: unknownKeyMessage("top-level key", key, 'a key that starts with "x-" sets nothing'),
                code: "unknown-top-level-key",
            });
        }
    }
    return extensions;
}
function checkSchemaAddress(value, rejections) {
    if (value === undefined || isAddress(value))
        return;
    rejectFound(value, "$schema", {
        expected: "the address of the schema",
        fix: "copy the $schema line of automation.json in melodic-software/ci-workflows",
        notAFix: "a path in this repository",
        code: "invalid-url",
    }, rejections);
}
function decodeRawInput(input, rejections) {
    if (typeof input === "string") {
        return decodeRawInput({ jsonText: input }, rejections);
    }
    if (isPlainObject(input) && !LOAD_CONFIG_INPUT_KEYS.some((key) => key in input)) {
        return { raw: input, options: { raw: input } };
    }
    const opts = input;
    if (opts.jsonText !== undefined) {
        try {
            return { raw: JSON.parse(opts.jsonText), options: opts };
        }
        catch {
            rejections.push({
                path: "$",
                message: invalidJsonMessage(opts.jsonText),
                code: "invalid-json",
            });
            return { raw: undefined, options: opts };
        }
    }
    const raw = opts.raw === undefined ? { schemaVersion: 1 } : opts.raw;
    return { raw, options: opts };
}
export function parseAutomationConfig(input = {
    raw: undefined,
}) {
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
    checkSchemaAddress(root.$schema, rejections);
    requireSchemaVersion(root.schemaVersion, rejections);
    const checks = parseChecksConfig(root.checks, rejections);
    const reviewers = parseReviewersConfig(root.reviewers, rejections);
    const telemetry = parseTelemetryConfig(root.telemetry, rejections);
    const secrets = parseSecretsSeam(root.secrets, rejections);
    const workTracking = parseWorkTrackingSeam(root.workTracking, rejections);
    const compute = parseComputeSeam(root.compute, rejections);
    const executionBase = parseExecutionSeam(root.execution, rejections);
    const workAdmission = parseAdmissionConfig(root.workAdmission, rejections);
    const investigation = parseInvestigationConfig(root.investigation, rejections);
    const discovery = parseDiscoveryConfig(root.discovery, rejections);
    const gardening = parseGardeningConfig(root.gardening, rejections);
    const implementation = parseImplementationConfig(root.implementation, rejections);
    const simplification = parseSimplifyConfig(root.simplification, rejections);
    const pipeline = parsePipelineConfig(root.pipeline, rejections);
    const dependabot = parseDependabotSection(root.dependabot, rejections);
    const policyCascade = parsePolicyCascadeConfig(root.policyCascade, rejections);
    const conventions = parseConventionsConfig(root.conventions, rejections);
    const capabilities = parseCapabilitiesConfig(root.capabilities, rejections);
    const { policyStages, executionStages } = parseStageConfigurations(root.stages, rejections, executionBase.stages);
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
            discovery,
            ...(gardening === undefined ? {} : { gardening }),
            implementation,
            simplification,
            telemetry,
            dependabot,
            reviewers,
            policyCascade,
            ...(conventions === undefined ? {} : { conventions }),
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
    if (typeof input === "string")
        return loadConfig(input);
    const keys = isPlainObject(input) ? Object.keys(input) : [];
    const isLoadInput = keys.includes("raw") ||
        (keys.length > 0 && keys.every((key) => LOAD_CONFIG_INPUT_KEYS.includes(key)));
    return loadConfig(isLoadInput ? input : { raw: input });
}

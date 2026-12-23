import { parseContextBudgets } from "./context-budget-parser.js";
import { DEFAULT_RATCHETS_FROM_POLICY } from "./defaults.js";
import { isPlainObject, readOptionalPositiveInt, readOptionalStringArray, rejectUnknownKeys, STATIC_ANALYSIS_MODES, } from "./validators.js";
const RATCHET_MODES = new Set(["off", "warn", "error"]);
const RATCHET_KEYS = new Set([
    "mode",
    ...Object.keys(DEFAULT_RATCHETS_FROM_POLICY),
]);
const WORKFLOW_PATH_RE = /^\.github\/workflows\/[^/\\]+\.ya?ml$/u;
function parseEnforcementMode(raw, rejections) {
    const value = raw.mode;
    if (value === undefined) {
        return undefined;
    }
    if (typeof value === "string" &&
        STATIC_ANALYSIS_MODES.has(value)) {
        return value;
    }
    rejections.push({
        path: "checks.ratchets.mode",
        message: 'Expected "auto", "enforcing", or "advisory"',
        code: "invalid-enum",
    });
    return undefined;
}
function parseRatchetMode(raw, key, fallback, rejections) {
    const value = raw[key];
    if (value === undefined) {
        return fallback;
    }
    if (typeof value === "boolean") {
        return value ? "error" : "off";
    }
    if (typeof value === "string" && RATCHET_MODES.has(value)) {
        return value;
    }
    rejections.push({
        path: `checks.ratchets.${key}`,
        message: 'Expected "off", "warn", "error", or boolean',
        code: "invalid-ratchet-mode",
    });
    return fallback;
}
function parseContextBudgetsKb(raw, rejections) {
    const defaults = DEFAULT_RATCHETS_FROM_POLICY.contextBudgetsKb;
    if (raw === undefined) {
        return defaults;
    }
    if (!isPlainObject(raw)) {
        rejections.push({
            path: "checks.ratchets.contextBudgetsKb",
            message: "Expected object mapping budget names to integer kilobytes",
            code: "invalid-object",
        });
        return defaults;
    }
    const merged = { ...defaults };
    for (const [key, value] of Object.entries(raw)) {
        if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
            rejections.push({
                path: `checks.ratchets.contextBudgetsKb.${key}`,
                message: "Expected positive integer kilobyte budget",
                code: "invalid-integer",
            });
            continue;
        }
        merged[key] = value;
    }
    return merged;
}
function parseMaxWorkflowInputsByFile(raw, rejections) {
    if (raw === undefined) {
        return DEFAULT_RATCHETS_FROM_POLICY.maxWorkflowInputsByFile;
    }
    if (!isPlainObject(raw)) {
        rejections.push({
            path: "checks.ratchets.maxWorkflowInputsByFile",
            message: "Expected object mapping workflow paths to integer input limits",
            code: "invalid-object",
        });
        return {};
    }
    const limits = {};
    for (const [file, value] of Object.entries(raw)) {
        if (!WORKFLOW_PATH_RE.test(file)) {
            rejections.push({
                path: `checks.ratchets.maxWorkflowInputsByFile.${file}`,
                message: "Expected a repo-relative workflow path such as .github/workflows/name.yml",
                code: "invalid-path",
            });
            continue;
        }
        if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
            rejections.push({
                path: `checks.ratchets.maxWorkflowInputsByFile.${file}`,
                message: "Expected positive integer input limit",
                code: "invalid-integer",
            });
            continue;
        }
        limits[file] = value;
    }
    return limits;
}
function parseRequireShaPinsStrict(raw, rejections) {
    const value = raw.requireShaPinsStrict;
    if (typeof value === "boolean") {
        return value;
    }
    if (value !== undefined) {
        rejections.push({
            path: "checks.ratchets.requireShaPinsStrict",
            message: "Expected boolean",
            code: "invalid-boolean",
        });
    }
    return DEFAULT_RATCHETS_FROM_POLICY.requireShaPinsStrict;
}
export function parseRatchetConfig(raw, rejections) {
    const defaults = DEFAULT_RATCHETS_FROM_POLICY;
    if (raw === undefined) {
        return defaults;
    }
    if (!isPlainObject(raw)) {
        rejections.push({
            path: "checks.ratchets",
            message: "Expected checks.ratchets to be an object",
            code: "invalid-object",
        });
        return defaults;
    }
    rejectUnknownKeys(raw, RATCHET_KEYS, "checks.ratchets", rejections, "ratchet");
    const readLimit = (key, min) => readOptionalPositiveInt(raw, key, "checks.ratchets", rejections, min) ??
        defaults[key];
    const readMode = (key) => parseRatchetMode(raw, key, defaults[key], rejections);
    const mode = parseEnforcementMode(raw, rejections);
    return {
        ...(mode === undefined ? {} : { mode }),
        maxInlineRunLines: readLimit("maxInlineRunLines", 1),
        maxInlineScriptLines: readLimit("maxInlineScriptLines", 1),
        maxParams: readLimit("maxParams", 1),
        bidiUnicode: readMode("bidiUnicode"),
        bidiUnicodeExclude: readOptionalStringArray(raw, "bidiUnicodeExclude", "checks.ratchets", rejections) ?? defaults.bidiUnicodeExclude,
        noDeepParentTraversal: readMode("noDeepParentTraversal"),
        cantFailTests: readMode("cantFailTests"),
        banEnvScripts: readMode("banEnvScripts"),
        maxIfOperators: readLimit("maxIfOperators", 0),
        banIfFormatPacking: readMode("banIfFormatPacking"),
        maxWorkflowInputs: readLimit("maxWorkflowInputs", 0),
        maxWorkflowInputsByFile: parseMaxWorkflowInputsByFile(raw.maxWorkflowInputsByFile, rejections),
        maxActionInputs: readLimit("maxActionInputs", 0),
        zeroWorkflowComments: readMode("zeroWorkflowComments"),
        maxWorkflowLines: readLimit("maxWorkflowLines", 0),
        requireJobTimeout: readMode("requireJobTimeout"),
        requireShaPins: readMode("requireShaPins"),
        requireShaPinsStrict: parseRequireShaPinsStrict(raw, rejections),
        banLegacyGithubJs: readMode("banLegacyGithubJs"),
        noSuppressionGrowth: readMode("noSuppressionGrowth"),
        contextBudgetsKb: parseContextBudgetsKb(raw.contextBudgetsKb, rejections),
        contextBudgets: parseContextBudgets(raw.contextBudgets, rejections),
    };
}

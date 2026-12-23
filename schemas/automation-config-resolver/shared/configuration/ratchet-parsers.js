import { parseContextBudgets } from "./context-budget-parser.js";
import { DEFAULT_AUTOMATION_CONFIG } from "./defaults.js";
import { isPlainObject, readOptionalPositiveInt, readOptionalStringArray, rejectUnknownKeys, STATIC_ANALYSIS_MODES, } from "./validators.js";
const RATCHET_MODES = new Set(["off", "warn", "error"]);
const RATCHET_KEYS = new Set([
    "mode",
    ...Object.keys(DEFAULT_AUTOMATION_CONFIG.checks.ratchets),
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
    const defaults = DEFAULT_AUTOMATION_CONFIG.checks.ratchets.contextBudgetsKb;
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
        return {};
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
export function parseRatchetConfig(raw, rejections) {
    const defaults = DEFAULT_AUTOMATION_CONFIG.checks.ratchets;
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
    const readLimit = (key, min) => readOptionalPositiveInt(raw, key, "checks.ratchets", rejections, min);
    const mode = parseEnforcementMode(raw, rejections);
    const maxInlineRunLines = readLimit("maxInlineRunLines", 1) ?? defaults.maxInlineRunLines;
    const maxInlineScriptLines = readLimit("maxInlineScriptLines", 1) ?? defaults.maxInlineScriptLines;
    const maxParams = readLimit("maxParams", 1) ?? defaults.maxParams;
    const bidiUnicode = parseRatchetMode(raw, "bidiUnicode", defaults.bidiUnicode, rejections);
    const bidiUnicodeExclude = readOptionalStringArray(raw, "bidiUnicodeExclude", "checks.ratchets", rejections) ?? defaults.bidiUnicodeExclude;
    const noDeepParentTraversal = parseRatchetMode(raw, "noDeepParentTraversal", defaults.noDeepParentTraversal, rejections);
    const cantFailTests = parseRatchetMode(raw, "cantFailTests", defaults.cantFailTests, rejections);
    const banEnvScripts = parseRatchetMode(raw, "banEnvScripts", defaults.banEnvScripts ?? "error", rejections);
    const maxIfOperators = readLimit("maxIfOperators", 0) ?? defaults.maxIfOperators ?? 0;
    const banIfFormatPacking = parseRatchetMode(raw, "banIfFormatPacking", defaults.banIfFormatPacking ?? "error", rejections);
    const maxWorkflowInputs = readLimit("maxWorkflowInputs", 0) ?? defaults.maxWorkflowInputs ?? 0;
    const maxWorkflowInputsByFile = parseMaxWorkflowInputsByFile(raw.maxWorkflowInputsByFile, rejections);
    const maxActionInputs = readLimit("maxActionInputs", 0) ?? defaults.maxActionInputs ?? 0;
    const zeroWorkflowComments = parseRatchetMode(raw, "zeroWorkflowComments", defaults.zeroWorkflowComments ?? "off", rejections);
    const maxWorkflowLines = readLimit("maxWorkflowLines", 0) ?? defaults.maxWorkflowLines ?? 0;
    const requireJobTimeout = parseRatchetMode(raw, "requireJobTimeout", defaults.requireJobTimeout ?? "off", rejections);
    const requireShaPins = parseRatchetMode(raw, "requireShaPins", defaults.requireShaPins ?? "off", rejections);
    let requireShaPinsStrict = defaults.requireShaPinsStrict ?? false;
    if (raw.requireShaPinsStrict !== undefined) {
        if (typeof raw.requireShaPinsStrict === "boolean") {
            requireShaPinsStrict = raw.requireShaPinsStrict;
        }
        else {
            rejections.push({
                path: "checks.ratchets.requireShaPinsStrict",
                message: "Expected boolean",
                code: "invalid-boolean",
            });
        }
    }
    const banLegacyGithubJs = parseRatchetMode(raw, "banLegacyGithubJs", defaults.banLegacyGithubJs ?? "off", rejections);
    const contextBudgetsKb = parseContextBudgetsKb(raw.contextBudgetsKb, rejections);
    const contextBudgets = parseContextBudgets(raw.contextBudgets, rejections);
    return {
        ...(mode === undefined ? {} : { mode }),
        maxInlineRunLines,
        maxInlineScriptLines,
        maxParams,
        bidiUnicode,
        bidiUnicodeExclude,
        noDeepParentTraversal,
        cantFailTests,
        banEnvScripts,
        maxIfOperators,
        banIfFormatPacking,
        maxWorkflowInputs,
        maxWorkflowInputsByFile,
        maxActionInputs,
        zeroWorkflowComments,
        maxWorkflowLines,
        requireJobTimeout,
        requireShaPins,
        requireShaPinsStrict,
        banLegacyGithubJs,
        contextBudgetsKb,
        contextBudgets,
    };
}

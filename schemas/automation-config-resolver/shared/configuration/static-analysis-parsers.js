import { parseCheckOffReason } from "./check-off-reason.js";
import { ConfigValidationError, DEFAULT_THEN_APPLIES, isPlainObject, readCheckSwitch, readOptionalBoolean, readOptionalEnumValue, rejectUnknownKeys, STATIC_ANALYSIS_MODES, } from "./validators.js";
const STATIC_ANALYSIS_KEYS = new Set([
    "mode",
    "tools",
]);
const TOOL_KEYS = new Set([
    "enabled",
    "reason",
    "mode",
    "includePlugins",
    "exclude",
]);
const STATIC_ANALYSIS_TOOL_IDS = new Set([
    "osv-scanner",
    "biome",
    "ruff",
    "golangci",
    "knip",
    "vulture",
    "ast-grep",
    "ty",
    "hadolint",
    "yamllint",
    "tombi",
]);
export const FILE_SCOPED_STATIC_ANALYSIS_TOOLS = [
    "biome",
    "ruff",
    "vulture",
    "ast-grep",
    "ty",
    "hadolint",
    "yamllint",
    "tombi",
];
const hasText = (value) => typeof value === "string" && value.trim() !== "";
function parseStaticAnalysisExclusions(raw, path, rejections) {
    if (!Array.isArray(raw)) {
        rejections.push({
            path,
            message: 'Expected an array of {"glob", "reason"} objects. Fix: write one object per glob. Not a fix: a plain list of globs, because each needs its reason',
            code: "invalid-array",
        });
        return [];
    }
    return raw.flatMap((entry, index) => {
        if (isPlainObject(entry) &&
            hasText(entry.glob) &&
            hasText(entry.reason) &&
            Object.keys(entry).length === 2) {
            return [{ glob: entry.glob.trim(), reason: entry.reason.trim() }];
        }
        rejections.push({
            path: `${path}[${String(index)}]`,
            message: 'Expected only "glob" and "reason", neither of them blank. Fix: put the files in "glob" and why the tool cannot read them in "reason". Not a fix: a placeholder reason',
            code: "invalid-object",
        });
        return [];
    });
}
export function requireStaticAnalysisExclusions(raw, path) {
    const rejections = [];
    const exclusions = parseStaticAnalysisExclusions(raw, path, rejections);
    if (rejections.length === 0)
        return exclusions;
    throw new ConfigValidationError(rejections, rejections.map(({ path: at, message }) => `${at}: ${message}`).join("; "));
}
function parseToolExclusions(toolId, raw, path, rejections) {
    if (raw === undefined)
        return undefined;
    if (FILE_SCOPED_STATIC_ANALYSIS_TOOLS.includes(toolId))
        return parseStaticAnalysisExclusions(raw, path, rejections);
    rejections.push({
        path,
        message: `${toolId} reads the repository as a whole and takes no exclude list. Fix: remove it and correct what ${toolId} reports. Not a fix: turning ${toolId} off`,
        code: "unknown-property",
    });
    return undefined;
}
function parseStaticAnalysisMode(raw, path, rejections) {
    return readOptionalEnumValue(raw.mode, `${path}.mode`, {
        allowed: STATIC_ANALYSIS_MODES,
        label: "static analysis mode",
        notAFix: DEFAULT_THEN_APPLIES,
    }, rejections);
}
function parseStaticAnalysisToolEntry(toolId, raw, path, rejections) {
    if (!isPlainObject(raw)) {
        rejections.push({
            path,
            message: "Expected staticAnalysis tool entry to be an object",
            code: "invalid-object",
        });
        return undefined;
    }
    rejectUnknownKeys(raw, TOOL_KEYS, path, rejections, "static analysis setting");
    const enabled = raw.enabled === undefined
        ? undefined
        : readCheckSwitch(raw.enabled, `${path}.enabled`, rejections);
    const reason = parseCheckOffReason(raw, path, rejections);
    const mode = parseStaticAnalysisMode(raw, path, rejections);
    const includePlugins = readOptionalBoolean(raw, "includePlugins", path, rejections);
    const exclude = parseToolExclusions(toolId, raw.exclude, `${path}.exclude`, rejections);
    return {
        ...(enabled === undefined ? {} : { enabled }),
        ...(reason === undefined ? {} : { reason }),
        ...(mode === undefined ? {} : { mode }),
        ...(includePlugins === undefined ? {} : { includePlugins }),
        ...(exclude === undefined ? {} : { exclude }),
    };
}
function parseStaticAnalysisToolsMap(rawTools, rejections) {
    if (rawTools === undefined)
        return undefined;
    if (!isPlainObject(rawTools)) {
        rejections.push({
            path: "checks.staticAnalysis.tools",
            message: "Expected checks.staticAnalysis.tools to be an object",
            code: "invalid-object",
        });
        return undefined;
    }
    const tools = {};
    for (const [toolId, entry] of Object.entries(rawTools)) {
        const entryPath = `checks.staticAnalysis.tools.${toolId}`;
        if (!STATIC_ANALYSIS_TOOL_IDS.has(toolId)) {
            rejections.push({
                path: entryPath,
                message: `Unknown staticAnalysis tool '${toolId}'`,
                code: "invalid-enum",
            });
            continue;
        }
        const parsed = parseStaticAnalysisToolEntry(toolId, entry, entryPath, rejections);
        if (parsed !== undefined)
            tools[toolId] = parsed;
    }
    return tools;
}
export function parseStaticAnalysisChecksConfig(raw, rejections) {
    if (raw === undefined)
        return undefined;
    if (!isPlainObject(raw)) {
        rejections.push({
            path: "checks.staticAnalysis",
            message: "Expected checks.staticAnalysis to be an object",
            code: "invalid-object",
        });
        return undefined;
    }
    rejectUnknownKeys(raw, STATIC_ANALYSIS_KEYS, "checks.staticAnalysis", rejections, "staticAnalysis property");
    const mode = parseStaticAnalysisMode(raw, "checks.staticAnalysis", rejections);
    const tools = parseStaticAnalysisToolsMap(raw.tools, rejections);
    return {
        ...(mode === undefined ? {} : { mode }),
        ...(tools === undefined ? {} : { tools }),
    };
}

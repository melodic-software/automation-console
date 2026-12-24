import { DEFAULT_AUTOMATION_CONFIG } from "./defaults.js";
import { acceptsList, LIST_OF_TEXTS, readEnumList, readOptionalStringArray, } from "./list-readers.js";
import { readStringMap } from "./seam-parsers.js";
import { acceptedStageEntries, buildCanonicalExecutionStages, normalizeStageKey, } from "./stage-normalization.js";
import { HARNESS_SPEC, parseSingleExecutionStage } from "./stage-parsers.js";
import { acceptsObject, isAddress, KEBAB_CASE, readEnumValue, readOptionalEnumValue, readOptionalString, readRequiredText, rejectFound, rejectUnknownKeys, } from "./validators.js";
const EXECUTION_KEYS = new Set([
    "defaultHarness",
    "harnesses",
    "mcpServers",
    "stages",
    "stageOverrides",
    "promptOverrides",
]);
const MCP_SERVER_KEYS = new Set([
    "name",
    "transport",
    "command",
    "args",
    "url",
    "envSecretRefs",
    "allowedStages",
]);
const EVERY_SERVER_NEEDS_ONE = "deleting it, because every server needs one";
const TRANSPORT_SPEC = {
    allowed: ["stdio", "http", "sse"],
    label: "transport",
    notAFix: EVERY_SERVER_NEEDS_ONE,
};
const SECRET_NAME = {
    pattern: /^[A-Z][A-Z0-9_]*$/u,
    description: "the name of a secret in capital letters, such as API_TOKEN",
};
function readServerArguments(value, path, rejections) {
    if (value === undefined)
        return undefined;
    if (Array.isArray(value) && value.every((item) => typeof item === "string"))
        return value;
    return rejectFound(value, path, { ...LIST_OF_TEXTS, notAFix: "all arguments in one text" }, rejections);
}
function readServerUrl(value, path, rejections) {
    if (value === undefined)
        return undefined;
    if (isAddress(value))
        return value;
    return rejectFound(value, path, {
        expected: "a full address",
        fix: "write it with its scheme, such as https://example.com/mcp",
        notAFix: "only the host name",
        code: "invalid-url",
    }, rejections);
}
function parseMcpServerList(raw, rejections) {
    if (raw === undefined) {
        return DEFAULT_AUTOMATION_CONFIG.execution.mcpServers;
    }
    if (!acceptsList(raw, "execution.mcpServers", "MCP servers", rejections))
        return [];
    const result = [];
    for (let i = 0; i < raw.length; i += 1) {
        const item = raw[i];
        const path = `execution.mcpServers[${i}]`;
        if (!acceptsObject(item, path, "MCP server", rejections))
            continue;
        rejectUnknownKeys(item, MCP_SERVER_KEYS, path, rejections, "MCP server property");
        const name = readRequiredText(item.name, `${path}.name`, KEBAB_CASE, EVERY_SERVER_NEEDS_ONE, rejections);
        const transport = readEnumValue(item.transport, `${path}.transport`, TRANSPORT_SPEC, rejections);
        if (name === undefined || transport === undefined)
            continue;
        const command = readOptionalString(item, "command", path, rejections);
        const args = readServerArguments(item.args, `${path}.args`, rejections);
        const url = readServerUrl(item.url, `${path}.url`, rejections);
        const envSecretRefs = readOptionalStringArray(item, "envSecretRefs", path, rejections, {
            item: SECRET_NAME,
        });
        const allowedStages = readOptionalStringArray(item, "allowedStages", path, rejections);
        result.push({
            name,
            transport,
            ...(command === undefined ? {} : { command }),
            ...(args === undefined ? {} : { args }),
            ...(url === undefined ? {} : { url }),
            ...(envSecretRefs === undefined ? {} : { envSecretRefs }),
            ...(allowedStages === undefined ? {} : { allowedStages }),
        });
    }
    return result;
}
function applyStageMap(rawMap, path, stages, rejections) {
    if (rawMap === undefined) {
        return;
    }
    if (!acceptsObject(rawMap, path, path, rejections))
        return;
    for (const [stageId, value] of acceptedStageEntries(rawMap, path, rejections)) {
        const canonicalId = normalizeStageKey(stageId);
        stages[canonicalId] = parseSingleExecutionStage(path, stageId, value, stages[canonicalId] ?? {}, rejections);
    }
}
export function parseExecutionSeam(raw, rejections) {
    const defaults = DEFAULT_AUTOMATION_CONFIG.execution;
    if (raw === undefined) {
        return defaults;
    }
    if (!acceptsObject(raw, "execution", "execution", rejections))
        return defaults;
    rejectUnknownKeys(raw, EXECUTION_KEYS, "execution", rejections, "execution property");
    const defaultHarness = readOptionalEnumValue(raw.defaultHarness, "execution.defaultHarness", HARNESS_SPEC, rejections) ?? defaults.defaultHarness;
    const harnesses = readEnumList(raw.harnesses, "execution.harnesses", HARNESS_SPEC, rejections) ??
        defaults.harnesses;
    const stages = buildCanonicalExecutionStages(defaults.stages);
    applyStageMap(raw.stageOverrides, "execution.stageOverrides", stages, rejections);
    applyStageMap(raw.stages, "execution.stages", stages, rejections);
    const promptOverrides = readStringMap(raw.promptOverrides, defaults.promptOverrides, "execution.promptOverrides", rejections);
    return {
        defaultHarness,
        harnesses,
        mcpServers: parseMcpServerList(raw.mcpServers, rejections),
        stages,
        promptOverrides,
    };
}

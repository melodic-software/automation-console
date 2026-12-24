import { NON_EMPTY_TEXT, parseSection, readBoolean, readOneOf, readShapedText, readStringArray, readWhen, unknownKeyMessage, } from "./validators.js";
const VALID_CODEQL_LANGUAGES = new Set([
    "actions",
    "csharp",
    "go",
    "javascript-typescript",
    "python",
]);
function parseCodeqlLanguageItem(item, index, seen, rejections) {
    const itemPath = `checks.codeql.languages[${index}]`;
    if (typeof item !== "string" || !VALID_CODEQL_LANGUAGES.has(item)) {
        rejections.push({
            path: itemPath,
            message: 'Expected CodeQL language to be "actions", "csharp", "go", "javascript-typescript", or "python"',
            code: "invalid-enum",
        });
        return undefined;
    }
    const lang = item;
    if (seen.has(lang)) {
        rejections.push({
            path: itemPath,
            message: `Duplicate CodeQL language '${lang}'`,
            code: "duplicate-item",
        });
        return undefined;
    }
    seen.add(lang);
    return lang;
}
function parseCodeqlLanguages(value, path, rejections) {
    if (!Array.isArray(value) || value.length === 0) {
        rejections.push({
            path,
            message: "Expected non-empty array of CodeQL languages",
            code: "invalid-array",
        });
        return undefined;
    }
    const seen = new Set();
    const languages = [];
    for (let i = 0; i < value.length; i += 1) {
        const lang = parseCodeqlLanguageItem(value[i], i, seen, rejections);
        if (lang !== undefined)
            languages.push(lang);
    }
    return languages;
}
const readTextList = (value, path, rejections) => readStringArray(value, path, rejections, { mayRepeat: true, item: NON_EMPTY_TEXT });
const readText = (value, path, rejections) => readShapedText(value, path, NON_EMPTY_TEXT, rejections);
const isCount = (value) => typeof value === "number" && Number.isInteger(value) && value >= 0;
const CODEQL_READERS = {
    languages: parseCodeqlLanguages,
    minRateLimitRemaining: readWhen(isCount, "Expected integer >= 0", "invalid-integer"),
    maxAgeDays: readWhen((value) => typeof value === "number" && Number.isFinite(value) && value > 0, "Expected positive number", "invalid-number"),
};
const PR_CONTRACT_READERS = {
    draft: readOneOf(["allow", "refuse"]),
    exemptAuthors: readTextList,
    enforceHoldLabel: readBoolean,
    allowForks: readBoolean,
    holdLabel: readText,
    titleMode: readOneOf(["enforce", "off"]),
    types: readTextList,
    requireScope: readBoolean,
    doNotMergeLabel: readText,
    linkageLabel: readText,
    linkageMode: readOneOf(["advisory", "enforce", "off"]),
    issueRefPattern: readText,
    prTemplatePath: readText,
    rateLimitWaitSeconds: readWhen((value) => isCount(value) && value <= 3600, "Expected integer from 0 to 3600", "invalid-integer"),
};
export const parseCodeqlChecksConfig = (raw, rejections) => parseSection(raw, "checks.codeql", CODEQL_READERS, (key) => unknownKeyMessage("codeql property", key), rejections);
export const parsePrContractChecksConfig = (raw, rejections) => parseSection(raw, "checks.prContract", PR_CONTRACT_READERS, (key) => unknownKeyMessage("prContract property", key), rejections);

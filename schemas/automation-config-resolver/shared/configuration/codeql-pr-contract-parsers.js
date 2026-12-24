import { readStringArray, repeatedItemMessage } from "./list-readers.js";
import { DEFAULT_THEN_APPLIES, ENTRY_IN_USE, NON_EMPTY_TEXT, NUMBER_IN_RANGE, parseSection, readBoolean, readEnumValue, readInteger, readOneOf, readShapedText, readWhen, rejectFound, unknownKeyMessage, } from "./validators.js";
const CODEQL_LANGUAGE_SPEC = {
    allowed: [
        "actions",
        "csharp",
        "go",
        "javascript-typescript",
        "python",
    ],
    label: "CodeQL language",
    notAFix: ENTRY_IN_USE,
};
function parseCodeqlLanguageItem(item, index, seen, rejections) {
    const itemPath = `checks.codeql.languages[${index}]`;
    const lang = readEnumValue(item, itemPath, CODEQL_LANGUAGE_SPEC, rejections);
    if (lang === undefined)
        return undefined;
    if (seen.has(lang)) {
        rejections.push({
            path: itemPath,
            message: repeatedItemMessage(lang, itemPath),
            code: "duplicate-item",
        });
        return undefined;
    }
    seen.add(lang);
    return lang;
}
function parseCodeqlLanguages(value, path, rejections) {
    if (!Array.isArray(value) || value.length === 0) {
        return rejectFound(value, path, {
            expected: "a list of at least one CodeQL language",
            fix: `list any of ${CODEQL_LANGUAGE_SPEC.allowed.join(", ")} in square brackets`,
            notAFix: DEFAULT_THEN_APPLIES,
            code: "invalid-array",
        }, rejections);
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
const CODEQL_READERS = {
    languages: parseCodeqlLanguages,
    minRateLimitRemaining: readInteger({ min: 0 }),
    maxAgeDays: readWhen((value) => typeof value === "number" && Number.isFinite(value) && value > 0, { ...NUMBER_IN_RANGE, expected: "a number above 0", code: "invalid-number" }),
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
    rateLimitWaitSeconds: readInteger({ min: 0, max: 3600 }),
};
export const parseCodeqlChecksConfig = (raw, rejections) => parseSection(raw, "checks.codeql", CODEQL_READERS, (key) => unknownKeyMessage("codeql property", key), rejections);
export const parsePrContractChecksConfig = (raw, rejections) => parseSection(raw, "checks.prContract", PR_CONTRACT_READERS, (key) => unknownKeyMessage("prContract property", key), rejections);

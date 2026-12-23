import { isPlainObject } from "./validators.js";
const VALID_CODEQL_LANGUAGES = new Set([
    "actions",
    "csharp",
    "go",
    "javascript-typescript",
    "python",
]);
const VALID_DRAFT_POLICIES = new Set([
    "allow",
    "refuse",
]);
const VALID_LINKAGE_MODES = new Set([
    "advisory",
    "enforce",
]);
const PR_CONTRACT_BOOLEAN_KEYS = new Set([
    "enforceHoldLabel",
    "allowForks",
    "requireScope",
]);
const PR_CONTRACT_STRING_KEYS = new Set([
    "holdLabel",
    "doNotMergeLabel",
    "linkageLabel",
    "issueRefPattern",
    "prTemplatePath",
]);
const PR_CONTRACT_STRING_ARRAY_KEYS = new Set(["exemptAuthors", "types"]);
function parseCodeqlLanguageItem(item, index, seen, rejections) {
    const itemPath = `checks.codeql.languages[${index}]`;
    if (typeof item !== "string" ||
        !VALID_CODEQL_LANGUAGES.has(item)) {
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
function parseCodeqlLanguages(value, rejections) {
    if (!Array.isArray(value) || value.length === 0) {
        rejections.push({
            path: "checks.codeql.languages",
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
function parseCodeqlField(key, value, out, rejections) {
    const fieldPath = `checks.codeql.${key}`;
    if (key === "languages") {
        const languages = parseCodeqlLanguages(value, rejections);
        if (languages !== undefined)
            out.languages = languages;
        return;
    }
    if (key === "minRateLimitRemaining") {
        if (typeof value === "number" && Number.isInteger(value) && value >= 0) {
            out.minRateLimitRemaining = value;
            return;
        }
        rejections.push({
            path: fieldPath,
            message: "Expected integer >= 0",
            code: "invalid-integer",
        });
        return;
    }
    if (key === "maxAgeDays") {
        if (typeof value === "number" && Number.isFinite(value) && value > 0) {
            out.maxAgeDays = value;
            return;
        }
        rejections.push({
            path: fieldPath,
            message: "Expected positive number",
            code: "invalid-number",
        });
        return;
    }
    rejections.push({
        path: fieldPath,
        message: `Unknown codeql property '${key}'`,
        code: "unknown-property",
    });
}
export function parseCodeqlChecksConfig(raw, rejections) {
    if (raw === undefined)
        return undefined;
    if (!isPlainObject(raw)) {
        rejections.push({
            path: "checks.codeql",
            message: "Expected checks.codeql to be an object",
            code: "invalid-object",
        });
        return undefined;
    }
    const out = {};
    for (const [key, value] of Object.entries(raw)) {
        if (value !== undefined) {
            parseCodeqlField(key, value, out, rejections);
        }
    }
    return out;
}
function parseNonEmptyStringArray(value, fieldPath, rejections) {
    if (!Array.isArray(value)) {
        rejections.push({
            path: fieldPath,
            message: "Expected array of non-empty strings",
            code: "invalid-string-array",
        });
        return undefined;
    }
    const items = [];
    for (let i = 0; i < value.length; i += 1) {
        const item = value[i];
        if (typeof item !== "string" || item.length === 0) {
            rejections.push({
                path: `${fieldPath}[${i}]`,
                message: "Expected non-empty string",
                code: "invalid-string",
            });
            continue;
        }
        items.push(item);
    }
    return items;
}
function parsePrContractSpecialField(key, value, out, rejections) {
    const fieldPath = `checks.prContract.${key}`;
    if (key === "draft") {
        if (typeof value === "string" &&
            VALID_DRAFT_POLICIES.has(value)) {
            out.draft = value;
        }
        else {
            rejections.push({
                path: fieldPath,
                message: 'Expected "allow" or "refuse"',
                code: "invalid-enum",
            });
        }
        return true;
    }
    if (key === "linkageMode") {
        if (typeof value === "string" &&
            VALID_LINKAGE_MODES.has(value)) {
            out.linkageMode = value;
        }
        else {
            rejections.push({
                path: fieldPath,
                message: 'Expected "advisory" or "enforce"',
                code: "invalid-enum",
            });
        }
        return true;
    }
    if (key === "rateLimitWaitSeconds") {
        if (typeof value === "number" &&
            Number.isInteger(value) &&
            value >= 0 &&
            value <= 3600) {
            out.rateLimitWaitSeconds = value;
        }
        else {
            rejections.push({
                path: fieldPath,
                message: "Expected integer from 0 to 3600",
                code: "invalid-integer",
            });
        }
        return true;
    }
    return false;
}
function parsePrContractField(key, value, out, rejections) {
    if (parsePrContractSpecialField(key, value, out, rejections)) {
        return;
    }
    const fieldPath = `checks.prContract.${key}`;
    if (PR_CONTRACT_BOOLEAN_KEYS.has(key)) {
        if (typeof value === "boolean") {
            out[key] = value;
            return;
        }
        rejections.push({
            path: fieldPath,
            message: "Expected boolean value",
            code: "invalid-boolean",
        });
        return;
    }
    if (PR_CONTRACT_STRING_KEYS.has(key)) {
        if (typeof value === "string" && value.length > 0) {
            out[key] = value;
            return;
        }
        rejections.push({
            path: fieldPath,
            message: "Expected non-empty string",
            code: "invalid-string",
        });
        return;
    }
    if (PR_CONTRACT_STRING_ARRAY_KEYS.has(key)) {
        const parsed = parseNonEmptyStringArray(value, fieldPath, rejections);
        if (parsed !== undefined)
            out[key] = parsed;
        return;
    }
    rejections.push({
        path: fieldPath,
        message: `Unknown prContract property '${key}'`,
        code: "unknown-property",
    });
}
export function parsePrContractChecksConfig(raw, rejections) {
    if (raw === undefined)
        return undefined;
    if (!isPlainObject(raw)) {
        rejections.push({
            path: "checks.prContract",
            message: "Expected checks.prContract to be an object",
            code: "invalid-object",
        });
        return undefined;
    }
    const out = {};
    for (const [key, value] of Object.entries(raw)) {
        if (value !== undefined) {
            parsePrContractField(key, value, out, rejections);
        }
    }
    return out;
}

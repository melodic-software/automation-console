import { isPlainObject } from "../kernel/index.js";
export const STATIC_ANALYSIS_MODES = [
    "auto",
    "enforcing",
    "advisory",
];
export class ConfigValidationError extends Error {
    rejections;
    constructor(rejections, message) {
        const summary = message ??
            `Automation configuration invalid (${rejections.length} rejection(s)): ${rejections.map((r) => `${r.path}: ${r.message}`).join("; ")}`;
        super(summary);
        this.name = "ConfigValidationError";
        this.rejections = rejections;
    }
}
export { isPlainObject };
export const unknownKeyMessage = (label, key, hint) => `Unknown ${label} "${key}"${hint === undefined ? "" : ` (${hint})`}. Fix: spell it as schemas/v1/automation.schema.json in melodic-software/ci-workflows does, or delete it. Not a fix: moving it elsewhere in the file`;
export function rejectUnknownKeys(raw, allowed, pathPrefix, rejections, label = "configuration property") {
    for (const key of Object.keys(raw)) {
        if (!allowed.has(key)) {
            rejections.push({
                path: `${pathPrefix}.${key}`,
                message: unknownKeyMessage(label, key),
                code: "unknown-property",
            });
        }
    }
}
export function readOptionalBoolean(obj, key, pathPrefix, rejections) {
    const value = obj[key];
    return value === undefined ? undefined : readBoolean(value, `${pathPrefix}.${key}`, rejections);
}
export function readOptionalString(obj, key, pathPrefix, rejections) {
    return readShapedText(obj[key], `${pathPrefix}.${key}`, NON_EMPTY_TEXT, rejections)?.trim();
}
export const DEFAULT_THEN_APPLIES = "deleting the setting, because the default then applies";
export const ENTRY_IN_USE = "a placeholder, or deleting an entry that is in use";
export const describeFound = (value) => value === undefined ? "nothing" : JSON.stringify(value);
export function readEnumValue(value, path, spec, rejections) {
    const known = spec.allowed.find((item) => item === value);
    if (known === undefined) {
        const otherFix = spec.otherFix === undefined ? "" : `, or ${spec.otherFix}`;
        rejections.push({
            path,
            message: `Invalid ${spec.label}: found ${describeFound(value)}. Fix: use one of ${spec.allowed.join(", ")}${otherFix}. Not a fix: ${spec.notAFix}`,
            code: "invalid-enum",
        });
    }
    return known;
}
export function readOptionalEnumValue(value, path, spec, rejections) {
    return value === undefined ? undefined : readEnumValue(value, path, spec, rejections);
}
export function readObject(value, path, label, rejections) {
    if (isPlainObject(value))
        return value;
    const found = Array.isArray(value) ? "a list" : describeFound(value);
    rejections.push({
        path,
        message: `Expected ${label} to be an object, found ${found}. Fix: write its settings in braces, as schemas/v1/automation.schema.json in melodic-software/ci-workflows names them. Not a fix: deleting it, because none of its settings then apply`,
        code: "invalid-object",
    });
    return undefined;
}
export const readWhen = (accepts, message, code) => (value, path, rejections) => {
    if (accepts(value))
        return value;
    rejections.push({ path, message, code });
    return undefined;
};
const booleanReader = (advice) => (value, path, rejections) => {
    if (typeof value === "boolean")
        return value;
    rejections.push({
        path,
        message: `Expected true or false, found ${describeFound(value)}. ${advice}`,
        code: "invalid-boolean",
    });
    return undefined;
};
export const readBoolean = booleanReader(`Fix: write true or false without quotes. Not a fix: ${DEFAULT_THEN_APPLIES}`);
export const readCheckSwitch = booleanReader("Fix: write true without quotes, and correct what the check reports. Not a fix: false without its reason");
export const readOneOf = (allowed) => readWhen((value) => allowed.some((item) => item === value), `Expected ${allowed.map((item) => `"${item}"`).join(" or ")}`, "invalid-enum");
export function parseSection(raw, path, readers, unknownMessage, rejections) {
    if (raw === undefined)
        return undefined;
    if (!isPlainObject(raw)) {
        rejections.push({
            path,
            message: `Expected ${path} to be an object`,
            code: "invalid-object",
        });
        return undefined;
    }
    const out = {};
    for (const [key, value] of Object.entries(raw)) {
        if (value === undefined)
            continue;
        const fieldPath = `${path}.${key}`;
        if (!Object.hasOwn(readers, key)) {
            rejections.push({ path: fieldPath, message: unknownMessage(key), code: "unknown-property" });
            continue;
        }
        const parsed = readers[key](value, fieldPath, rejections);
        if (parsed !== undefined)
            out[key] = parsed;
    }
    return out;
}
export function readOptionalInteger(obj, key, pathPrefix, rejections, { min, max }) {
    const value = obj[key];
    if (value === undefined) {
        return undefined;
    }
    if (typeof value !== "number" ||
        !Number.isInteger(value) ||
        value < min ||
        value > (max ?? value)) {
        const range = max === undefined ? `of ${min} or more` : `from ${min} to ${max}`;
        rejections.push({
            path: `${pathPrefix}.${key}`,
            message: `Expected a whole number ${range}, found ${describeFound(value)}. Fix: use a number in that range. Not a fix: ${DEFAULT_THEN_APPLIES}`,
            code: "invalid-integer",
        });
        return undefined;
    }
    return value;
}
export const isNonBlankString = (value) => typeof value === "string" && value.trim() !== "";
export const isAddress = (value) => typeof value === "string" && !/\s/u.test(value) && URL.canParse(value);
export const KEBAB_CASE = {
    pattern: /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u,
    description: "lower-case words joined by single hyphens",
};
export const NON_EMPTY_TEXT = {
    pattern: /\S/u,
    description: "text with at least one character that is not a space",
};
export function readRequiredText(value, path, { pattern, description }, notAFix, rejections) {
    if (typeof value === "string" && pattern.test(value))
        return value;
    rejections.push({
        path,
        message: `Expected ${description}, found ${describeFound(value)}. Fix: write it in that form. Not a fix: ${notAFix}`,
        code: "invalid-string",
    });
    return undefined;
}
export function readShapedText(value, path, shape, rejections) {
    return value === undefined
        ? undefined
        : readRequiredText(value, path, shape, DEFAULT_THEN_APPLIES, rejections);
}
export const COMMAND_RULES = { minItems: 1, mayRepeat: true };
export function readOptionalStringArray(obj, key, pathPrefix, rejections, rules) {
    const value = obj[key];
    return value === undefined
        ? undefined
        : readStringArray(value, `${pathPrefix}.${key}`, rejections, rules);
}
export function readStringArray(value, path, rejections, { minItems = 0, mayRepeat = false, item: itemShape } = {}) {
    const reject = (at, message, code) => {
        rejections.push({ path: at, message, code });
        return undefined;
    };
    if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
        return reject(path, `Expected a list of texts. Fix: write each item as text inside one pair of square brackets. Not a fix: ${DEFAULT_THEN_APPLIES}`, "invalid-string-array");
    }
    if (value.length < minItems) {
        return reject(path, "Expected at least one item, found an empty list. Fix: add an item, or delete the setting if it is optional. Not a fix: an item that names nothing", "invalid-string-array");
    }
    const blank = value.findIndex((item) => !isNonBlankString(item));
    if (blank >= 0) {
        return reject(`${path}[${blank}]`, "Expected text, found an empty item. Fix: write the missing text, or delete the item. Not a fix: a placeholder", "invalid-string");
    }
    const repeated = value.findIndex((item, index) => value.indexOf(item) !== index);
    if (!mayRepeat && repeated >= 0) {
        return reject(`${path}[${repeated}]`, `${JSON.stringify(value[repeated])} is already in the list. Fix: delete one of the two. Not a fix: another spelling of the same item`, "duplicate-items");
    }
    return itemShape === undefined
        ? value.map((item) => item.trim())
        : value.flatMap((item, index) => readRequiredText(item, `${path}[${index}]`, itemShape, ENTRY_IN_USE, rejections) ?? []);
}
export function readEnumList(value, path, spec, rejections) {
    if (value === undefined)
        return undefined;
    if (!Array.isArray(value) || new Set(value).size !== value.length) {
        rejections.push({
            path,
            message: `Expected a list that names each ${spec.label} once. Fix: list any of ${spec.allowed.join(", ")} in square brackets. Not a fix: ${spec.notAFix}`,
            code: "invalid-array",
        });
        return undefined;
    }
    return value.flatMap((item, index) => readEnumValue(item, `${path}[${index}]`, spec, rejections) ?? []);
}
export function requireSchemaVersion(value, rejections) {
    if (value === 1)
        return;
    rejections.push({
        path: "schemaVersion",
        message: `Expected "schemaVersion": 1, found ${describeFound(value)}. Fix: write the file as schemas/v1/automation.schema.json in melodic-software/ci-workflows describes and set "schemaVersion": 1. Not a fix: changing only the number while other settings follow another version`,
        code: "invalid-schema-version",
    });
}
export function validateRawRootObject(raw, rejections) {
    if (!isPlainObject(raw)) {
        rejections.push({
            path: "$",
            message: "Configuration root must be a JSON object",
            code: "invalid-root",
        });
        return false;
    }
    return true;
}

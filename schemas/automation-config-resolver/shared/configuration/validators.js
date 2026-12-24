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
export function rejectKeysOutside(raw, allowed, pathPrefix, rejections, messageFor) {
    for (const key of Object.keys(raw)) {
        if (!allowed.has(key)) {
            rejections.push({
                path: `${pathPrefix}.${key}`,
                message: messageFor(key),
                code: "unknown-property",
            });
        }
    }
}
export function rejectUnknownKeys(raw, allowed, pathPrefix, rejections, label = "configuration property") {
    rejectKeysOutside(raw, allowed, pathPrefix, rejections, (key) => unknownKeyMessage(label, key));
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
const PLACES_FOR_A_SECRET = [
    /^\$$/u,
    /^secrets\b/u,
    /^execution$/u,
    /^execution\.mcpServers\b(?!\[\d+\]\.(?:name|transport)$)/u,
    /^checks\.customChecks(?:\[\d+\])?$/u,
    /^conventions\.standardsRepository$/u,
    /\.command$/u,
];
export function describeFound(value, path) {
    if (value === undefined)
        return "nothing";
    if (Array.isArray(value))
        return `a list with ${value.length} item(s)`;
    if (isPlainObject(value))
        return `an object with ${Object.keys(value).length} key(s)`;
    return PLACES_FOR_A_SECRET.some((place) => place.test(path))
        ? "a value that is hidden because it may be a secret"
        : JSON.stringify(value);
}
export function rejectFound(value, path, { expected, fix, notAFix, code }, rejections) {
    rejections.push({
        path,
        message: `Expected ${expected}, found ${describeFound(value, path)}. Fix: ${fix}. Not a fix: ${notAFix}`,
        code,
    });
}
export function readEnumValue(value, path, spec, rejections) {
    const known = spec.allowed.find((item) => item === value);
    if (known === undefined) {
        const otherFix = spec.otherFix === undefined ? "" : `, or ${spec.otherFix}`;
        rejections.push({
            path,
            message: `Invalid ${spec.label}: found ${describeFound(value, path)}. Fix: use one of ${spec.allowed.join(", ")}${otherFix}. Not a fix: ${spec.notAFix}`,
            code: "invalid-enum",
        });
    }
    return known;
}
export function readOptionalEnumValue(value, path, spec, rejections) {
    return value === undefined ? undefined : readEnumValue(value, path, spec, rejections);
}
export function acceptsObject(value, path, label, rejections) {
    if (isPlainObject(value))
        return true;
    rejectFound(value, path, {
        expected: `${label} to be an object`,
        fix: "write its settings in braces, as schemas/v1/automation.schema.json in melodic-software/ci-workflows names them",
        notAFix: "deleting it, because none of its settings then apply",
        code: "invalid-object",
    }, rejections);
    return false;
}
export const readObject = (value, path, label, rejections) => acceptsObject(value, path, label, rejections) ? value : undefined;
export const readWhen = (accepts, rule) => (value, path, rejections) => accepts(value) ? value : rejectFound(value, path, rule, rejections);
const booleanReader = (advice) => (value, path, rejections) => {
    if (typeof value === "boolean")
        return value;
    rejections.push({
        path,
        message: `Expected true or false, found ${describeFound(value, path)}. ${advice}`,
        code: "invalid-boolean",
    });
    return undefined;
};
export const readBoolean = booleanReader(`Fix: write true or false without quotes. Not a fix: ${DEFAULT_THEN_APPLIES}`);
export const readCheckSwitch = booleanReader("Fix: write true without quotes, and correct what the check reports. Not a fix: false without its reason");
export const readOneOf = (allowed) => readWhen((value) => allowed.some((item) => item === value), {
    expected: allowed.map((item) => `"${item}"`).join(" or "),
    fix: "use one of these values",
    notAFix: DEFAULT_THEN_APPLIES,
    code: "invalid-enum",
});
export function parseSection(raw, path, readers, unknownMessage, rejections) {
    if (raw === undefined)
        return undefined;
    if (!acceptsObject(raw, path, path, rejections))
        return undefined;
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
export const NUMBER_IN_RANGE = {
    fix: "use a number in that range",
    notAFix: DEFAULT_THEN_APPLIES,
};
export const readInteger = ({ min, max }) => readWhen((value) => typeof value === "number" &&
    Number.isInteger(value) &&
    value >= min &&
    value <= (max ?? value), {
    ...NUMBER_IN_RANGE,
    expected: `a whole number ${max === undefined ? `of ${min} or more` : `from ${min} to ${max}`}`,
    code: "invalid-integer",
});
export function readOptionalInteger(obj, key, pathPrefix, rejections, range) {
    const value = obj[key];
    return value === undefined
        ? undefined
        : readInteger(range)(value, `${pathPrefix}.${key}`, rejections);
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
    return rejectFound(value, path, { expected: description, fix: "write it in that form", notAFix, code: "invalid-string" }, rejections);
}
export function readShapedText(value, path, shape, rejections) {
    return value === undefined
        ? undefined
        : readRequiredText(value, path, shape, DEFAULT_THEN_APPLIES, rejections);
}
export function requireSchemaVersion(value, rejections) {
    if (value === 1)
        return;
    rejections.push({
        path: "schemaVersion",
        message: `Expected "schemaVersion": 1, found ${describeFound(value, "schemaVersion")}. Fix: write the file as schemas/v1/automation.schema.json in melodic-software/ci-workflows describes and set "schemaVersion": 1. Not a fix: changing only the number while other settings follow another version`,
        code: "invalid-schema-version",
    });
}
export function validateRawRootObject(raw, rejections) {
    if (isPlainObject(raw))
        return true;
    rejectFound(raw, "$", {
        expected: "the file to hold one JSON object",
        fix: "write every setting inside one pair of braces, as schemas/v1/automation.schema.json in melodic-software/ci-workflows names them",
        notAFix: "an empty pair of braces, because schemaVersion is required",
        code: "invalid-root",
    }, rejections);
    return false;
}

import { isPlainObject, } from "../kernel/index.js";
export const STATIC_ANALYSIS_MODES = new Set(["auto", "enforcing", "advisory"]);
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
    if (value === undefined) {
        return undefined;
    }
    if (typeof value !== "boolean") {
        rejections.push({
            path: `${pathPrefix}.${key}`,
            message: "Expected boolean value",
            code: "invalid-boolean",
        });
        return undefined;
    }
    return value;
}
export function readOptionalString(obj, key, pathPrefix, rejections) {
    const value = obj[key];
    if (value === undefined) {
        return undefined;
    }
    if (typeof value !== "string" || value.trim().length === 0) {
        rejections.push({
            path: `${pathPrefix}.${key}`,
            message: "Expected non-empty string",
            code: "invalid-string",
        });
        return undefined;
    }
    return value.trim();
}
export function readOptionalEnum(obj, key, pathPrefix, spec, rejections) {
    const value = readOptionalString(obj, key, pathPrefix, rejections);
    if (value === undefined)
        return undefined;
    if (spec.allowed.has(value))
        return value;
    rejections.push({
        path: `${pathPrefix}.${key}`,
        message: spec.message,
        code: "invalid-enum",
    });
    return undefined;
}
export const DEFAULT_THEN_APPLIES = "deleting the setting, because the default then applies";
const describeFound = (value) => value === undefined ? "nothing" : JSON.stringify(value);
export function readEnumValue(value, path, spec, rejections) {
    const known = spec.allowed.find((item) => item === value);
    if (known === undefined) {
        rejections.push({
            path,
            message: `Invalid ${spec.label}: found ${describeFound(value)}. Fix: use one of ${spec.allowed.join(", ")}. Not a fix: ${spec.notAFix}`,
            code: "invalid-enum",
        });
    }
    return known;
}
export function readOptionalEnumValue(value, path, spec, rejections) {
    return value === undefined
        ? undefined
        : readEnumValue(value, path, spec, rejections);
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
export function readOptionalPositiveInt(obj, key, pathPrefix, rejections, min = 0) {
    const value = obj[key];
    if (value === undefined) {
        return undefined;
    }
    if (typeof value !== "number" || !Number.isInteger(value) || value < min) {
        rejections.push({
            path: `${pathPrefix}.${key}`,
            message: `Expected integer >= ${min}`,
            code: "invalid-integer",
        });
        return undefined;
    }
    return value;
}
export function readOptionalStringArray(obj, key, pathPrefix, rejections, message = "Expected array of strings") {
    const value = obj[key];
    if (value === undefined) {
        return undefined;
    }
    if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
        rejections.push({
            path: `${pathPrefix}.${key}`,
            message,
            code: "invalid-string-array",
        });
        return undefined;
    }
    return value.map((item) => item.trim()).filter((item) => item.length > 0);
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

import { DEFAULT_THEN_APPLIES, isPlainObject, readObject, readOptionalBoolean, readOptionalEnumValue, readOptionalPositiveInt, rejectUnknownKeys, } from "./validators.js";
const CONVENTIONS_KEYS = new Set([
    "standardsRepository",
    "sourceControl",
    "commentPolicy",
    "ecosystems",
]);
const SOURCE_CONTROL_KEYS = new Set([
    "subjectPattern",
    "prTitlePattern",
    "worktreeRegenerableFolders",
    "contentScanExempt",
    "workspaceEnvironmentDown",
]);
const COMMENT_POLICY_KEYS = new Set([
    "posture",
    "lint",
    "keepList",
    "classCMaxLines",
    "adrDir",
    "docScope",
    "docMaxLines",
    "allow",
    "exclude",
    "keepOpening",
]);
const COMMENT_POSTURES = ["explanatory", "necessary", "none"];
const COMMENT_LINT_MODES = ["off", "report", "block"];
const COMMENT_DOC_SCOPES = ["all", "public", "none"];
function readNonEmptyString(obj, key, pathPrefix, rejections) {
    const value = obj[key];
    if (value === undefined)
        return undefined;
    if (typeof value !== "string" || value.length === 0) {
        rejections.push({
            path: `${pathPrefix}.${key}`,
            message: "Expected non-empty string",
            code: "invalid-string",
        });
        return undefined;
    }
    return value;
}
function readUniqueStringArray(obj, key, pathPrefix, rejections) {
    const value = obj[key];
    if (value === undefined)
        return undefined;
    const fieldPath = `${pathPrefix}.${key}`;
    if (!Array.isArray(value) ||
        value.some((item) => typeof item !== "string" || item.length === 0)) {
        rejections.push({
            path: fieldPath,
            message: "Expected array of non-empty strings",
            code: "invalid-string-array",
        });
        return undefined;
    }
    if (new Set(value).size !== value.length) {
        rejections.push({
            path: fieldPath,
            message: "Expected array of distinct non-empty strings",
            code: "duplicate-items",
        });
        return undefined;
    }
    return Object.freeze([...value]);
}
function assignDefined(target, key, value) {
    if (value !== undefined)
        target[key] = value;
}
function parseSourceControlConventions(raw, rejections) {
    if (raw === undefined)
        return undefined;
    const prefix = "conventions.sourceControl";
    const obj = readObject(raw, prefix, "sourceControl", rejections);
    if (obj === undefined)
        return undefined;
    rejectUnknownKeys(obj, SOURCE_CONTROL_KEYS, prefix, rejections, "sourceControl property");
    const parsed = {};
    for (const key of ["subjectPattern", "prTitlePattern"]) {
        assignDefined(parsed, key, readNonEmptyString(obj, key, prefix, rejections));
    }
    for (const key of ["worktreeRegenerableFolders", "contentScanExempt"]) {
        assignDefined(parsed, key, readUniqueStringArray(obj, key, prefix, rejections));
    }
    assignDefined(parsed, "workspaceEnvironmentDown", readOptionalBoolean(obj, "workspaceEnvironmentDown", prefix, rejections));
    return Object.freeze(parsed);
}
function parseCommentPolicyConventions(raw, rejections) {
    if (raw === undefined)
        return undefined;
    const prefix = "conventions.commentPolicy";
    const obj = readObject(raw, prefix, "commentPolicy", rejections);
    if (obj === undefined)
        return undefined;
    rejectUnknownKeys(obj, COMMENT_POLICY_KEYS, prefix, rejections, "commentPolicy property");
    const parsed = {};
    assignDefined(parsed, "posture", readOptionalEnumValue(obj.posture, `${prefix}.posture`, {
        allowed: COMMENT_POSTURES,
        label: "commentPolicy posture",
        notAFix: DEFAULT_THEN_APPLIES,
    }, rejections));
    assignDefined(parsed, "lint", readOptionalEnumValue(obj.lint, `${prefix}.lint`, {
        allowed: COMMENT_LINT_MODES,
        label: "commentPolicy lint mode",
        notAFix: DEFAULT_THEN_APPLIES,
    }, rejections));
    assignDefined(parsed, "docScope", readOptionalEnumValue(obj.docScope, `${prefix}.docScope`, {
        allowed: COMMENT_DOC_SCOPES,
        label: "commentPolicy docScope",
        notAFix: DEFAULT_THEN_APPLIES,
    }, rejections));
    for (const key of ["keepList", "adrDir"]) {
        assignDefined(parsed, key, readNonEmptyString(obj, key, prefix, rejections));
    }
    for (const key of ["classCMaxLines", "docMaxLines"]) {
        assignDefined(parsed, key, readOptionalPositiveInt(obj, key, prefix, rejections, 1));
    }
    for (const key of ["allow", "exclude", "keepOpening"]) {
        assignDefined(parsed, key, readUniqueStringArray(obj, key, prefix, rejections));
    }
    return Object.freeze(parsed);
}
function parseEcosystemConventions(raw, rejections) {
    if (raw === undefined)
        return undefined;
    const obj = readObject(raw, "conventions.ecosystems", "ecosystems", rejections);
    if (obj === undefined)
        return undefined;
    const parsed = {};
    for (const [ecosystem, entry] of Object.entries(obj)) {
        if (!isPlainObject(entry)) {
            rejections.push({
                path: `conventions.ecosystems.${ecosystem}`,
                message: `Expected conventions.ecosystems.${ecosystem} to be an object`,
                code: "invalid-object",
            });
            continue;
        }
        parsed[ecosystem] = Object.freeze({ ...entry });
    }
    return Object.freeze(parsed);
}
export function parseConventionsConfig(raw, rejections) {
    if (raw === undefined)
        return undefined;
    const obj = readObject(raw, "conventions", "conventions", rejections);
    if (obj === undefined)
        return undefined;
    rejectUnknownKeys(obj, CONVENTIONS_KEYS, "conventions", rejections, "conventions property");
    const parsed = {};
    assignDefined(parsed, "standardsRepository", readNonEmptyString(obj, "standardsRepository", "conventions", rejections));
    assignDefined(parsed, "sourceControl", parseSourceControlConventions(obj.sourceControl, rejections));
    assignDefined(parsed, "commentPolicy", parseCommentPolicyConventions(obj.commentPolicy, rejections));
    assignDefined(parsed, "ecosystems", parseEcosystemConventions(obj.ecosystems, rejections));
    return Object.freeze(parsed);
}

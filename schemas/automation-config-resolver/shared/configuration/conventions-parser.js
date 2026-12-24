import { readOptionalStringArray } from "./list-readers.js";
import { acceptsObject, DEFAULT_THEN_APPLIES, NON_EMPTY_TEXT, readObject, readOptionalBoolean, readOptionalEnumValue, readOptionalInteger, readShapedText, rejectUnknownKeys, } from "./validators.js";
const CONVENTIONS_KEYS = new Set([
    "home",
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
    "docScope",
    "docMaxLines",
    "allow",
    "exclude",
    "keepOpening",
]);
const CONVENTIONS_HOME = {
    pattern: /^(?:[A-Za-z0-9_-][A-Za-z0-9._-]*|\.[A-Za-z0-9_-][A-Za-z0-9._-]*)(?:\/(?:[A-Za-z0-9_-][A-Za-z0-9._-]*|\.[A-Za-z0-9_-][A-Za-z0-9._-]*))*$/u,
    description: 'a repo-relative convention home directory (e.g. "config" or "docs/conventions")',
};
const STANDARDS_REPOSITORY = {
    pattern: /^(?:[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+|none|false)$/u,
    description: '<owner>/<repo> of the standards repository, "none" or "false"',
};
const TEXT_ITEMS = { item: NON_EMPTY_TEXT };
const COMMENT_POSTURES = ["explanatory", "necessary", "none"];
const COMMENT_LINT_MODES = ["off", "report", "block"];
const COMMENT_DOC_SCOPES = ["all", "public", "none"];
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
        assignDefined(parsed, key, readShapedText(obj[key], `${prefix}.${key}`, NON_EMPTY_TEXT, rejections));
    }
    for (const key of ["worktreeRegenerableFolders", "contentScanExempt"]) {
        assignDefined(parsed, key, readOptionalStringArray(obj, key, prefix, rejections, TEXT_ITEMS));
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
    assignDefined(parsed, "keepList", readShapedText(obj.keepList, `${prefix}.keepList`, NON_EMPTY_TEXT, rejections));
    for (const key of ["classCMaxLines", "docMaxLines"]) {
        assignDefined(parsed, key, readOptionalInteger(obj, key, prefix, rejections, { min: 1 }));
    }
    for (const key of ["allow", "exclude", "keepOpening"]) {
        assignDefined(parsed, key, readOptionalStringArray(obj, key, prefix, rejections, TEXT_ITEMS));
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
        if (!acceptsObject(entry, `conventions.ecosystems.${ecosystem}`, ecosystem, rejections))
            continue;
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
    assignDefined(parsed, "home", readShapedText(obj.home, "conventions.home", CONVENTIONS_HOME, rejections));
    assignDefined(parsed, "standardsRepository", readShapedText(obj.standardsRepository, "conventions.standardsRepository", STANDARDS_REPOSITORY, rejections));
    assignDefined(parsed, "sourceControl", parseSourceControlConventions(obj.sourceControl, rejections));
    assignDefined(parsed, "commentPolicy", parseCommentPolicyConventions(obj.commentPolicy, rejections));
    assignDefined(parsed, "ecosystems", parseEcosystemConventions(obj.ecosystems, rejections));
    return Object.freeze(parsed);
}

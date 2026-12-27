import { BoundaryParseError, isPlainObject, } from "../kernel/index.js";
function firstString(...values) {
    return values.find((value) => typeof value === "string");
}
function normalizeCheckState(rawState) {
    const upper = typeof rawState === "string" ? rawState.trim().toUpperCase() : "";
    switch (upper) {
        case "SUCCESS":
            return "SUCCESS";
        case "SKIPPED":
            return "SKIPPED";
        case "NEUTRAL":
            return "NEUTRAL";
        case "PENDING":
        case "QUEUED":
        case "IN_PROGRESS":
        case "EXPECTED":
            return "PENDING";
        default:
            return "FAILURE";
    }
}
function parseChecks(rawChecks) {
    if (!Array.isArray(rawChecks)) {
        return [];
    }
    const result = [];
    for (const item of rawChecks) {
        if (!isPlainObject(item) || typeof item.name !== "string") {
            continue;
        }
        const kind = item.kind === "code-review-gate" ? "code-review-gate" : "check";
        const state = normalizeCheckState(item.state ?? item.conclusion ?? item.status);
        const url = typeof item.url === "string" ? item.url : undefined;
        result.push({
            name: item.name,
            kind,
            state,
            ...(url === undefined ? {} : { url }),
        });
    }
    return result;
}
function parseReviewThreads(rawThreads) {
    if (!Array.isArray(rawThreads)) {
        return [];
    }
    const result = [];
    for (const item of rawThreads) {
        if (!isPlainObject(item) || item.id === undefined) {
            continue;
        }
        const resolved = Boolean(item.resolved ?? item.isResolved);
        const outdated = Boolean(item.outdated ?? item.isOutdated);
        const path = typeof item.path === "string" ? item.path : undefined;
        if (!resolved) {
            result.push({
                id: String(item.id),
                resolved,
                outdated,
                ...(path === undefined ? {} : { path }),
            });
        }
    }
    return result;
}
function normalizePrState(rawState) {
    const upper = typeof rawState === "string" ? rawState.toUpperCase() : "OPEN";
    if (upper === "CLOSED" || upper === "MERGED") {
        return upper;
    }
    return "OPEN";
}
function normalizeMergeable(rawMergeable) {
    const upper = typeof rawMergeable === "string" ? rawMergeable.toUpperCase() : "UNKNOWN";
    if (upper === "MERGEABLE" || upper === "CONFLICTING") {
        return upper;
    }
    return "UNKNOWN";
}
function normalizeReviewDecision(rawDecision) {
    const upper = typeof rawDecision === "string" ? rawDecision.toUpperCase() : null;
    if (upper === "APPROVED" || upper === "REVIEW_REQUIRED" || upper === "CHANGES_REQUESTED") {
        return upper;
    }
    return null;
}
const MERGE_METHODS = ["SQUASH", "MERGE", "REBASE"];
function normalizeAutoMergeRequest(raw) {
    if (raw === undefined)
        return undefined;
    if (!isPlainObject(raw))
        return null;
    if (typeof raw.enabled === "boolean" && !raw.enabled)
        return null;
    const method = firstString(raw.mergeMethod)?.trim().toUpperCase();
    const mergeMethod = MERGE_METHODS.find((known) => known === method);
    return {
        enabled: true,
        ...(mergeMethod === undefined ? {} : { mergeMethod }),
    };
}
export function parseGitHubPrSnapshot(raw) {
    if (!isPlainObject(raw)) {
        throw new BoundaryParseError("Pull request payload must be an object");
    }
    const number = raw.number;
    if (typeof number !== "number" || !Number.isInteger(number) || number < 1) {
        throw new BoundaryParseError("Pull request payload requires positive integer number");
    }
    const head = isPlainObject(raw.head) ? raw.head : {};
    const headSha = firstString(raw.headSha, raw.headRefOid, head.sha) ?? "";
    if (headSha.trim().length === 0) {
        throw new BoundaryParseError("Pull request payload requires headSha");
    }
    const base = isPlainObject(raw.base) ? raw.base : {};
    const baseRef = firstString(raw.baseRef, raw.baseRefName, base.ref) ?? "main";
    const autoMergeRequest = normalizeAutoMergeRequest(raw.autoMergeRequest);
    return {
        number,
        headSha: headSha.trim(),
        baseRef,
        state: normalizePrState(raw.state),
        isDraft: Boolean(raw.isDraft ?? raw.draft),
        mergeable: normalizeMergeable(raw.mergeable),
        reviewDecision: normalizeReviewDecision(raw.reviewDecision ?? raw.review_decision),
        checks: parseChecks(raw.checks),
        unresolvedThreads: parseReviewThreads(raw.unresolvedThreads ?? raw.reviewThreads),
        hadPreviousPassingCi: Boolean(raw.hadPreviousPassingCi),
        ownerGatePending: Boolean(raw.ownerGatePending),
        ...(typeof raw.isInMergeQueue === "boolean" ? { isInMergeQueue: raw.isInMergeQueue } : {}),
        ...(autoMergeRequest === undefined ? {} : { autoMergeRequest }),
    };
}

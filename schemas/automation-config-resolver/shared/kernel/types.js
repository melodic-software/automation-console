export function asWorkItemId(raw) {
    const normalized = String(raw).trim();
    if (normalized === "") {
        throw new RangeError("WorkItemId must be a non-empty string");
    }
    return normalized;
}

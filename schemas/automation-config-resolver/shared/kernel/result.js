import { FAILURE_CLASSES } from "./domain-values.js";
export const FAILURE_CLASS_SET = Object.freeze(new Set(FAILURE_CLASSES));
export function ok(value) {
    return Object.freeze({ ok: true, value });
}
export function err(detail) {
    const code = FAILURE_CLASS_SET.has(detail.code)
        ? detail.code
        : "other";
    return Object.freeze({
        ok: false,
        error: Object.freeze({
            code,
            message: detail.message,
            retryable: Boolean(detail.retryable),
        }),
    });
}
export class SoundnessViolationError extends Error {
    invariant;
    exitCode;
    constructor(invariant, message) {
        super(`soundness violation [${invariant}]: ${message}`);
        this.name = "SoundnessViolationError";
        this.invariant = invariant;
        this.exitCode = 2;
    }
}
export class BoundaryParseError extends Error {
    boundary;
    field;
    constructor(boundaryOrMessage, field, message) {
        const resolvedBoundary = field !== undefined ? boundaryOrMessage : "input";
        const resolvedField = field ?? "payload";
        const resolvedMessage = message ?? boundaryOrMessage;
        super(`boundary parse failure [${resolvedBoundary}:${resolvedField}]: ${resolvedMessage}`);
        this.name = "BoundaryParseError";
        this.boundary = resolvedBoundary;
        this.field = resolvedField;
    }
}
export class SecurityGuardError extends Error {
    code;
    constructor(code, message) {
        super(message);
        this.name = "SecurityGuardError";
        this.code = code;
    }
}

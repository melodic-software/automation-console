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
        const resolvedBoundary = field === undefined ? "input" : boundaryOrMessage;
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

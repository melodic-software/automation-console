export declare class SoundnessViolationError extends Error {
    readonly invariant: string;
    readonly exitCode: number;
    constructor(invariant: string, message: string);
}
export declare class BoundaryParseError extends Error {
    readonly boundary: string;
    readonly field: string;
    constructor(boundaryOrMessage: string, field?: string, message?: string);
}
export declare class SecurityGuardError extends Error {
    readonly code: string;
    constructor(code: string, message: string);
}

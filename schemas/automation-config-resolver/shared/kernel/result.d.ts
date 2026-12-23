import { type FailureClass } from "./domain-values.ts";
import type { FailureDetail } from "./types.ts";
export declare const FAILURE_CLASS_SET: ReadonlySet<FailureClass>;
export declare function ok<T>(value: T): {
    readonly ok: true;
    readonly value: T;
};
export declare function err(detail: {
    readonly code: FailureClass;
    readonly message: string;
    readonly retryable?: boolean | undefined;
}): {
    readonly ok: false;
    readonly error: FailureDetail;
};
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

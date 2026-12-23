import type { StaticAnalysisMode } from "../kernel/index.ts";
import type { Rejection } from "./types.ts";
export declare const STATIC_ANALYSIS_MODES: ReadonlySet<StaticAnalysisMode>;
export declare class ConfigValidationError extends Error {
    readonly rejections: readonly Rejection[];
    constructor(rejections: readonly Rejection[], message?: string);
}
export declare function isPlainObject(value: unknown): value is Readonly<Record<string, unknown>>;
export declare const unknownKeyMessage: (label: string, key: string, hint?: string) => string;
export declare function rejectUnknownKeys(raw: Readonly<Record<string, unknown>>, allowed: ReadonlySet<string>, pathPrefix: string, rejections: Rejection[], label?: string): void;
export declare function readOptionalBoolean(obj: Readonly<Record<string, unknown>>, key: string, pathPrefix: string, rejections: Rejection[]): boolean | undefined;
export declare function readOptionalString(obj: Readonly<Record<string, unknown>>, key: string, pathPrefix: string, rejections: Rejection[]): string | undefined;
export declare function readOptionalEnum<T extends string>(obj: Readonly<Record<string, unknown>>, key: string, pathPrefix: string, spec: {
    readonly allowed: ReadonlySet<T>;
    readonly message: string;
}, rejections: Rejection[]): T | undefined;
export declare function readOptionalPositiveInt(obj: Readonly<Record<string, unknown>>, key: string, pathPrefix: string, rejections: Rejection[], min?: number): number | undefined;
export declare function readOptionalStringArray(obj: Readonly<Record<string, unknown>>, key: string, pathPrefix: string, rejections: Rejection[]): readonly string[] | undefined;
export declare function validateRawRootObject(raw: unknown, rejections: Rejection[]): raw is Readonly<Record<string, unknown>>;

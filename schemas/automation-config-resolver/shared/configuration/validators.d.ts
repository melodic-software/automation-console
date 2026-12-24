import { isPlainObject, type StaticAnalysisMode } from "../kernel/index.ts";
import type { Rejection } from "./types.ts";
export declare const STATIC_ANALYSIS_MODES: readonly StaticAnalysisMode[];
export declare class ConfigValidationError extends Error {
    readonly rejections: readonly Rejection[];
    constructor(rejections: readonly Rejection[], message?: string);
}
export { isPlainObject };
export declare const unknownKeyMessage: (label: string, key: string, hint?: string) => string;
export declare function rejectUnknownKeys(raw: Readonly<Record<string, unknown>>, allowed: ReadonlySet<string>, pathPrefix: string, rejections: Rejection[], label?: string): void;
export declare function readOptionalBoolean(obj: Readonly<Record<string, unknown>>, key: string, pathPrefix: string, rejections: Rejection[]): boolean | undefined;
export declare function readOptionalString(obj: Readonly<Record<string, unknown>>, key: string, pathPrefix: string, rejections: Rejection[]): string | undefined;
export declare const DEFAULT_THEN_APPLIES = "deleting the setting, because the default then applies";
export declare const ENTRY_IN_USE = "a placeholder, or deleting an entry that is in use";
interface EnumSpec<T extends string> {
    readonly allowed: readonly T[];
    readonly label: string;
    readonly otherFix?: string;
    readonly notAFix: string;
}
export declare const describeFound: (value: unknown) => string;
export declare function readEnumValue<T extends string>(value: unknown, path: string, spec: EnumSpec<T>, rejections: Rejection[]): T | undefined;
export declare function readOptionalEnumValue<T extends string>(value: unknown, path: string, spec: EnumSpec<T>, rejections: Rejection[]): T | undefined;
export declare function readObject(value: unknown, path: string, label: string, rejections: Rejection[]): Readonly<Record<string, unknown>> | undefined;
export type FieldReader<T> = (value: unknown, path: string, rejections: Rejection[]) => T | undefined;
export type FieldReaders<T> = {
    readonly [K in keyof T]-?: FieldReader<NonNullable<T[K]>>;
};
export declare const readWhen: <T>(accepts: (value: unknown) => value is T, message: string, code: string) => FieldReader<T>;
export declare const readBoolean: FieldReader<boolean>;
export declare const readCheckSwitch: FieldReader<boolean>;
export declare const readOneOf: <T extends string>(allowed: readonly T[]) => FieldReader<T>;
export declare function parseSection<T extends object>(raw: unknown, path: string, readers: FieldReaders<T>, unknownMessage: (key: string) => string, rejections: Rejection[]): T | undefined;
interface IntegerRange {
    readonly min: number;
    readonly max?: number;
}
export declare function readOptionalInteger(obj: Readonly<Record<string, unknown>>, key: string, pathPrefix: string, rejections: Rejection[], { min, max }: IntegerRange): number | undefined;
export declare const isNonBlankString: (value: unknown) => value is string;
export declare const isAddress: (value: unknown) => value is string;
export interface TextShape {
    readonly pattern: RegExp;
    readonly description: string;
}
export declare const KEBAB_CASE: TextShape;
export declare const NON_EMPTY_TEXT: TextShape;
export declare function readRequiredText(value: unknown, path: string, { pattern, description }: TextShape, notAFix: string, rejections: Rejection[]): string | undefined;
export declare function readShapedText(value: unknown, path: string, shape: TextShape, rejections: Rejection[]): string | undefined;
interface ListRules {
    readonly minItems?: number;
    readonly mayRepeat?: boolean;
    readonly item?: TextShape;
}
export declare const COMMAND_RULES: ListRules;
export declare function readOptionalStringArray(obj: Readonly<Record<string, unknown>>, key: string, pathPrefix: string, rejections: Rejection[], rules?: ListRules): readonly string[] | undefined;
export declare function readStringArray(value: unknown, path: string, rejections: Rejection[], { minItems, mayRepeat, item: itemShape }?: ListRules): readonly string[] | undefined;
export declare function readEnumList<T extends string>(value: unknown, path: string, spec: EnumSpec<T>, rejections: Rejection[]): readonly T[] | undefined;
export declare function requireSchemaVersion(value: unknown, rejections: Rejection[]): void;
export declare function validateRawRootObject(raw: unknown, rejections: Rejection[]): raw is Readonly<Record<string, unknown>>;

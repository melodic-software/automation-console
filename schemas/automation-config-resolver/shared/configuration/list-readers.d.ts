import type { Rejection } from "./types.ts";
import { type EnumSpec, type TextShape } from "./validators.ts";
export declare function acceptsList(value: unknown, path: string, items: string, rejections: Rejection[]): value is readonly unknown[];
interface ListRules {
    readonly minItems?: number;
    readonly mayRepeat?: boolean;
    readonly item?: TextShape;
}
export declare const COMMAND_RULES: ListRules;
export declare function readOptionalStringArray(obj: Readonly<Record<string, unknown>>, key: string, pathPrefix: string, rejections: Rejection[], rules?: ListRules): readonly string[] | undefined;
export declare const LIST_OF_TEXTS: {
    expected: string;
    fix: string;
    notAFix: string;
    code: string;
};
export declare const repeatedItemMessage: (item: unknown, path: string) => string;
export declare const isTextList: (value: unknown) => value is readonly string[];
export declare function rejectBlankItem(items: readonly string[], path: string, rejections: Rejection[]): boolean;
export declare function rejectRepeatedItem(items: readonly unknown[], path: string, rejections: Rejection[]): boolean;
export declare function readStringArray(value: unknown, path: string, rejections: Rejection[], { minItems, mayRepeat, item: itemShape }?: ListRules): readonly string[] | undefined;
export declare function readEnumList<T extends string>(value: unknown, path: string, spec: EnumSpec<T>, rejections: Rejection[]): readonly T[] | undefined;
export {};

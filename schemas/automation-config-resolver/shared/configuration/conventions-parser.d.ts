import type { ConventionsConfig, Rejection } from "./types.ts";
export type Mutable<T> = {
    -readonly [K in keyof T]: T[K];
};
export declare function parseConventionsConfig(raw: unknown, rejections: Rejection[]): ConventionsConfig | undefined;

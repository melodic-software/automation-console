import type { Rejection } from "./types.ts";
export declare function parseCheckOffReason(raw: Readonly<Record<string, unknown>>, path: string, rejections: Rejection[]): string | undefined;
export declare function parseCheckSwitch(value: unknown, path: string, rejections: Rejection[]): boolean | undefined;

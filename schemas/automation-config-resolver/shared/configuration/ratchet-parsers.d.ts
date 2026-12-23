import type { Rejection, ResolvedAutomationConfig } from "./types.ts";
export declare function parseRatchetConfig(raw: unknown, rejections: Rejection[]): ResolvedAutomationConfig["checks"]["ratchets"];

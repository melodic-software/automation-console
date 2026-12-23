import type { Rejection, ResolvedAutomationConfig } from "./types.ts";
export declare function parseAdmissionConfig(raw: unknown, rejections: Rejection[]): ResolvedAutomationConfig["workAdmission"];

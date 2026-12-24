import type { RunChecksConfig } from "../kernel/index.ts";
import type { Rejection } from "./types.ts";
export declare const WORKFLOW_POLICY_MODES: readonly ["advisory", "enforcing"];
export declare const parseRunChecksConfig: (raw: unknown, rejections: Rejection[]) => RunChecksConfig | undefined;

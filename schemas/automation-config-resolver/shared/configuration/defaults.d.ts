import { DEFAULT_PR_PIPELINE_STAGE_ORDER, DEFAULT_STAGE_ROUTING } from "./defaults-routing.ts";
import type { ResolvedAutomationConfig } from "./types.ts";
type RatchetDefaults = Required<Omit<ResolvedAutomationConfig["checks"]["ratchets"], "mode">>;
export declare const DEFAULT_RATCHETS_FROM_POLICY: Readonly<RatchetDefaults>;
export declare const DEFAULT_CONFIG_PATH = "automation.json";
export declare const CONFIG_DISCOVERY_PATHS: readonly string[];
export { DEFAULT_PR_PIPELINE_STAGE_ORDER, DEFAULT_STAGE_ROUTING };
export declare const DEFAULT_AUTOMATION_CONFIG: ResolvedAutomationConfig;

import { type EffectiveSwitches } from "./switches.ts";
import type { ConfigWarning, Rejection, ResolvedAutomationConfig } from "./types.ts";
export type ConfigSourceFormat = "automation";
export interface LoadConfigInput {
    readonly raw?: unknown;
    readonly jsonText?: string;
    readonly sourcePath?: string;
    readonly env?: Readonly<Record<string, string | undefined>>;
    readonly strict?: boolean;
}
export type ConfigLoadResult = {
    readonly ok: true;
    readonly config: ResolvedAutomationConfig;
    readonly warnings: readonly ConfigWarning[];
    readonly sourceFormat: ConfigSourceFormat;
    readonly switches: EffectiveSwitches;
} | {
    readonly ok: false;
    readonly rejections: readonly Rejection[];
    readonly warnings: readonly ConfigWarning[];
    readonly sourceFormat: ConfigSourceFormat;
};
export declare function parseAutomationConfig(input?: LoadConfigInput | Readonly<Record<string, unknown>> | string): ConfigLoadResult;
export declare function loadConfig(input?: LoadConfigInput | Readonly<Record<string, unknown>> | string): ResolvedAutomationConfig;
export declare function loadConfigStrict(input: LoadConfigInput | Readonly<Record<string, unknown>> | string): ResolvedAutomationConfig;

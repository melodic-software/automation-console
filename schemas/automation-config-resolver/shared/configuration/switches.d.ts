export type SwitchKind = "kill-switch" | "opt-in-feature" | "operational-toggle";
export interface SwitchDefinition {
    readonly canonicalName: string;
    readonly kind: SwitchKind;
    readonly defaultValue: boolean;
    readonly legacyAliases: readonly string[];
    readonly invertedLegacyAliases: readonly string[];
}
export interface EffectiveSwitches {
    readonly automationLanesEnabled: boolean;
    readonly automationLanesRepoEnabled: boolean;
    readonly meteredApiKeysEnabled: boolean;
    readonly localCodexRunnerEnabled: boolean;
    readonly localGeminiRunnerEnabled: boolean;
    readonly prReviewDisabled: boolean;
    readonly securityReviewDisabled: boolean;
    readonly anthropicProviderDisabled: boolean;
    readonly openaiProviderDisabled: boolean;
    readonly googleProviderDisabled: boolean;
    readonly resolvedFrom: Readonly<Record<string, "canonical" | "default">>;
}
export declare const CONFIGURATION_SWITCH_DEFINITIONS: readonly SwitchDefinition[];
export declare const CONFIGURATION_SWITCH_NAMES: readonly string[];
export declare function resolveEffectiveSwitches(env?: Readonly<Record<string, string | undefined>>): EffectiveSwitches;

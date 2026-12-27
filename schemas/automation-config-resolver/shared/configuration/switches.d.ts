import { CONFIGURATION_SWITCHES, type ConfigurationSwitchDefinition, type SwitchKind } from "../kernel/index.ts";
export { CONFIGURATION_SWITCHES, type ConfigurationSwitchDefinition, type SwitchKind };
export interface EffectiveSwitches {
    readonly automationLanesEnabled: boolean;
    readonly automationLanesRepoEnabled: boolean;
    readonly dependabotReviewEnabled: boolean;
    readonly queueReuseEnabled: boolean;
    readonly meteredApiKeysEnabled: boolean;
    readonly prReviewDisabled: boolean;
    readonly securityReviewDisabled: boolean;
    readonly anthropicProviderDisabled: boolean;
    readonly openaiProviderDisabled: boolean;
    readonly resolvedFrom: Readonly<Record<string, "canonical" | "default">>;
}
export declare const CONFIGURATION_SWITCH_NAMES: readonly string[];
export declare function resolveEffectiveSwitches(env?: Readonly<Record<string, string | undefined>>): EffectiveSwitches;

import type { EffectiveSwitches } from "./switches.ts";
export interface ProviderBreakerBinding {
    readonly envVar: string;
    readonly isDisabled: (switches: EffectiveSwitches) => boolean;
}
export declare function activeBreaker(provider: string, switches: EffectiveSwitches): string | undefined;

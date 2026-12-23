import type { EffectiveSwitches } from "./switches.ts";
import type { HarnessId, ProviderId, ResolvedAutomationConfig } from "./types.ts";
export interface StageGrantResolution {
    readonly stageId: string;
    readonly harness: HarnessId;
    readonly provider: ProviderId;
    readonly meteredApiKeysEnabled: boolean;
    readonly credentialEnvVar: string;
    readonly allowedEffects: readonly string[];
}
export declare function resolveStageGrants(stageId: string, config: ResolvedAutomationConfig, switches: EffectiveSwitches): StageGrantResolution;

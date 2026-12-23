import { MODEL_CATALOG_UPDATED_AT } from "./catalog-data.ts";
import type { CapabilityTier, EffortLevel, HarnessId, ProviderId } from "./types.ts";
export interface CatalogModelEntry {
    readonly id: string;
    readonly provider: ProviderId;
    readonly tier: CapabilityTier;
    readonly supportsEffort: boolean;
    readonly defaultMaxContextTokens: number;
}
export declare const CAPABILITY_TIERS: readonly CapabilityTier[];
export declare const DEFAULT_CAPABILITY_TIER: CapabilityTier;
export declare const CAPABILITY_TIER_RANK: Readonly<Record<CapabilityTier, number>>;
export declare const EFFORT_ESCALATION: readonly EffortLevel[];
export declare const PROVIDER_CREDENTIAL_ENV: Readonly<Record<ProviderId, string>>;
export declare const HARNESS_PROVIDER_MAP: Readonly<Record<HarnessId, ProviderId>>;
export declare const HARNESS_SET: ReadonlySet<HarnessId>;
export { MODEL_CATALOG_UPDATED_AT };
export declare const MODEL_CATALOG: readonly CatalogModelEntry[];
export declare function normalizeCapabilityTier(tier: string): CapabilityTier | undefined;
export declare function promoteCapabilityTier(tier: CapabilityTier): CapabilityTier;
export declare function resolveTierForAdapter(requestedTier: CapabilityTier, minimumTier?: CapabilityTier): CapabilityTier;
export interface ResolveCatalogModelOptions {
    readonly modelId?: string;
    readonly tier?: CapabilityTier;
    readonly provider?: ProviderId;
    readonly harness?: HarnessId;
}
export declare function resolveCatalogModel(options: ResolveCatalogModelOptions, catalog?: readonly CatalogModelEntry[]): CatalogModelEntry | undefined;
export declare function requireCatalogModel(options: ResolveCatalogModelOptions, catalog?: readonly CatalogModelEntry[]): CatalogModelEntry;

import type { CollectorErrorEntry } from "./registry-types.ts";

export interface EventSourceStatus {
  readonly state: "disabled" | "connecting" | "connected" | "reconnecting" | "error";
  readonly lastEventAt: string | null;
  readonly reconnectCount: number;
  readonly lastError: string | null;
}

export const DISABLED_EVENT_SOURCE: EventSourceStatus = Object.freeze({
  state: "disabled",
  lastEventAt: null,
  reconnectCount: 0,
  lastError: null,
});

interface CollectionStatusBase {
  readonly pollIntervalMs: number;
  readonly effectivePollIntervalMs?: number;
  readonly budgetReserve: number;
  readonly source: "app" | "config";
  readonly message: string;
  readonly updatedAt?: string;
}
export type CollectionStatus =
  | (CollectionStatusBase & { readonly state: "active"; readonly enabled: true })
  | (CollectionStatusBase & { readonly state: "paused"; readonly enabled: false })
  | (CollectionStatusBase & {
      readonly state: "budget-reserve";
      readonly enabled: true;
      readonly resumeAt?: string;
    });

export type CollectionSettingsUpdate =
  | { readonly kind: "reset" }
  | { readonly kind: "patch"; readonly enabled: boolean; readonly pollIntervalMs?: number }
  | { readonly kind: "patch"; readonly enabled?: boolean; readonly pollIntervalMs: number };

export interface CollectorMetadata {
  readonly eventSource?: EventSourceStatus;
  readonly collection?: CollectionStatus;
  readonly completedAt?: string;
  readonly lastCycleAt?: string;
  readonly latestEventAt?: string;
  readonly lastSuccessAt?: string;
  readonly startedAt?: string;
  readonly since?: string;
  readonly cacheEntries?: number;
  readonly historyLimits?: readonly CollectorErrorEntry[];
  readonly durationsMs?: Readonly<Record<string, number>>;
  readonly discoveryMode: "org" | "user" | "enterprise" | "multi" | "configured" | "offline";
  readonly org?: string;
  readonly webBaseUrl?: string;
  readonly pollIntervalMs?: number;
  readonly tokenSource?: string;
  readonly cycleCount?: number;
  readonly errors: readonly CollectorErrorEntry[];
}

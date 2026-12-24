import type { LocalCapacitySnapshot } from "./ports/capacity-guard-port.ts";

/** Health summary of a single allowlisted user-level systemd service or timer. */
export interface HostSystemdUnitStatus {
  readonly unit: string;
  readonly kind: "service" | "timer";
  readonly loadState: string;
  readonly activeState: string;
  readonly subState: string;
  readonly unitFileState: string;
  readonly healthy: boolean;
  readonly activeSince?: string;
  readonly nextElapse?: string;
  readonly result?: string;
}

/** Point-in-time read-only snapshot of allowlisted host systemd user units. */
export interface HostSystemdSnapshot {
  readonly available: boolean;
  readonly observedAt: string;
  readonly units: readonly HostSystemdUnitStatus[];
  readonly reason?: string;
}

export type { LocalCapacitySnapshot };

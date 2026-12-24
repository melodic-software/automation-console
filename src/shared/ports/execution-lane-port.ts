import type { PortResult } from "./observation-envelope.ts";

/** Capability token advertised by an execution lane or portal module. */
export type ExecutionCapability =
  | "local-pty"
  | "worktree-isolation"
  | "cloud-actions"
  | "batch-dispatch"
  | "async-hil"
  | "otlp-telemetry"
  | "interactive-handoff";

/** Category of runtime backing an execution lane. */
export type ExecutionLaneKind = "local" | "cloud-actions" | "remote-worker" | "hybrid";

/** Static descriptor declaring an execution lane's identity and capabilities. */
export interface ExecutionLaneDescriptor {
  readonly laneId: string;
  readonly label: string;
  readonly kind: ExecutionLaneKind;
  readonly capabilities: readonly ExecutionCapability[];
  readonly maxConcurrency: number;
  readonly enabled: boolean;
}

/** Work execution request routed to a lane adapter. */
export interface LaneExecutionRequest {
  readonly requestId: string;
  readonly repository: string;
  readonly itemId: string;
  readonly action: string;
  readonly branch?: string;
  readonly metadata?: Readonly<Record<string, string>>;
}

/** Acknowledgement returned when a lane accepts, queues, defers, or rejects a request. */
export interface LaneExecutionReceipt {
  readonly requestId: string;
  readonly laneId: string;
  readonly status: "accepted" | "queued" | "deferred" | "rejected";
  readonly acceptedAt: string;
  readonly reason?: string;
}

/** Pure zero-I/O port implemented by concrete execution lane adapters. */
export interface ExecutionLaneAdapter {
  readonly descriptor: ExecutionLaneDescriptor;
  readonly isAvailable: () => Promise<PortResult<boolean>>;
  readonly submit: (request: LaneExecutionRequest) => Promise<PortResult<LaneExecutionReceipt>>;
  readonly cancel: (requestId: string) => Promise<PortResult<boolean>>;
}

/** Aggregated result of submitting a batch of requests across execution lanes. */
export interface BatchExecutionOutcome {
  readonly batchId: string;
  readonly receipts: readonly LaneExecutionReceipt[];
  readonly acceptedCount: number;
  readonly rejectedCount: number;
}

/** Coordinator port that dispatches batches of work across registered execution lanes. */
export interface BatchExecutionCoordinator {
  readonly listLanes: () => readonly ExecutionLaneDescriptor[];
  readonly submitBatch: (
    batchId: string,
    requests: readonly LaneExecutionRequest[],
  ) => Promise<PortResult<BatchExecutionOutcome>>;
}

/** Navigation area where a modular portal extension mounts. */
export type PortalNavSection = "overview" | "work" | "operations" | "diagnostics" | "extensions";

/** Declarative seam descriptor for modular portal UI/route extensions. */
export interface PortalModuleDescriptor {
  readonly moduleId: string;
  readonly title: string;
  readonly navSection: PortalNavSection;
  readonly routePrefix: string;
  readonly requiredSwitch?: string;
  readonly capabilities: readonly ExecutionCapability[];
  readonly version: string;
}

/** Check whether an enabled execution lane advertises every required capability. */
export function laneSupportsCapabilities(
  descriptor: ExecutionLaneDescriptor,
  required: readonly ExecutionCapability[],
): boolean {
  if (!descriptor.enabled) return false;
  const available = new Set(descriptor.capabilities);
  return required.every((cap) => available.has(cap));
}

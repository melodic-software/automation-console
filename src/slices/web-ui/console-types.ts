/**
 * Web-UI SSE envelope, publisher, and run-summary types.
 * Canonical lifecycle-event contracts are re-exported directly from `shared/contracts`.
 */

import type {
  ChangeRef,
  DeepLink,
  DiscloseLimitsConfig,
  HumanActionRequired,
  LifecycleEvent,
  LifecycleEventStatus,
  LifecycleEventType,
  RunRef,
  WorkItemRef,
} from "../../shared/contracts/index.ts";

export type DeepLinkRef = DeepLink;

export type {
  ChangeRef,
  DiscloseLimitsConfig,
  HumanActionRequired,
  LifecycleEvent,
  LifecycleEventStatus,
  LifecycleEventType,
  RunRef,
  WorkItemRef,
};

export interface SseEventEnvelope {
  readonly id: string;
  readonly eventName: string;
  readonly data: Record<string, unknown>;
}

export interface SseEventPublisher {
  publishEvent: (
    event: Record<string, unknown> | LifecycleEvent,
    options?: { readonly eventName?: string; readonly id?: string },
  ) => SseEventEnvelope | null;
}

export interface RunSummary {
  readonly runId: string;
  readonly repository: string | null;
  readonly stage: string | null;
  readonly status: string | null;
  readonly harness: string | null;
  readonly model: string | null;
  readonly recordedAt: string | null;
  readonly durationMs: number | null;
  readonly costUsd: number | null;
  readonly hasResult: boolean;
  readonly hasTranscript: boolean;
  readonly eventCount: number;
  readonly workItemRef?: WorkItemRef | null | undefined;
  readonly changeRef?: ChangeRef | null | undefined;
  readonly runUrl?: string | null | undefined;
  readonly deepLinks?: readonly DeepLinkRef[] | undefined;
  readonly harnessProblemsCount?: number | undefined;
  readonly harnessProblems?: readonly string[] | undefined;
  readonly discloseLimits?: DiscloseLimitsConfig | undefined;
}

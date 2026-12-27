import type {
  AgentExecutionArtifacts,
  AgentExecutionPartition,
  AgentUsage,
  ChangeRef,
  DeepLink,
  DeliveryMetrics,
  DiscloseLimitsConfig,
  JudgeProvenance,
  OtlpKeyValue,
  OtlpSpanEntry,
  RecoveryMetrics,
  ReworkMetrics,
  RunRef,
} from "#automation-config/kernel";

import type { StructuredHarnessProblem } from "../harness-problem-types.ts";
import type {
  AgentRunStatus,
  CanonicalTranscriptKind,
  CostSource,
  EffortLevel,
  FailureClass,
  HarnessId,
  LifecycleEventStatus,
  LifecycleEventType,
  ProviderId,
  RemediationKind,
  RoutingEnforcement,
  StopReason,
  WorkType,
} from "./domain-values.ts";

export type {
  AgentExecutionArtifacts,
  AgentExecutionPartition,
  AgentUsage,
  ChangeRef,
  DeepLink,
  DeliveryMetrics,
  DiscloseLimitsConfig,
  JudgeProvenance,
  OtlpKeyValue,
  OtlpSpanAttributes,
  OtlpSpanEntry,
  RecoveryMetrics,
  ReworkMetrics,
  RunRef,
  TelemetryPrimitive,
  TraceContext,
} from "#automation-config/kernel";

export interface WorkItemRef {
  readonly provider: string;
  readonly id: string;
  readonly url: string;
  readonly title?: string | undefined;
}

export interface AutomationSpanAttributeInput {
  readonly capability?: string | undefined;
  readonly stage: string;
  readonly harness: HarnessId;
  readonly provider: ProviderId | string;
  readonly workType: WorkType;
  readonly routingEnforcement: RoutingEnforcement;
  readonly stopReason: StopReason;
  readonly status: AgentRunStatus;
  readonly failureClass?: FailureClass | undefined;
  readonly credentialRef?: string | undefined;
  readonly runId: string;
  readonly model: string;
  readonly genAiSystem?: string | undefined;
  readonly turnsUsed: number;
  readonly maxTurns?: number | undefined;
  readonly costUsd?: number | undefined;
  readonly durationMs: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens?: number | undefined;
  readonly cacheWriteTokens?: number | undefined;
  readonly reasoningTokens?: number | undefined;
  readonly entityKind?: string | undefined;
  readonly entityId?: string | undefined;
  readonly repository?: string | undefined;
}

export interface OtlpSpanRecord {
  readonly resourceSpans: readonly [
    {
      readonly resource: { readonly attributes: readonly OtlpKeyValue[] };
      readonly scopeSpans: readonly [
        {
          readonly scope: { readonly name: string; readonly version: string };
          readonly spans: readonly [OtlpSpanEntry];
        },
      ];
    },
  ];
}

interface AgentExecutionCost {
  readonly amountUsd: number | null;
  readonly source: CostSource;
}

interface AgentExecutionRouting {
  readonly workType: WorkType;
  readonly effort?: EffortLevel | undefined;
  readonly enforcement: RoutingEnforcement;
  readonly catalogSha?: string | undefined;
}

export interface AgentExecutionResult {
  readonly schemaVersion: 1;
  readonly runId: string;
  readonly runAttempt?: number | undefined;
  readonly traceId?: string | undefined;
  readonly spanId?: string | undefined;
  readonly traceparent?: string | undefined;
  readonly capability?: string | undefined;
  readonly stage: string;
  readonly partition?: AgentExecutionPartition | undefined;
  readonly status: AgentRunStatus;
  readonly failureClass?: FailureClass | undefined;
  readonly harness: HarnessId;
  readonly provider: ProviderId | string;
  readonly model: string;
  readonly modelsUsed?: readonly string[] | undefined;
  readonly routing: AgentExecutionRouting;
  readonly stopReason: StopReason;
  readonly usage: AgentUsage;
  readonly cost: AgentExecutionCost;
  readonly durationMs: number;
  readonly turnsUsed: number;
  readonly maxTurns?: number | undefined;
  readonly resetsAt?: string | null | undefined;
  readonly handoff?: boolean | undefined;
  readonly handoffReason?: "credit-stop" | "limit-stop" | "auth" | undefined;
  readonly harnessProblems?: readonly string[] | undefined;
  readonly structuredHarnessProblems?: readonly StructuredHarnessProblem[] | undefined;
  readonly discloseLimits?: DiscloseLimitsConfig | undefined;
  readonly remediationKind?: RemediationKind | undefined;
  readonly judgeProvenance?: JudgeProvenance | undefined;
  readonly workItemRef?: WorkItemRef | undefined;
  readonly changeRef?: ChangeRef | undefined;
  readonly delivery?: DeliveryMetrics | undefined;
  readonly recovery?: RecoveryMetrics | undefined;
  readonly rework?: ReworkMetrics | undefined;
  readonly artifacts?: AgentExecutionArtifacts | undefined;
  readonly recordedAt: string;
}

interface HumanActionRequired {
  readonly tier: 2 | 3;
  readonly kind: string;
  readonly summary: string;
  readonly options?: readonly string[] | undefined;
  readonly deepLinks: readonly DeepLink[];
}

export interface LifecycleEvent {
  readonly schemaVersion: 1;
  readonly eventId: string;
  readonly eventType: LifecycleEventType;
  readonly timestamp: string;
  readonly traceparent: string;
  readonly repository: string;
  readonly stage: string;
  readonly status: LifecycleEventStatus;
  readonly workItemRef?: WorkItemRef | undefined;
  readonly changeRef?: ChangeRef | undefined;
  readonly runRef: RunRef;
  readonly humanActionRequired?: HumanActionRequired | undefined;
  readonly deepLinks: readonly DeepLink[];
  readonly dispatchMetadata: Readonly<Record<string, unknown>>;
}

export interface CanonicalTranscriptUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly reasoningTokens: number;
}

export interface CanonicalTranscriptEvent {
  readonly schemaVersion: 1;
  readonly sequence: number;
  readonly timestamp: string;
  readonly kind: CanonicalTranscriptKind;
  readonly harness: HarnessId;
  readonly role?: "system" | "user" | "assistant" | "tool" | undefined;
  readonly turn?: number | undefined;
  readonly messageId?: string | undefined;
  readonly parentToolUseId?: string | null | undefined;
  readonly model?: string | undefined;
  readonly toolName?: string | undefined;
  readonly toolUseId?: string | undefined;
  readonly text?: string | undefined;
  readonly isError?: boolean | undefined;
  readonly error?:
    | {
        readonly code?: string | undefined;
        readonly status?: number | undefined;
        readonly message?: string | undefined;
      }
    | undefined;
  readonly stopReason?: StopReason | undefined;
  readonly usage?: CanonicalTranscriptUsage | undefined;
  readonly costUsd?: number | null | undefined;
  readonly durationMs?: number | null | undefined;
  readonly rateLimit?:
    | {
        readonly window: string;
        readonly utilization?: number | null | undefined;
        readonly resetsAt?: string | null | undefined;
        readonly status: string;
      }
    | undefined;
}

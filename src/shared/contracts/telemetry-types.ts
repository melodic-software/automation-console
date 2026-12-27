import type {
  AgentExecutionArtifacts,
  AgentExecutionPartition,
  AgentUsage,
  ChangeRef,
  DeliveryMetrics,
  DiscloseLimitsConfig,
  JudgeProvenance,
  RecoveryMetrics,
  ReworkMetrics,
  WorkItemRef,
} from "#automation-config/kernel";

import type { StructuredHarnessProblem } from "../harness-problem-types.ts";
import type {
  AgentRunStatus,
  CostSource,
  EffortLevel,
  FailureClass,
  HarnessId,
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
  CanonicalTranscriptEvent,
  CanonicalTranscriptUsage,
  ChangeRef,
  DeepLink,
  DeliveryMetrics,
  DiscloseLimitsConfig,
  JudgeProvenance,
  LifecycleEvent,
  OtlpSpanAttributes,
  OtlpSpanRecord,
  RecoveryMetrics,
  ReworkMetrics,
  RunRef,
  WorkItemRef,
} from "#automation-config/kernel";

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

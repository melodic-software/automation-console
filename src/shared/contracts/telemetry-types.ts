import type {
  AgentExecutionResult as CoreAgentExecutionResult,
  AgentExecutionRouting as CoreAgentExecutionRouting,
} from "#automation-config/kernel";

import type { StructuredHarnessProblem } from "../harness-problem-types.ts";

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

type AgentExecutionRouting = Omit<CoreAgentExecutionRouting, "capabilityTier">;

export interface AgentExecutionResult extends Omit<CoreAgentExecutionResult, "routing"> {
  readonly routing: AgentExecutionRouting;
  readonly structuredHarnessProblems?: readonly StructuredHarnessProblem[] | undefined;
}

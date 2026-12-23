export const LIFECYCLE_EVENT_STATUSES = Object.freeze([
  "queued",
  "preparing",
  "running",
  "validating",
  "completed",
  "failed",
  "handed-off",
  "cancelled",
  "waiting-human",
] as const);
export type LifecycleEventStatus = (typeof LIFECYCLE_EVENT_STATUSES)[number];

export const AGENT_RUN_STATUSES = Object.freeze([
  "pass",
  "fail",
  "skip",
  "hold",
  "error",
  "cancelled",
] as const);
export type AgentRunStatus = (typeof AGENT_RUN_STATUSES)[number];

export const CANONICAL_TRANSCRIPT_KINDS = Object.freeze([
  "session.start",
  "turn.assistant",
  "tool.call",
  "tool.result",
  "rate_limit",
  "error",
  "log",
  "session.result",
] as const);
export type CanonicalTranscriptKind = (typeof CANONICAL_TRANSCRIPT_KINDS)[number];

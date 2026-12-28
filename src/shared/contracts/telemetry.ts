import {
  buildAutomationSpanAttributes,
  buildOtlpSpanRecord as buildUpstreamOtlpSpanRecord,
  SECRET_LIKE_PATTERN,
} from "#automation-config/otlp-primitives";
import { sha256Hex } from "#automation-config/sha256-pure";
import {
  deriveTraceContext,
  isValidTraceparent,
  parseTraceparent,
} from "#automation-config/trace-context";

import type { OtlpSpanRecord } from "./telemetry-types.ts";

export { asWorkItemId } from "#automation-config/kernel";

export { parseCanonicalTranscriptEvent, parseLifecycleEvent } from "./telemetry-records.ts";
export { parseAgentExecutionResult } from "./telemetry-run-result.ts";
export type {
  ChangeRef,
  DeepLink,
  DiscloseLimitsConfig,
  LifecycleEvent,
  OtlpSpanAttributes,
  OtlpSpanRecord,
  WorkItemRef,
} from "./telemetry-types.ts";
export {
  buildAutomationSpanAttributes,
  deriveTraceContext,
  isValidTraceparent,
  parseTraceparent,
  SECRET_LIKE_PATTERN,
  sha256Hex,
};

export function buildOtlpSpanRecord(
  params: Parameters<typeof buildUpstreamOtlpSpanRecord>[0],
): OtlpSpanRecord {
  return buildUpstreamOtlpSpanRecord({
    ...params,
    serviceName: params.serviceName ?? "automation-console",
    scopeName: params.scopeName ?? "automation-console",
  });
}

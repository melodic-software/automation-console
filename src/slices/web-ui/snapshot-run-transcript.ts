/**
 * Synthesize chronological, filterable transcript lines from snapshot telemetry,
 * lifecycle events, correlated OTel spans, and optional GitHub Actions jobs/steps.
 */

import { isPlainObject } from "../../shared/guards.ts";
import type { RunSummary } from "./console-types.ts";
import {
  type CorrelatedRunSpan,
  deriveJobsStatus,
  durationBetweenMs,
  formatShortDuration,
  isFailureOutcome,
  type RemoteRunJobInfo,
  reconcileRunStatus,
} from "./snapshot-run-inspector.ts";

function readStringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function strField(obj: Record<string, unknown> | null, key: string): string {
  const val = obj?.[key];
  return typeof val === "string" ? val : "";
}

function formatLifecycleEventLine(
  ev: Record<string, unknown>,
  seq: number,
): Record<string, unknown> {
  const status = strField(ev, "status") || "info";
  const eventType = strField(ev, "eventType") || "lifecycle.event";
  const meta = isPlainObject(ev.dispatchMetadata) ? ev.dispatchMetadata : null;
  const changeRef = isPlainObject(ev.changeRef) ? ev.changeRef : null;
  const sha = strField(changeRef, "headSha").slice(0, 7);
  const verdict = strField(meta, "verdictStatus");
  const reasons = readStringList(meta?.reasons);
  const failedChecks = readStringList(meta?.failedChecks);
  const pendingChecks = readStringList(meta?.pendingChecks);
  const parts = [
    strField(ev, "repository"),
    strField(ev, "stage"),
    changeRef?.id ? `PR #${String(changeRef.id)}` : "",
    `status=${status}`,
    verdict ? `verdict=${verdict}` : "",
    sha ? `sha=${sha}` : "",
    reasons.length > 0 ? `reasons: ${reasons.join("; ")}` : "",
    failedChecks.length > 0 ? `failed checks: ${failedChecks.join(", ")}` : "",
    pendingChecks.length > 0 ? `pending checks: ${pendingChecks.join(", ")}` : "",
  ].filter(Boolean);
  return {
    sequence: seq,
    timestamp: strField(ev, "timestamp") || undefined,
    kind: isFailureOutcome(status) || failedChecks.length > 0 ? "error" : "message",
    text: `${eventType}: ${parts.join(" · ")}`,
  };
}

function appendLifecycleLines(
  lines: Record<string, unknown>[],
  events: readonly Record<string, unknown>[],
): void {
  for (const ev of events) lines.push(formatLifecycleEventLine(ev, lines.length + 1));
}

function appendSpanLines(
  lines: Record<string, unknown>[],
  spans: readonly CorrelatedRunSpan[],
): void {
  for (const sp of spans) {
    const failed = isFailureOutcome(sp.status);
    const dur = formatShortDuration(sp.durationMs);
    const toolName = sp.lane || sp.name || sp.stage;
    const stagePart = sp.stage && sp.stage !== toolName ? sp.stage : "";
    const info = [stagePart, sp.status, dur, `trace=${sp.traceId.slice(0, 8)}`]
      .filter(Boolean)
      .join(" · ");
    lines.push({
      sequence: lines.length + 1,
      timestamp: sp.recordedAt,
      kind: failed ? "error" : "tool",
      toolName,
      text: failed ? `${sp.name || sp.lane} FAILED (${info})` : undefined,
      output: failed ? undefined : info,
    });
  }
}

function formatJobStepLine(
  jobName: string,
  step: RemoteRunJobInfo["steps"][number],
  seq: number,
): Record<string, unknown> {
  const outcome = step.conclusion ?? step.status;
  const dur = formatShortDuration(durationBetweenMs(step.startedAt, step.completedAt));
  const info = [outcome, dur].filter(Boolean).join(" · ");
  if (isFailureOutcome(outcome)) {
    return {
      sequence: seq,
      timestamp: step.startedAt ?? undefined,
      kind: "error",
      text: `Step ${step.number} "${step.name}" (${jobName}) - ${info}`,
    };
  }
  if (/^(?:Set up job|Complete job|Post )/u.test(step.name)) {
    return {
      sequence: seq,
      timestamp: step.startedAt ?? undefined,
      kind: "message",
      text: `Step ${step.number} ${step.name} (${info})`,
    };
  }
  return {
    sequence: seq,
    timestamp: step.startedAt ?? undefined,
    kind: "tool",
    toolName: `${jobName} / ${step.name}`,
    output: info,
  };
}

function appendJobStepLines(lines: Record<string, unknown>[], job: RemoteRunJobInfo): void {
  for (const step of job.steps) lines.push(formatJobStepLine(job.name, step, lines.length + 1));
}

function appendJobLines(lines: Record<string, unknown>[], jobs: readonly RemoteRunJobInfo[]): void {
  for (const job of jobs) {
    const outcome = job.conclusion ?? job.status;
    const dur = formatShortDuration(durationBetweenMs(job.startedAt, job.completedAt));
    const jobMeta = [outcome, dur, job.runnerName ? `runner=${job.runnerName}` : ""]
      .filter(Boolean)
      .join(" · ");
    lines.push({
      sequence: lines.length + 1,
      timestamp: job.startedAt ?? undefined,
      kind: isFailureOutcome(outcome) ? "error" : "tool",
      toolName: job.name,
      text: isFailureOutcome(outcome) ? `Job "${job.name}" ${jobMeta}` : undefined,
      output: isFailureOutcome(outcome) ? undefined : jobMeta,
    });
    appendJobStepLines(lines, job);
  }
}

export function synthesizeTranscriptLines(input: {
  readonly runId: string;
  readonly repository: string | null;
  readonly summary: RunSummary | null;
  readonly spans: readonly CorrelatedRunSpan[];
  readonly lifecycleEvents: readonly Record<string, unknown>[];
  readonly remoteJobs: readonly RemoteRunJobInfo[] | null;
}): Record<string, unknown>[] {
  const lines: Record<string, unknown>[] = [];
  const { runId, repository, summary, spans, lifecycleEvents, remoteJobs } = input;
  if (summary) {
    const effectiveStatus = reconcileRunStatus(summary.status, deriveJobsStatus(remoteJobs ?? []));
    const headerParts = [
      repository,
      summary.stage,
      effectiveStatus ? `status=${effectiveStatus}` : "",
      summary.model ? `model=${summary.model}` : "",
      formatShortDuration(summary.durationMs),
      typeof summary.costUsd === "number" ? `$${summary.costUsd.toFixed(2)}` : "",
    ].filter(Boolean);
    lines.push({
      sequence: 1,
      timestamp: summary.recordedAt ?? undefined,
      kind: isFailureOutcome(effectiveStatus) ? "error" : "message",
      text: `Run ${runId}: ${headerParts.join(" · ")}`,
    });
  }
  appendLifecycleLines(lines, lifecycleEvents);
  appendSpanLines(lines, spans);
  if (remoteJobs && remoteJobs.length > 0) appendJobLines(lines, remoteJobs);
  return lines;
}

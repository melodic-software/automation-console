import { readLowerToken } from "../../shared/kpi-types.ts";
import { GATE_SCOPE, type GateEvidence } from "../../shared/main-health.ts";

export const GATE_EVENT = Object.freeze({
  queue: "merge_group",
  push: "push",
  schedule: "schedule",
  pullRequest: "pull_request",
} as const);
export const COMPLETED = "completed";
export const QUEUE_REF_PREFIX = "gh-readonly-queue/";
export const DEFAULT_BRANCH = "main";
const SUCCESS = "success";
const FAILED_CONCLUSIONS = new Set(["failure", "timed_out", "startup_failure"]);
const INCONCLUSIVE_CONCLUSIONS = new Set(["cancelled", "skipped", "neutral"]);

export function gateFailed(conclusion: unknown): boolean {
  return FAILED_CONCLUSIONS.has(readLowerToken(conclusion));
}

export function gatePassed(conclusion: unknown): boolean | null {
  const token = readLowerToken(conclusion);
  if (token === SUCCESS) return true;
  return gateFailed(token) ? false : null;
}

export function isQueueRun(run: Record<string, unknown>): boolean {
  const event = readLowerToken(run.event);
  return (
    event === GATE_EVENT.queue ||
    ((!event || event === GATE_EVENT.push) &&
      typeof run.head_branch === "string" &&
      run.head_branch.startsWith(QUEUE_REF_PREFIX))
  );
}

/** Only call after establishing the repository, gate workflow and target branch. */
export function toGateEvidence(input: {
  readonly id: unknown;
  readonly attempt: unknown;
  readonly event: unknown;
  readonly sha: unknown;
  readonly conclusion: unknown;
  readonly completedAt: unknown;
}): GateEvidence | null {
  const { id, attempt, sha, completedAt } = input;
  const event = readLowerToken(input.event);
  if (event !== GATE_EVENT.queue && event !== GATE_EVENT.push && event !== GATE_EVENT.schedule)
    return null;
  const token = readLowerToken(input.conclusion);
  const passed = gatePassed(token);
  if (
    (passed === null && !INCONCLUSIVE_CONCLUSIONS.has(token)) ||
    typeof sha !== "string" ||
    !sha.trim() ||
    typeof completedAt !== "string"
  )
    return null;
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 1) return null;
  if (typeof attempt !== "number" || !Number.isSafeInteger(attempt) || attempt < 1) return null;
  return {
    run: id,
    attempt,
    sha: sha.trim(),
    completedAt,
    passed,
    conclusion: token,
    scope: event === GATE_EVENT.queue ? GATE_SCOPE.queue : GATE_SCOPE.main,
  };
}

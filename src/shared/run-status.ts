export type RunStatusKind = "ok" | "wait" | "active" | "fail" | "skip" | "cancel" | "other";

export const RUN_STATUS_TOKENS: Readonly<
  Record<Exclude<RunStatusKind, "other">, readonly string[]>
> = {
  ok: ["success", "ok", "pass", "passed", "completed"],
  wait: ["hold", "waiting-human", "waiting_human", "needs-human", "blocked"],
  active: ["running", "in_progress", "in-progress", "queued", "pending", "requested", "waiting"],
  fail: [
    "failure",
    "fail",
    "failed",
    "error",
    "errored",
    "timeout",
    "timed_out",
    "timed-out",
    "startup_failure",
    "action_required",
  ],
  skip: ["skip", "skipped"],
  cancel: ["cancel", "cancelled", "canceled", "cancellation"],
};

const KIND_BY_TOKEN: ReadonlyMap<string, RunStatusKind> = new Map(
  Object.entries(RUN_STATUS_TOKENS).flatMap(([kind, tokens]) =>
    tokens.map((token) => [token, kind as RunStatusKind] as const),
  ),
);

export function classifyRunStatus(status: string | null | undefined): RunStatusKind {
  return KIND_BY_TOKEN.get((status ?? "").trim().toLowerCase()) ?? "other";
}

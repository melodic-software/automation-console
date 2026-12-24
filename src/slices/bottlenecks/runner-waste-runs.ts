import { readEventRepository } from "../../shared/telemetry-usage.ts";

export function readStr(ev: Record<string, unknown>, key: string): string {
  const val = ev[key];
  return typeof val === "string" ? val.trim() : "";
}

export function isCancelledEvent(ev: Record<string, unknown>): boolean {
  const outcome = readStr(ev, "outcome").toLowerCase();
  const conclusion = readStr(ev, "conclusion").toLowerCase();
  return outcome === "cancellation" || outcome === "cancelled" || conclusion === "cancelled";
}

export function extractRunKeyParts(ev: Record<string, unknown>): {
  readonly repository: string;
  readonly runId: string;
  readonly attempt: string;
} {
  const repository = readEventRepository(ev) ?? "unknown";
  const rawId = ev.runId ?? ev.id;
  const runId =
    typeof rawId === "number" && Number.isFinite(rawId)
      ? String(Math.trunc(rawId))
      : typeof rawId === "string"
        ? rawId.trim()
        : "";
  const rawAttempt = ev.runAttempt ?? ev.run_attempt;
  const attempt =
    typeof rawAttempt === "number" && Number.isFinite(rawAttempt) && rawAttempt >= 1
      ? String(Math.trunc(rawAttempt))
      : "1";
  return { repository, runId, attempt };
}

export function isJobRecord(ev: Record<string, unknown>): boolean {
  return typeof ev.jobId === "number" || ev.recordKind === "job";
}

export function readRunKey(ev: Record<string, unknown>): string {
  const { repository, runId, attempt } = extractRunKeyParts(ev);
  return runId ? `${repository.toLowerCase()}|${runId}|${attempt}` : "";
}

/**
 * Runs that must not contribute a given record to the x64 candidates: cancelled runs are
 * counted as cancelled waste, and run-level totals are a fallback for runs without job records.
 */
export function collectRunKeys(
  events: readonly Record<string, unknown>[],
  matches: (ev: Record<string, unknown>) => boolean,
): ReadonlySet<string> {
  const out = new Set<string>();
  for (const ev of events) {
    if (!ev || typeof ev !== "object" || !matches(ev)) continue;
    const runKey = readRunKey(ev);
    if (runKey !== "") out.add(runKey);
  }
  return out;
}

import { readLowerToken } from "./kpi-types.ts";
import { isDeterministicCheckWorkflow } from "./taxonomy-resolver.ts";

const PERF_BUDGET_EVENT_KINDS = new Set(["perf-check", "workflow-run", "lane-outcome"]);

function normalizeRunIdKey(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  const text = String(raw).trim();
  return text === "" ? null : text;
}

function readEventRepository(ev: Record<string, unknown>): string | null {
  for (const key of ["repository", "repo"] as const) {
    const val = ev[key];
    if (typeof val === "string") {
      const trimmed = val.trim();
      if (trimmed !== "" && trimmed.toLowerCase() !== "unknown") {
        return trimmed;
      }
    }
  }
  return null;
}

function isChecksLaneOutcome(ev: Record<string, unknown>): boolean {
  if (ev.kind !== "lane-outcome") return false;
  const lane = readLowerToken(ev.lane);
  const stage = readLowerToken(ev.stage);
  const name = readLowerToken(ev.name);
  return (
    isDeterministicCheckWorkflow(lane) ||
    isDeterministicCheckWorkflow(stage) ||
    isDeterministicCheckWorkflow(name)
  );
}

function isDeterministicWorkflowRun(ev: Record<string, unknown>): boolean {
  if (ev.kind !== "workflow-run") return false;
  const workflow = readLowerToken(ev.workflow);
  const lane = readLowerToken(ev.lane);
  const stage = readLowerToken(ev.stage);
  return (
    isDeterministicCheckWorkflow(workflow) ||
    isDeterministicCheckWorkflow(lane) ||
    isDeterministicCheckWorkflow(stage)
  );
}

function readNormalizedId(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return readLowerToken(value);
}

function readFirstNormalizedId(ev: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    const id = readNormalizedId(ev[key]);
    if (id !== "") return id;
  }
  return "";
}

function parseSingleRunAttempt(raw: unknown): string | null {
  if (typeof raw === "number" && Number.isFinite(raw) && raw >= 1) {
    return String(Math.floor(raw));
  }
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\d+$/u.test(trimmed)) {
    const parsed = Number(trimmed);
    if (Number.isSafeInteger(parsed) && parsed >= 1) return String(parsed);
  }
  return trimmed.toLowerCase();
}

function readRunAttemptKey(ev: Record<string, unknown>): string {
  for (const key of ["runAttempt", "attempt", "run_attempt"] as const) {
    const parsed = parseSingleRunAttempt(ev[key]);
    if (parsed !== null) return parsed;
  }
  return "1";
}

function buildRunAttemptKey(runId: string, ev: Record<string, unknown>): string {
  return `${runId}:${readRunAttemptKey(ev)}`;
}

function resolveDedupeRepository(
  runAttemptKey: string,
  ev: Record<string, unknown>,
  repoByRunAttempt: ReadonlyMap<string, string | null>,
): string {
  const direct = readEventRepository(ev);
  if (direct !== null) return direct.toLowerCase();
  return repoByRunAttempt.get(runAttemptKey) ?? "";
}

function buildPerfCheckDedupeKey(
  runId: string,
  ev: Record<string, unknown>,
  repoByRunAttempt: ReadonlyMap<string, string | null>,
): string {
  const runAttemptKey = buildRunAttemptKey(runId, ev);
  const repo = resolveDedupeRepository(runAttemptKey, ev, repoByRunAttempt);
  const jobKey = readFirstNormalizedId(ev, ["jobId", "job_id", "jobName", "job", "checkName"]);
  return jobKey ? `${repo}:${runAttemptKey}:${jobKey}` : `${repo}:${runAttemptKey}`;
}

function buildLaneOutcomeDedupeKey(
  runId: string,
  ev: Record<string, unknown>,
  repoByRunAttempt: ReadonlyMap<string, string | null>,
): string {
  const runAttemptKey = buildRunAttemptKey(runId, ev);
  return JSON.stringify([
    resolveDedupeRepository(runAttemptKey, ev, repoByRunAttempt),
    runId,
    readRunAttemptKey(ev),
    readLowerToken(ev.lane),
    readFirstNormalizedId(ev, ["shard", "shardId", "shard_id"]),
    readFirstNormalizedId(ev, ["leg", "legId", "leg_id"]),
    readFirstNormalizedId(ev, ["jobId", "job", "jobName", "job_id", "checkName"]),
  ]);
}

function scorePerfEvent(ev: Record<string, unknown> | undefined): number {
  if (!ev) return -1;
  const hasMeasurableDuration =
    typeof ev.durationMs === "number" && Number.isFinite(ev.durationMs) && ev.durationMs >= 0;
  const hasPositiveDuration = hasMeasurableDuration && (ev.durationMs as number) > 0;
  return (
    (hasMeasurableDuration ? 8 : 0) +
    (hasPositiveDuration ? 4 : 0) +
    (readEventRepository(ev) === null ? 0 : 2) +
    (typeof ev.url === "string" && ev.url.trim() !== "" ? 1 : 0)
  );
}

function isBetterPerfCandidate(
  incoming: Record<string, unknown>,
  existing: Record<string, unknown> | undefined,
): boolean {
  const incomingScore = scorePerfEvent(incoming);
  const existingScore = scorePerfEvent(existing);
  if (incomingScore !== existingScore) return incomingScore > existingScore;
  const inDur = typeof incoming.durationMs === "number" ? incoming.durationMs : -1;
  const exDur = typeof existing?.durationMs === "number" ? existing.durationMs : -1;
  return inDur > exDur;
}

function isSkippedOrCancelledEvent(ev: Record<string, unknown>): boolean {
  if (typeof ev.skipped === "boolean" && ev.skipped) return true;
  const outcome = readLowerToken(ev.outcome);
  return (
    outcome === "skip" ||
    outcome === "skipped" ||
    outcome === "cancellation" ||
    outcome === "cancelled"
  );
}

interface RunCandidateIndex {
  readonly perfCheckRunKeys: Set<string>;
  readonly repoWorkflowRunKeys: Set<string>;
  readonly bestPerfCheckIndexByKey: Map<string, number>;
  readonly bestLaneOutcomeIndexByKey: Map<string, number>;
  readonly repoByRunAttempt: ReadonlyMap<string, string | null>;
}

function buildUnambiguousRepoByRunAttempt(
  events: readonly Record<string, unknown>[],
): Map<string, string | null> {
  const repoByRunAttempt = new Map<string, string | null>();
  for (const ev of events) {
    if (!ev || typeof ev !== "object" || isSkippedOrCancelledEvent(ev)) continue;
    const kind = typeof ev.kind === "string" ? ev.kind : "";
    if (!PERF_BUDGET_EVENT_KINDS.has(kind)) continue;
    const runId = normalizeRunIdKey(ev.runId);
    const repo = readEventRepository(ev);
    if (runId === null || repo === null) continue;
    const key = buildRunAttemptKey(runId, ev);
    const lowerRepo = repo.toLowerCase();
    const prev = repoByRunAttempt.get(key);
    if (prev === undefined) repoByRunAttempt.set(key, lowerRepo);
    else if (prev !== lowerRepo) repoByRunAttempt.set(key, null);
  }
  return repoByRunAttempt;
}

interface SelectedRunCandidates {
  readonly perfCheckRunKeys: ReadonlySet<string>;
  readonly repoWorkflowRunKeys: ReadonlySet<string>;
  readonly bestIndexes: ReadonlySet<number>;
}

function recordBestCandidateIndex(
  bestByKey: Map<string, number>,
  key: string,
  index: number,
  events: readonly Record<string, unknown>[],
  incoming: Record<string, unknown>,
): void {
  const prevIdx = bestByKey.get(key);
  if (prevIdx === undefined || isBetterPerfCandidate(incoming, events[prevIdx])) {
    bestByKey.set(key, index);
  }
}

function indexSingleRunCandidate(
  ev: Record<string, unknown>,
  index: number,
  events: readonly Record<string, unknown>[],
  indexed: RunCandidateIndex,
): void {
  const runId = normalizeRunIdKey(ev.runId);
  if (runId === null) return;
  const runAttemptKey = buildRunAttemptKey(runId, ev);
  const kind = typeof ev.kind === "string" ? ev.kind : "";
  const repo = readEventRepository(ev);

  if (kind === "perf-check") {
    indexed.perfCheckRunKeys.add(runAttemptKey);
    if (repo !== null) indexed.repoWorkflowRunKeys.add(runAttemptKey);
    recordBestCandidateIndex(
      indexed.bestPerfCheckIndexByKey,
      buildPerfCheckDedupeKey(runId, ev, indexed.repoByRunAttempt),
      index,
      events,
      ev,
    );
    return;
  }
  if (isDeterministicWorkflowRun(ev) && repo !== null) {
    indexed.repoWorkflowRunKeys.add(runAttemptKey);
    return;
  }
  if (isChecksLaneOutcome(ev)) {
    recordBestCandidateIndex(
      indexed.bestLaneOutcomeIndexByKey,
      buildLaneOutcomeDedupeKey(runId, ev, indexed.repoByRunAttempt),
      index,
      events,
      ev,
    );
  }
}

function indexRunCandidates(events: readonly Record<string, unknown>[]): SelectedRunCandidates {
  const indexed: RunCandidateIndex = {
    perfCheckRunKeys: new Set<string>(),
    repoWorkflowRunKeys: new Set<string>(),
    bestPerfCheckIndexByKey: new Map<string, number>(),
    bestLaneOutcomeIndexByKey: new Map<string, number>(),
    repoByRunAttempt: buildUnambiguousRepoByRunAttempt(events),
  };

  for (let i = 0; i < events.length; i += 1) {
    const ev = events[i];
    if (!ev || typeof ev !== "object" || isSkippedOrCancelledEvent(ev)) continue;
    indexSingleRunCandidate(ev, i, events, indexed);
  }

  return {
    perfCheckRunKeys: indexed.perfCheckRunKeys,
    repoWorkflowRunKeys: indexed.repoWorkflowRunKeys,
    bestIndexes: new Set([
      ...indexed.bestPerfCheckIndexByKey.values(),
      ...indexed.bestLaneOutcomeIndexByKey.values(),
    ]),
  };
}

function shouldKeepPerfEvent(
  ev: Record<string, unknown>,
  index: number,
  indexed: SelectedRunCandidates,
): boolean {
  const kind = typeof ev.kind === "string" ? ev.kind : "";
  if (!PERF_BUDGET_EVENT_KINDS.has(kind)) return false;
  if (kind === "lane-outcome" && !isChecksLaneOutcome(ev)) return false;
  if (kind === "workflow-run" && !isDeterministicWorkflowRun(ev)) return false;

  const runId = normalizeRunIdKey(ev.runId);
  if (runId === null) return true;
  const runAttemptKey = buildRunAttemptKey(runId, ev);

  if (kind === "workflow-run") return !indexed.perfCheckRunKeys.has(runAttemptKey);
  if (!indexed.bestIndexes.has(index)) return false;
  return (
    kind === "perf-check" ||
    (!indexed.perfCheckRunKeys.has(runAttemptKey) &&
      !indexed.repoWorkflowRunKeys.has(runAttemptKey))
  );
}

export function selectPerfBudgetEvents(
  events: readonly Record<string, unknown>[],
): Record<string, unknown>[] {
  const indexed = indexRunCandidates(events);
  const out: Record<string, unknown>[] = [];

  for (let i = 0; i < events.length; i += 1) {
    const ev = events[i];
    if (!ev || typeof ev !== "object" || isSkippedOrCancelledEvent(ev)) continue;
    if (shouldKeepPerfEvent(ev, i, indexed)) {
      out.push(ev);
    }
  }
  return out;
}

/**
 * Deduplicate perf-budget candidate events (`perf-check`, `workflow-run`, `lane-outcome`)
 * so OTel `checks` lane-outcomes (including those missing `repository`) do not double-count
 * against matching GitHub Actions workflow runs sharing the same `runId`.
 * Zero Node builtins, zero I/O.
 */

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

const DETERMINISTIC_CHECK_LANES = new Set([
  "checks",
  "checks-repo-code",
  "run-checks",
  "repository-checks",
  "pr-require-checks",
  "ci-status",
  "ci",
  "lint",
  "test",
  "build",
]);

function isChecksLaneOutcome(ev: Record<string, unknown>): boolean {
  if (ev.kind !== "lane-outcome") return false;
  const lane = typeof ev.lane === "string" ? ev.lane.trim().toLowerCase() : "";
  const stage = typeof ev.stage === "string" ? ev.stage.trim().toLowerCase() : "";
  const name = typeof ev.name === "string" ? ev.name.trim().toLowerCase() : "";
  return (
    DETERMINISTIC_CHECK_LANES.has(lane) ||
    DETERMINISTIC_CHECK_LANES.has(stage) ||
    lane.startsWith("checks-") ||
    stage.startsWith("checks-") ||
    name.startsWith("automation.checks.")
  );
}

function isDeterministicWorkflowRun(ev: Record<string, unknown>): boolean {
  if (ev.kind !== "workflow-run") return false;
  const workflow = readNormalizedString(ev.workflow);
  const lane = readNormalizedString(ev.lane);
  const stage = readNormalizedString(ev.stage);
  return (
    DETERMINISTIC_CHECK_LANES.has(workflow) ||
    DETERMINISTIC_CHECK_LANES.has(lane) ||
    DETERMINISTIC_CHECK_LANES.has(stage) ||
    workflow.startsWith("checks-") ||
    lane.startsWith("checks-")
  );
}

function readNormalizedString(value: unknown): string {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function readNormalizedId(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return readNormalizedString(value);
}

function readFirstNormalizedId(ev: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    const id = readNormalizedId(ev[key]);
    if (id !== "") return id;
  }
  return "";
}

function readCredentialIdentity(ev: Record<string, unknown>): string {
  const kind = readFirstNormalizedId(ev, ["credentialKind", "credential_kind"]);
  const topSecret = readFirstNormalizedId(ev, [
    "credentialSecretName",
    "credential_secret_name",
    "credentialRef",
  ]);
  const rawCred = ev.credential;
  if (typeof rawCred === "string") {
    const cred = readNormalizedId(rawCred);
    const base = kind && cred && kind !== cred ? `${kind}:${cred}` : kind || cred;
    return topSecret && base && base !== topSecret ? `${base}:${topSecret}` : base || topSecret;
  }
  if (rawCred !== null && typeof rawCred === "object" && !Array.isArray(rawCred)) {
    const credObj = rawCred as Record<string, unknown>;
    const objKind = readNormalizedId(credObj.kind);
    const objSecret = readNormalizedId(credObj.secret) || topSecret;
    return [kind || objKind, objSecret].filter(Boolean).join(":");
  }
  return [kind, topSecret].filter(Boolean).join(":");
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

function buildPerfCheckDedupeKey(runId: string, ev: Record<string, unknown>): string {
  const jobKey = readFirstNormalizedId(ev, ["jobId", "job_id", "jobName", "job", "checkName"]);
  return jobKey ? `${buildRunAttemptKey(runId, ev)}:${jobKey}` : buildRunAttemptKey(runId, ev);
}

function buildLaneOutcomeDedupeKey(runId: string, ev: Record<string, unknown>): string {
  return JSON.stringify([
    runId,
    readNormalizedString(ev.lane),
    readNormalizedString(ev.stage),
    readFirstNormalizedId(ev, ["spanId", "span_id"]),
    readFirstNormalizedId(ev, ["shard", "shardId", "shard_id"]),
    readFirstNormalizedId(ev, ["leg", "legId", "leg_id"]),
    readRunAttemptKey(ev),
    readCredentialIdentity(ev),
    readFirstNormalizedId(ev, ["jobId", "job", "jobName", "job_id"]),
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
  const outcome = readNormalizedString(ev.outcome);
  return (
    outcome === "skip" ||
    outcome === "skipped" ||
    outcome === "cancellation" ||
    outcome === "cancelled"
  );
}

interface IndexedRunCandidates {
  readonly perfCheckRunKeys: Set<string>;
  readonly repoWorkflowRunKeys: Set<string>;
  readonly repoWorkflowRunStageKeys: Set<string>;
  readonly bestPerfCheckIndexByKey: Map<string, number>;
  readonly bestLaneOutcomeIndexByKey: Map<string, number>;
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
  indexed: IndexedRunCandidates,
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
      buildPerfCheckDedupeKey(runId, ev),
      index,
      events,
      ev,
    );
    return;
  }
  if (isDeterministicWorkflowRun(ev) && repo !== null) {
    indexed.repoWorkflowRunKeys.add(runAttemptKey);
    const lane = readNormalizedString(ev.lane);
    const stage = readNormalizedString(ev.stage);
    if (lane) indexed.repoWorkflowRunStageKeys.add(`${runAttemptKey}:${lane}`);
    if (stage) indexed.repoWorkflowRunStageKeys.add(`${runAttemptKey}:${stage}`);
    return;
  }
  if (isChecksLaneOutcome(ev)) {
    recordBestCandidateIndex(
      indexed.bestLaneOutcomeIndexByKey,
      buildLaneOutcomeDedupeKey(runId, ev),
      index,
      events,
      ev,
    );
  }
}

function indexRunCandidates(events: readonly Record<string, unknown>[]): IndexedRunCandidates {
  const indexed: IndexedRunCandidates = {
    perfCheckRunKeys: new Set<string>(),
    repoWorkflowRunKeys: new Set<string>(),
    repoWorkflowRunStageKeys: new Set<string>(),
    bestPerfCheckIndexByKey: new Map<string, number>(),
    bestLaneOutcomeIndexByKey: new Map<string, number>(),
  };

  for (let i = 0; i < events.length; i += 1) {
    const ev = events[i];
    if (!ev || typeof ev !== "object" || isSkippedOrCancelledEvent(ev)) continue;
    indexSingleRunCandidate(ev, i, events, indexed);
  }

  return indexed;
}

function shouldKeepPerfEvent(
  ev: Record<string, unknown>,
  index: number,
  indexed: IndexedRunCandidates,
): boolean {
  const kind = typeof ev.kind === "string" ? ev.kind : "";
  if (!PERF_BUDGET_EVENT_KINDS.has(kind)) return false;
  if (kind === "lane-outcome" && !isChecksLaneOutcome(ev)) return false;
  if (kind === "workflow-run" && !isDeterministicWorkflowRun(ev)) return false;

  const runId = normalizeRunIdKey(ev.runId);
  if (runId === null) return true;
  const runAttemptKey = buildRunAttemptKey(runId, ev);

  if (kind === "perf-check") {
    return indexed.bestPerfCheckIndexByKey.get(buildPerfCheckDedupeKey(runId, ev)) === index;
  }
  if (kind === "workflow-run") {
    return !indexed.perfCheckRunKeys.has(runAttemptKey);
  }
  return shouldKeepLaneOutcome(ev, index, runId, runAttemptKey, indexed);
}

function shouldKeepLaneOutcome(
  ev: Record<string, unknown>,
  index: number,
  runId: string,
  runAttemptKey: string,
  indexed: ReturnType<typeof indexRunCandidates>,
): boolean {
  if (indexed.bestLaneOutcomeIndexByKey.get(buildLaneOutcomeDedupeKey(runId, ev)) !== index) {
    return false;
  }
  if (isChecksLaneOutcome(ev) && indexed.perfCheckRunKeys.has(runAttemptKey)) {
    return false;
  }
  if (readEventRepository(ev) !== null) return true;
  if (indexed.perfCheckRunKeys.has(runAttemptKey)) return false;
  if (isChecksLaneOutcome(ev) && indexed.repoWorkflowRunKeys.has(runAttemptKey)) {
    return false;
  }
  const lane = readNormalizedString(ev.lane);
  const stage = readNormalizedString(ev.stage);
  const matchesLane =
    lane !== "" && indexed.repoWorkflowRunStageKeys.has(`${runAttemptKey}:${lane}`);
  const matchesStage =
    stage !== "" && indexed.repoWorkflowRunStageKeys.has(`${runAttemptKey}:${stage}`);
  return !matchesLane && !matchesStage;
}

/**
 * Filter perf-budget candidate events (`perf-check`, `workflow-run`, `lane-outcome`),
 * deduplicating OTel `checks` lane-outcomes against matching workflow runs by `(runId, runAttempt)`.
 */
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

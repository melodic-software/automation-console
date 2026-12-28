import { GIT_SHA_RE } from "./contracts/telemetry-record-helpers.ts";
import { compactObject } from "./guards.ts";

export const MAIN_HEALTH = Object.freeze({
  QUEUE_VALIDATED: "queue_validated",
  TESTED_ON_MAIN: "tested_on_main",
  CANDIDATE_FAILED: "candidate_failed",
  MAIN_FAILED: "main_failed",
  SUPERSEDED: "superseded",
  UNVERIFIED: "unverified",
  STALE: "stale",
} as const);

export type MainHealth = (typeof MAIN_HEALTH)[keyof typeof MAIN_HEALTH];

export const GATE_SCOPE = Object.freeze({ queue: "queue", main: "main" } as const);

export interface RunRef {
  readonly run: number;
  readonly attempt: number;
  readonly traceId?: string;
}

export const CACHE_RESTORE_OUTCOMES = Object.freeze([
  "exact",
  "fallback",
  "miss",
  "disabled",
] as const);
export type CacheRestoreOutcome = (typeof CACHE_RESTORE_OUTCOMES)[number];

export interface GateEvidence extends RunRef {
  readonly scope: (typeof GATE_SCOPE)[keyof typeof GATE_SCOPE];
  readonly sha: string;
  readonly passed: boolean | null;
  readonly conclusion?: string;
  readonly completedAt: string;
  readonly cacheRestoreOutcome?: CacheRestoreOutcome;
}

export interface MainHealthEvidence {
  readonly sha: string;
  readonly landed: boolean;
  readonly tipSha?: string;
  readonly bypassed?: boolean;
  readonly incompleteMainCoverage?: boolean;
  readonly gates: readonly GateEvidence[];
  /** The most recent schedule already due, including any delivery grace period. */
  readonly cron?: { readonly expectedAt: string; readonly observedAt?: string };
}

export function mainCheckHealth(passed: boolean) {
  return passed ? MAIN_HEALTH.TESTED_ON_MAIN : MAIN_HEALTH.MAIN_FAILED;
}

function compareGates(a: GateEvidence, b: GateEvidence): number {
  return (
    Date.parse(a.completedAt) - Date.parse(b.completedAt) || a.run - b.run || a.attempt - b.attempt
  );
}

function uniqueValue<T>(values: readonly (T | undefined)[]): T | undefined {
  const observed = new Set(values.filter((value) => value !== undefined));
  return observed.size === 1 ? observed.values().next().value : undefined;
}

function validGate(gate: GateEvidence): boolean {
  return (
    Number.isSafeInteger(gate.run) &&
    gate.run > 0 &&
    Number.isSafeInteger(gate.attempt) &&
    gate.attempt > 0 &&
    Number.isFinite(Date.parse(gate.completedAt))
  );
}

function hasConflictingAttempt(candidates: readonly GateEvidence[]): boolean {
  const byAttempt = Map.groupBy(candidates, (gate) => `${gate.run}:${gate.attempt}`);
  for (const group of byAttempt.values()) {
    const first = group[0];
    if (
      first &&
      group.some(
        (gate) =>
          gate.passed !== first.passed ||
          gate.conclusion !== first.conclusion ||
          gate.completedAt !== first.completedAt,
      )
    ) {
      return true;
    }
  }
  return false;
}

function latestGate(gates: readonly GateEvidence[], scope: GateEvidence["scope"]) {
  const candidates = gates.filter((gate) => gate.scope === scope);
  if (candidates.length === 0) return { run: undefined, conflict: false };
  if (!candidates.every(validGate) || hasConflictingAttempt(candidates)) {
    return { run: undefined, conflict: true };
  }
  const pool =
    scope === GATE_SCOPE.main ? candidates.filter((gate) => gate.passed !== null) : candidates;
  const latest = pool.sort(compareGates).at(-1);
  if (!latest || latest.passed === null) return { run: undefined, conflict: false };
  const copies = candidates.filter(
    (gate) => gate.run === latest.run && gate.attempt === latest.attempt,
  );
  const { run, attempt, sha, completedAt, passed } = latest;
  const details = compactObject({
    traceId: uniqueValue(copies.map((gate) => gate.traceId)),
    cacheRestoreOutcome: uniqueValue(copies.map((gate) => gate.cacheRestoreOutcome)),
  });
  return { run: { run, attempt, sha, completedAt, passed, scope, ...details }, conflict: false };
}

function isOverdue(cron: MainHealthEvidence["cron"]): boolean {
  if (!cron) return false;
  const expected = Date.parse(cron.expectedAt);
  return Number.isFinite(expected) && !(cron.observedAt && Date.parse(cron.observedAt) >= expected);
}

function landingStatus(input: MainHealthEvidence, queue: GateEvidence | undefined) {
  if (!input.landed)
    return queue && !queue.passed ? MAIN_HEALTH.CANDIDATE_FAILED : MAIN_HEALTH.UNVERIFIED;
  if (input.tipSha !== undefined && input.tipSha !== input.sha) return MAIN_HEALTH.SUPERSEDED;
  return queue?.passed && !input.bypassed ? MAIN_HEALTH.QUEUE_VALIDATED : MAIN_HEALTH.UNVERIFIED;
}

function resolveLandedHealth(
  input: MainHealthEvidence,
  landing: MainHealth,
  main: ReturnType<typeof latestGate>,
): MainHealth {
  let health: MainHealth = landing;
  if (main.conflict) health = MAIN_HEALTH.UNVERIFIED;
  else if (main.run) health = mainCheckHealth(main.run.passed);
  else if (input.incompleteMainCoverage && health === MAIN_HEALTH.QUEUE_VALIDATED)
    health = MAIN_HEALTH.UNVERIFIED;
  return health !== MAIN_HEALTH.MAIN_FAILED && isOverdue(input.cron) ? MAIN_HEALTH.STALE : health;
}

export function classifyMainHealth(input: MainHealthEvidence) {
  const valid =
    GIT_SHA_RE.test(input.sha) && (input.tipSha === undefined || GIT_SHA_RE.test(input.tipSha));
  const gates = valid ? input.gates.filter((gate) => gate.sha === input.sha) : [];
  const queue = latestGate(gates, GATE_SCOPE.queue).run;
  const main = latestGate(gates, GATE_SCOPE.main);
  const landing = valid ? landingStatus(input, queue) : MAIN_HEALTH.UNVERIFIED;
  const health =
    valid && input.landed && landing !== MAIN_HEALTH.SUPERSEDED
      ? resolveLandedHealth(input, landing, main)
      : landing;
  return Object.freeze({ landing, health, queue, mainCheck: input.landed ? main.run : undefined });
}

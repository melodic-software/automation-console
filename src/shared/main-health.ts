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
  readonly passed: boolean;
  readonly completedAt: string;
  readonly cacheRestoreOutcome?: CacheRestoreOutcome;
}

export interface MainHealthEvidence {
  readonly sha: string;
  readonly landed: boolean;
  readonly tipSha?: string;
  readonly bypassed?: boolean;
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

function latestGate(gates: readonly GateEvidence[], scope: GateEvidence["scope"]) {
  const candidates = gates.filter((gate) => gate.scope === scope);
  const latest = candidates.sort(compareGates).at(-1);
  if (!latest) return { run: undefined, conflict: false };
  const copies = candidates.filter(
    (gate) => gate.run === latest.run && gate.attempt === latest.attempt,
  );
  if (
    !candidates.every(validGate) ||
    copies.some((gate) => gate.passed !== latest.passed || gate.completedAt !== latest.completedAt)
  ) {
    return { run: undefined, conflict: true };
  }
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

export function classifyMainHealth(input: MainHealthEvidence) {
  const valid =
    GIT_SHA_RE.test(input.sha) && (input.tipSha === undefined || GIT_SHA_RE.test(input.tipSha));
  const gates = valid ? input.gates.filter((gate) => gate.sha === input.sha) : [];
  const queue = latestGate(gates, GATE_SCOPE.queue).run;
  const main = latestGate(gates, GATE_SCOPE.main);
  const landing = valid ? landingStatus(input, queue) : MAIN_HEALTH.UNVERIFIED;
  let health: MainHealth = landing;
  if (valid && input.landed && landing !== MAIN_HEALTH.SUPERSEDED) {
    if (main.conflict) health = MAIN_HEALTH.UNVERIFIED;
    else if (main.run) health = mainCheckHealth(main.run.passed);
    if (health !== MAIN_HEALTH.MAIN_FAILED && isOverdue(input.cron)) health = MAIN_HEALTH.STALE;
  }
  return Object.freeze({ landing, health, queue, mainCheck: input.landed ? main.run : undefined });
}

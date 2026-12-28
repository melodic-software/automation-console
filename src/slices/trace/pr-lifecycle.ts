import {
  type CacheRestoreOutcome,
  classifyMainHealth,
  type GateEvidence,
  type MainHealthEvidence,
  mainCheckHealth,
  type RunRef,
} from "../../shared/main-health.ts";

const SCHEMA_VERSION = 1;
const UNOBSERVED = "unobserved";
const GAP = Object.freeze({
  landing: "landing",
  checks: "checks",
  review: "review",
  parent: "automatic_parent_edge",
  queue: "queue",
  mainCoverage: "main_branch_ci_coverage",
  mainContext: "main_health_context",
  recovery: "recovery",
  cache: "restore_outcome",
  cost: "complete_job_cost",
} as const);
type LifecycleGap = (typeof GAP)[keyof typeof GAP];

type RecoveryStatus =
  | "no_matching_completion"
  | "observed"
  | "disabled"
  | "unavailable"
  | "fix-forward"
  | "escalated"
  | "revert-planned"
  | "closed";

/** One repository and PR head. Review identity comes from the originating PR, never the review runner's checkout. */
export interface PrLifecycleEvidence
  extends Pick<MainHealthEvidence, "tipSha" | "bypassed" | "cron" | "incompleteMainCoverage"> {
  readonly asOf: string;
  readonly repository: string;
  readonly pr: number;
  readonly landedSha: string | null;
  readonly checks?: RunRef;
  readonly review?: RunRef & { readonly parentRun: RunRef | null };
  readonly gates?: readonly GateEvidence[];
  readonly recovery?: RecoveryStatus;
  readonly cacheRestoreOutcome?: CacheRestoreOutcome;
  readonly avoidableRunnerSeconds?: number;
}

function reference(source: RunRef): RunRef;
function reference(source: RunRef | undefined): RunRef | null;
function reference(source: RunRef | undefined): RunRef | null {
  if (!source) return null;
  const { run, attempt, traceId } = source;
  return Object.freeze({ run, attempt, ...(traceId ? { traceId } : {}) });
}

function projectReview({ review, checks }: PrLifecycleEvidence) {
  if (!review) return null;
  const parent = review.parentRun;
  const matches = parent && parent.run === checks?.run && parent.attempt === checks.attempt;
  return Object.freeze({ ...reference(review), parentRun: matches ? reference(parent) : null });
}

function collectLifecycleGaps(
  evidence: PrLifecycleEvidence,
  resolved: {
    readonly review: ReturnType<typeof projectReview>;
    readonly queue: GateEvidence | undefined;
    readonly cacheRestoreOutcome: CacheRestoreOutcome | undefined;
  },
): readonly LifecycleGap[] {
  const gaps: LifecycleGap[] = [];
  if (!evidence.landedSha) gaps.push(GAP.landing);
  if (!evidence.checks) gaps.push(GAP.checks);
  if (!resolved.review) gaps.push(GAP.review);
  if (!resolved.review?.parentRun) gaps.push(GAP.parent);
  if (!resolved.queue) gaps.push(GAP.queue);
  if (evidence.incompleteMainCoverage) gaps.push(GAP.mainCoverage);
  if (
    evidence.tipSha === undefined ||
    evidence.bypassed === undefined ||
    evidence.cron === undefined
  ) {
    gaps.push(GAP.mainContext);
  }
  if (!evidence.recovery) gaps.push(GAP.recovery);
  if (!resolved.cacheRestoreOutcome) gaps.push(GAP.cache);
  if (evidence.avoidableRunnerSeconds === undefined) gaps.push(GAP.cost);
  return Object.freeze(gaps);
}

export function projectPrLifecycle(evidence: PrLifecycleEvidence) {
  const { asOf, repository, pr, landedSha, gates = [] } = evidence;
  const asOfMs = Date.parse(asOf);
  const { landing, health, mainCheck, queue } = classifyMainHealth({
    ...evidence,
    sha: landedSha ?? "",
    landed: Boolean(landedSha),
    gates: gates.filter((gate) => Date.parse(gate.completedAt) <= asOfMs),
  });
  const review = projectReview(evidence);
  const cacheRestoreOutcome = evidence.cacheRestoreOutcome ?? queue?.cacheRestoreOutcome;
  const gaps = collectLifecycleGaps(evidence, { review, queue, cacheRestoreOutcome });

  return Object.freeze({
    schemaVersion: SCHEMA_VERSION,
    asOf,
    repository,
    pr,
    landedSha,
    landing,
    health,
    mainCheck: mainCheck ? mainCheckHealth(mainCheck.passed) : UNOBSERVED,
    mainCheckRun: reference(mainCheck),
    recovery: evidence.recovery ?? null,
    checks: reference(evidence.checks),
    review,
    queue: reference(queue),
    cacheRestoreOutcome: cacheRestoreOutcome ?? null,
    avoidableRunnerSeconds: evidence.avoidableRunnerSeconds ?? null,
    gaps,
  });
}

export type PrLifecycle = ReturnType<typeof projectPrLifecycle>;

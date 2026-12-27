export { parseGitHubPrSnapshot } from "#automation-config/pr-snapshot-parser";

import type {
  BlockedPr,
  BlockerTier,
  CheckRunIR,
  CiClean,
  PrSnapshotIR,
  PrVerdict,
  ReadyPr,
  StackFrontierVerdict,
} from "./pr-types.ts";

const CLEAN_STATES = new Set(["SUCCESS", "SKIPPED", "NEUTRAL"]);
const TIER_EXIT_CODE: Readonly<Record<BlockerTier, BlockedPr["exitCode"]>> = Object.freeze({
  conflicts: 2,
  threads: 3,
  ci: 4,
  "merge-gate": 5,
});

function blockedVerdict(
  pr: PrSnapshotIR,
  tier: BlockerTier,
  reasons: readonly string[],
): PrVerdict {
  return Object.freeze({
    status: "BLOCKED" as const,
    exitCode: TIER_EXIT_CODE[tier],
    number: pr.number,
    headSha: pr.headSha,
    tier,
    reasons: Object.freeze([...reasons]),
    hadPreviousPassingCi: pr.hadPreviousPassingCi,
    ...(pr.isDraft ? { isDraft: true as const } : {}),
  });
}

export function evaluatePrReadiness(pr: PrSnapshotIR): PrVerdict {
  if (pr.state !== "OPEN") {
    return blockedVerdict(pr, "merge-gate", [`PR is ${pr.state}, not OPEN`]);
  }
  if (pr.mergeable === "CONFLICTING") {
    return blockedVerdict(pr, "conflicts", ["merge conflict with base branch"]);
  }
  if (pr.unresolvedThreads.length > 0) {
    return blockedVerdict(
      pr,
      "threads",
      pr.unresolvedThreads.map((t) =>
        t.path ? `unresolved thread ${t.id} on ${t.path}` : `unresolved thread ${t.id}`,
      ),
    );
  }
  const failingChecks = pr.checks.filter((c) => c.kind === "check" && c.state === "FAILURE");
  if (failingChecks.length > 0) {
    return blockedVerdict(
      pr,
      "ci",
      failingChecks.map((c) => `${c.name} failed`),
    );
  }
  if (pr.isDraft) {
    return blockedVerdict(pr, "merge-gate", ["PR is still a draft"]);
  }
  if (pr.reviewDecision === "CHANGES_REQUESTED") {
    return blockedVerdict(pr, "merge-gate", ["review requested changes"]);
  }
  if (pr.reviewDecision === "REVIEW_REQUIRED") {
    return blockedVerdict(pr, "merge-gate", ["review approval required"]);
  }
  const failingGates = pr.checks.filter(
    (c) => c.kind === "code-review-gate" && c.state === "FAILURE",
  );
  if (failingGates.length > 0) {
    return blockedVerdict(
      pr,
      "merge-gate",
      failingGates.map((c) => `${c.name} failed`),
    );
  }

  const pendingChecks = pr.checks
    .filter((c) => c.kind === "check" && c.state === "PENDING")
    .map((c) => c.name);
  const ownerGatePending =
    pr.ownerGatePending ||
    pr.checks.some((c) => c.kind === "code-review-gate" && c.state === "PENDING");
  if (pendingChecks.length > 0 || ownerGatePending || pr.mergeable === "UNKNOWN") {
    return Object.freeze({
      status: "WAITING" as const,
      exitCode: 6 as const,
      number: pr.number,
      headSha: pr.headSha,
      pendingChecks: Object.freeze(pendingChecks),
      ownerGatePending,
      ...(pr.isDraft ? { isDraft: true as const } : {}),
    });
  }

  const cleanChecks = pr.checks.filter(
    (
      c,
    ): c is CheckRunIR & {
      readonly state: "SUCCESS" | "SKIPPED" | "NEUTRAL";
    } => CLEAN_STATES.has(c.state),
  );
  if (cleanChecks.length !== pr.checks.length) {
    return blockedVerdict(pr, "ci", ["unproven check state"]);
  }

  const ci: CiClean = Object.freeze({
    status: "clean" as const,
    checks: Object.freeze(cleanChecks),
  });
  const ready: ReadyPr = Object.freeze({
    status: "READY" as const,
    exitCode: 0 as const,
    number: pr.number,
    headSha: pr.headSha,
    proof: Object.freeze({
      mergeability: "clear" as const,
      threads: Object.freeze([] as const),
      ci,
      gate: Object.freeze({
        state: "OPEN" as const,
        isDraft: false as const,
        ownerGatePending: false as const,
        reviewDecision: pr.reviewDecision,
      }),
    }),
  });
  return ready;
}

export function evaluateStackFrontier(stack: readonly PrSnapshotIR[]): StackFrontierVerdict {
  const verdicts = stack.map(evaluatePrReadiness);
  const frontierPr = verdicts.find((verdict) => verdict.status !== "READY")?.number ?? null;
  return Object.freeze({
    frontierPr,
    verdicts: Object.freeze(verdicts),
  });
}

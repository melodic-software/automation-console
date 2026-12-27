import type { CheckRunIR, ReviewDecision } from "#automation-config/kernel";

export type { CheckRunIR, PrSnapshotIR, ReviewThreadIR } from "#automation-config/kernel";

export interface CiClean {
  readonly status: "clean";
  readonly checks: readonly (CheckRunIR & {
    readonly state: "SUCCESS" | "SKIPPED" | "NEUTRAL";
  })[];
}

interface ReadyPrProof {
  readonly mergeability: "clear";
  readonly threads: readonly [];
  readonly ci: CiClean;
  readonly gate: {
    readonly state: "OPEN";
    readonly isDraft: false;
    readonly ownerGatePending: false;
    readonly reviewDecision: Exclude<ReviewDecision, "CHANGES_REQUESTED" | "REVIEW_REQUIRED">;
  };
}

export interface ReadyPr {
  readonly status: "READY";
  readonly exitCode: 0;
  readonly number: number;
  readonly headSha: string;
  readonly proof: ReadyPrProof;
}

export type BlockerTier = "conflicts" | "threads" | "ci" | "merge-gate";

export interface BlockedPr {
  readonly status: "BLOCKED";
  readonly exitCode: 2 | 3 | 4 | 5;
  readonly number: number;
  readonly headSha: string;
  readonly tier: BlockerTier;
  readonly reasons: readonly string[];
  readonly hadPreviousPassingCi: boolean;
  readonly isDraft?: boolean | undefined;
}

interface WaitingPr {
  readonly status: "WAITING";
  readonly exitCode: 6;
  readonly number: number;
  readonly headSha: string;
  readonly pendingChecks: readonly string[];
  readonly ownerGatePending: boolean;
  readonly isDraft?: boolean | undefined;
}

export type PrVerdict = ReadyPr | BlockedPr | WaitingPr;

export interface StackFrontierVerdict {
  readonly frontierPr: number | null;
  readonly verdicts: readonly PrVerdict[];
}

export class BoundaryParseError extends Error {
  readonly boundary: string;
  readonly field: string;

  constructor(boundaryOrMessage: string, field?: string, message?: string) {
    const resolvedBoundary = field === undefined ? "input" : boundaryOrMessage;
    const resolvedField = field ?? "payload";
    const resolvedMessage = message ?? boundaryOrMessage;
    super(`boundary parse failure [${resolvedBoundary}:${resolvedField}]: ${resolvedMessage}`);
    this.name = "BoundaryParseError";
    this.boundary = resolvedBoundary;
    this.field = resolvedField;
  }
}

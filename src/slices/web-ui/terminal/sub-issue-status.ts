export interface DependencyEdge {
  readonly number: number;
  readonly state: string;
  readonly repository: string;
}

export interface DependencyStatus {
  readonly kind: "ready" | "blocked" | "in-flight" | "done";
  readonly label: string;
}

export interface ActiveRun {
  readonly repository: string;
  readonly branch: string;
  readonly title: string;
}

interface IssueRef {
  readonly repository: string;
  readonly number: number;
}

export function hasActiveRun(runs: readonly ActiveRun[], issue: IssueRef): boolean {
  const branch = new RegExp(
    `(?:^|[/_-])issues?[/_-]?${issue.number}(?!\\d)|(?:^|/)${issue.number}-[a-z]`,
    "iu",
  );
  const escapedRepo = issue.repository.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const mention = new RegExp(
    `(?:(?<![\\w./-])|(?<![\\w./-])${escapedRepo})#${issue.number}(?!\\d)`,
    "iu",
  );
  const repository = issue.repository.toLowerCase();
  return runs.some(
    (run) =>
      run.repository.toLowerCase() === repository &&
      (branch.test(run.branch) || mention.test(run.title)),
  );
}

function blockerRef(edge: DependencyEdge, repository: string): string {
  const local = edge.repository.toLowerCase() === repository.toLowerCase();
  return `${local ? "" : edge.repository}#${edge.number}`;
}

/**
 * Precedence: Done, then Blocked, then In Flight, then Ready. Only direct blockers
 * are read, so a dependency cycle leaves each member Blocked.
 */
export function computeDependencyStatus(
  issue: IssueRef & {
    readonly state: string;
    readonly blockedBy: readonly DependencyEdge[];
    readonly blockersTruncated: boolean;
    readonly sessionOwned: boolean;
    readonly running: boolean;
  },
): DependencyStatus {
  if (issue.state === "CLOSED") return Object.freeze({ kind: "done", label: "Done" });
  const blockers = issue.blockedBy
    .filter((edge) => edge.state !== "CLOSED")
    .sort((a, b) => a.repository.localeCompare(b.repository) || a.number - b.number)
    .map((edge) => blockerRef(edge, issue.repository));
  if (blockers.length > 0) {
    return Object.freeze({ kind: "blocked", label: `Blocked by ${blockers.join(", ")}` });
  }
  if (issue.blockersTruncated) {
    return Object.freeze({ kind: "blocked", label: "Blocked by unlisted issues" });
  }
  if (issue.running || issue.sessionOwned) {
    return Object.freeze({ kind: "in-flight", label: "In Flight" });
  }
  return Object.freeze({ kind: "ready", label: "Ready" });
}

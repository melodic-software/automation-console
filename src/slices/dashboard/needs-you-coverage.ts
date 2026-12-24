import type { RepoFleetStatus } from "../../shared/types.ts";

interface CoverageItemSummary {
  readonly category: string;
  readonly entityKind: "pr" | "issue";
}

/** Active or uncollected signal coverage entry for the Signal coverage popover. */
export interface SignalCoverageEntry {
  readonly label: string;
  readonly count: number;
  readonly detail: string;
  readonly tone: "ok" | "warn" | "neutral";
}

function collectDiscoveredGateLabels(scopedRepos: readonly RepoFleetStatus[]): readonly string[] {
  const labels = new Set<string>();
  for (const repo of scopedRepos) {
    for (const s of repo.prSignals ?? []) for (const l of s.humanGateLabels) labels.add(l);
    for (const i of repo.workStatusIssues ?? []) for (const l of i.humanGateLabels) labels.add(l);
  }
  return [...labels].sort((a, b) => a.localeCompare(b));
}

/** Compute active signal counts, discovered gate labels, and honest collector coverage gaps. */
export function buildSignalCoverage(
  scopedRepos: readonly RepoFleetStatus[],
  actionable: readonly CoverageItemSummary[],
): {
  readonly activeSignals: readonly SignalCoverageEntry[];
  readonly discoveredGateLabels: readonly string[];
  readonly uncollectedSignals: readonly SignalCoverageEntry[];
} {
  const reposWithPrSignals = scopedRepos.filter((r) => (r.prSignals?.length ?? 0) > 0).length;
  const reposWithIssues = scopedRepos.filter((r) => (r.workStatusIssues?.length ?? 0) > 0).length;
  const issueGapRepos = scopedRepos.filter((r) =>
    r.gaps?.some((g) => g.source === "Issues"),
  ).length;
  const staleRepos = scopedRepos.filter((r) => r.stale).length;
  const prsWithoutSignals = scopedRepos.filter(
    (r) => r.prCount > 0 && (r.prSignals?.length ?? 0) === 0,
  ).length;
  const activeSignals: SignalCoverageEntry[] = [
    {
      label: "PR gates & human-gate labels",
      count: actionable.filter((i) => i.category === "decision").length,
      detail: `Owner gates, merge gates, and dynamic label classification (${reposWithPrSignals} repos with PR signals).`,
      tone: "ok",
    },
    {
      label: "Review requests & threads",
      count: actionable.filter((i) => i.category === "review-response").length,
      detail: "Direct review requests and unresolved pull request review threads.",
      tone: "ok",
    },
    {
      label: "Work status & checkpointed issues",
      count: actionable.filter((i) => i.entityKind === "issue").length,
      detail: `Open issues marked needs-human, triaging, or carrying handoff checkpoints (${reposWithIssues} repos).`,
      tone: "ok",
    },
    {
      label: "Ready-to-merge approvals",
      count: actionable.filter((i) => i.category === "ready-approval").length,
      detail: "Non-draft pull requests with all required checks passing.",
      tone: "ok",
    },
  ];
  const uncollectedSignals: SignalCoverageEntry[] = [
    ...(issueGapRepos > 0
      ? [
          {
            label: "Issue field coverage gaps",
            count: issueGapRepos,
            detail: `${issueGapRepos} repositories reported incomplete issue field reads.`,
            tone: "warn" as const,
          },
        ]
      : []),
    ...(staleRepos > 0
      ? [
          {
            label: "Stale repository snapshots",
            count: staleRepos,
            detail: `${staleRepos} repositories are showing cached data from a prior cycle.`,
            tone: "warn" as const,
          },
        ]
      : []),
    ...(prsWithoutSignals > 0
      ? [
          {
            label: "PR label & reviewer metadata",
            count: prsWithoutSignals,
            detail: `${prsWithoutSignals} repositories with open PRs omitted per-PR label/reviewer projections.`,
            tone: "neutral" as const,
          },
        ]
      : []),
  ];
  return {
    activeSignals,
    discoveredGateLabels: collectDiscoveredGateLabels(scopedRepos),
    uncollectedSignals,
  };
}

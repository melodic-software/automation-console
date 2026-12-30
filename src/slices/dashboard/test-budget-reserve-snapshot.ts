export function makeBudgetReserveSnapshot(repository: Record<string, unknown> = {}) {
  return {
    status: {
      observedAt: "2026-12-24T09:00:00.000Z",
      summary: { repoCount: 1, totalPrs: 1, readyPrs: 0, waitingPrs: 1, blockedPrs: 0 },
      repositories: [
        {
          repository: "acme/service",
          observedAt: "2026-12-24T09:00:00.000Z",
          prCount: 1,
          readyCount: 0,
          waitingCount: 1,
          blockedCount: 0,
          activeWipSlots: 1,
          maxConcurrent: 3,
          openReadyIssues: 2,
          ciRegressions: [],
          verdicts: [
            {
              number: 42,
              status: "WAITING",
              tier: "ci",
              headSha: "abc123def456",
              ownerGatePending: false,
              pendingChecks: ["CI"],
              reasons: [],
            },
          ],
          prTimestamps: [
            {
              number: 42,
              title: "feat: sample PR",
              createdAt: "2026-12-24T08:00:00.000Z",
              updatedAt: "2026-12-24T08:30:00.000Z",
              url: "https://github.com/acme/service/pull/42",
            },
          ],
          ...repository,
        },
      ],
    },
    bottlenecks: {
      observedAt: "2026-12-24T09:00:00.000Z",
      bottlenecks: [],
      kpiRollup: {
        tokenUsage: { totalCacheReadTokens: 0, totalCacheCreationTokens: 0 },
        workflowSkipRepeat: {
          totalRuns: 0,
          skippedRuns: 0,
          repeatRuns: 0,
          skipRate: 0,
          repeatRate: 0,
        },
      },
    },
    traces: { observedAt: "2026-12-24T09:00:00.000Z", traces: [] },
    worktrees: null,
    budget: {
      requestsSent: 100,
      notModifiedHits: 50,
      remaining: 1900,
      limit: 5000,
      resetAtIso: "2026-12-24T10:00:00.000Z",
      peakUtilizationRatio: 0.62,
    },
    history: [],
    repoConventions: [],
    mainRedDurationMs: 0,
    mainRedByRepo: [],
    collector: {
      discoveryMode: "org",
      cycleCount: 3,
      completedAt: "2026-12-24T09:00:00.000Z",
      errors: [
        {
          repository: "acme/service",
          message:
            "agent-ready issues fetch failed: GitHub API budget reserve: 1900 of 5000 graphql requests left",
        },
      ],
      collection: {
        state: "budget-reserve",
        enabled: true,
        pollIntervalMs: 300_000,
        budgetReserve: 2000,
        source: "config",
        message:
          "GitHub API budget reserve: 1900 of 5000 graphql requests left, below the reserve of 2000.",
        resumeAt: "2026-12-24T10:00:00.000Z",
      },
    },
  };
}

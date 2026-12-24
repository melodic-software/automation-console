import assert from "node:assert/strict";
import { test } from "node:test";

import { buildDashboardViewModel, buildMonitorStylesheet, renderMonitor } from "./index.ts";
import { issueCount } from "./repos-view.ts";
import { REPORT_LAYER_CSS } from "./styles/report.ts";

function makeMinimalSnapshot(overrides: Record<string, unknown> = {}) {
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
              title: "feat: wave3 test PR",
              createdAt: "2026-12-24T08:00:00.000Z",
              updatedAt: "2026-12-24T08:30:00.000Z",
              url: "https://github.com/acme/service/pull/42",
            },
          ],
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
    ...overrides,
  };
}

test("Wave 3 visual contracts: transcript drawer flex prevents row crushing, footer and rail-footer align cleanly", () => {
  const css = buildMonitorStylesheet();
  assert.match(css, /\.drawer-body\s*\{[^}]*display:\s*flex;\s*flex-direction:\s*column;/u);
  assert.match(css, /\.drawer-body\s*>\s*\*\s*\{\s*flex:\s*0\s+0\s+auto;/u);
  assert.match(css, /\.drawer-body\s+pre:not\(\.tx-line\)\s*\{[^}]*overflow-x:\s*auto;/u);
  assert.match(css, /\.tx-line\s*\{[^}]*overflow:\s*visible;/u);
  assert.match(css, /\.footer-links\s*\{[^}]*align-items:\s*center;/u);
  assert.match(css, /\.footer-icon-slot\s*\{[^}]*width:\s*1rem;/u);
  assert.match(css, /\.ac-term-stage\s*\{[^}]*min-height:\s*28rem;/u);
});

test("Wave 3 reserve banner deduplicates budget-reserve Incomplete data warning and tints budget bar danger", () => {
  const vm = buildDashboardViewModel(makeMinimalSnapshot() as never);
  const html = renderMonitor(vm, new URLSearchParams(), { liveConsole: true, hilEnabled: true });

  assert.match(html, /data-collection="budget-reserve"/u);
  assert.doesNotMatch(html, /Incomplete data/u);
  assert.match(html, /class="danger">38%<\/small>/u);
  assert.match(html, /class="rail-summary"/u);
  assert.match(html, /data-new-issue-trigger/u);
  assert.match(html, /data-browse-issues-trigger/u);
});

test("Wave 3 inspector sheet resolves any PR number and issue-#N target cleanly", () => {
  const vm = buildDashboardViewModel(makeMinimalSnapshot() as never);
  const prHtml = renderMonitor(vm, new URLSearchParams("open=acme/service#42"), {
    liveConsole: true,
    hilEnabled: true,
  });
  assert.match(prHtml, /id="entity-live-root"[^>]*data-item-number="42"/u);
  assert.match(prHtml, /feat: wave3 test PR/u);

  const issueHtml = renderMonitor(vm, new URLSearchParams("open=acme/service#issue-99"), {
    liveConsole: true,
    hilEnabled: true,
  });
  assert.match(
    issueHtml,
    /id="entity-live-root"[^>]*data-item-number="99"[^>]*data-item-kind="issue"/u,
  );
  assert.match(issueHtml, /Not in the current snapshot; live details appear below\./u);

  const dossierSnap = makeMinimalSnapshot();
  (dossierSnap.status.repositories[0] as Record<string, unknown>).workStatusIssues = [
    {
      number: 55,
      title: "Orphaned dossier #55",
      url: "https://github.com/acme/service/issues/55",
      dossierBranch: "dossier/issue-55",
      updatedAt: "2026-12-24T08:00:00Z",
    },
  ];
  const dossierVm = buildDashboardViewModel(dossierSnap as never);
  const dossierHtml = renderMonitor(
    dossierVm,
    new URLSearchParams("view=incidents&open=dossier:acme/service#55"),
    { liveConsole: true, hilEnabled: true },
  );
  assert.match(
    dossierHtml,
    /id="entity-live-root"[^>]*data-item-number="55"[^>]*data-item-kind="issue"/u,
  );
  assert.match(
    dossierHtml,
    /id="label-picker-trigger"[^>]*data-item-number="55"[^>]*data-item-kind="issue"/u,
  );

  const carriedGap = [
    { source: "Issues", reason: "Issue signals carried forward during GitHub API budget reserve" },
  ];
  assert.equal(issueCount({ openReadyIssues: 0, gaps: carriedGap } as never), "0 (cached)");
  assert.equal(issueCount({ openReadyIssues: 3, gaps: carriedGap } as never), "3 (cached)");
});

test("Wave 3 audit polish: Fleet Matrix truncation, 390px mobile card layout, report headers, and mixed reserve gaps", () => {
  const css = buildMonitorStylesheet();
  assert.match(css, /\.matrix\.counts\s+thead\s+th\s*\{[^}]*white-space:\s*normal;/u);
  assert.match(css, /\.matrix\.counts\s+\.repo-cell\s+a\s*\{[^}]*text-overflow:\s*ellipsis;/u);
  assert.match(css, /\.table-shell\s*\{\s*overflow-x:\s*clip;/u);
  assert.match(css, /\.matrix\s*\{\s*display:\s*block;\s*width:\s*100%;\s*\}/u);
  assert.match(css, /\.matrix\s+tbody\s+td\.item-cell\s*\{[^}]*flex-direction:\s*column;/u);
  assert.match(css, /\.ac-issue-row-head\s*\{[^}]*flex-wrap:\s*nowrap;/u);
  assert.match(css, /\.ac-browse-controls\s*\{/u);

  assert.match(REPORT_LAYER_CSS, /\.report-doc\s+thead\s+th\s*\{[^}]*white-space:\s*normal;/u);

  const snap = makeMinimalSnapshot();
  (snap.status.repositories[0] as Record<string, unknown>).gaps = [
    { source: "Issues", reason: "Issue signals carried forward during GitHub API budget reserve" },
    { source: "Threads", reason: "Review threads unavailable · REST fallback" },
    { source: "Checks", reason: "Only 300 check runs observed" },
  ];
  const vm = buildDashboardViewModel(snap as never);
  const html = renderMonitor(vm, new URLSearchParams("view=health-waste"), {
    liveConsole: true,
    hilEnabled: true,
  });
  assert.match(html, /title="acme\/service"/u);
  assert.match(html, /Main branch\u00a0↓/u);
  assert.match(html, /Partial data · service \(Only 300 check runs observed\)/u);
  assert.doesNotMatch(html, /Partial data · service \(Issue signals carried forward/u);
  assert.doesNotMatch(html, /Partial data · service \(Review threads unavailable/u);
});

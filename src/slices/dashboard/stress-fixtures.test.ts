import assert from "node:assert/strict";
import { test } from "node:test";

import type { KpiRollup } from "../../shared/kpi-types.ts";
import type {
  AutomationDashboardSnapshotInput,
  BottleneckFinding,
  CollectionStatus,
  CollectorMetadata,
  RepoConventionSummary,
  RepoSnapshotInput,
  TraceQueryReport,
  WorktreeAuditEntry,
  WorktreeAuditReport,
} from "../../shared/types.ts";
import { analyzeBottlenecks } from "../bottlenecks/index.ts";
import { computeFleetStatus } from "../status/index.ts";
import { queryTraces } from "../trace/index.ts";
import {
  buildDashboardViewModel,
  buildMonitorStylesheet,
  HUB_REGISTRY,
  renderAutomationDashboardHtml,
  renderMonitor,
} from "./index.ts";

const NOW = "2026-12-20T18:00:00Z";
const SHA = "abcdef0123456789abcdef0123456789abcdef01";

function makeBaseKpi(overrides: Partial<KpiRollup> = {}): KpiRollup {
  return {
    schemaVersion: 1,
    generatedAt: NOW,
    e2eLeadTime: { count: 3, p50Ms: 1_800_000, p90Ms: 3_200_000, minMs: 900_000, maxMs: 3_600_000 },
    workflowSkipRepeat: {
      totalRuns: 20,
      skippedRuns: 1,
      skipRate: 0.05,
      repeatRuns: 0,
      repeatRate: 0,
    },
    prCiHoldChurn: { totalPrs: 6, ciHoldEvents: 1, rechecksAfterHold: 0, churnRate: 0.16 },
    mergeQueue: {
      enqueuedCount: 4,
      evictedCount: 0,
      evictionRate: 0,
      residencyP50Ms: 120_000,
      residencyP90Ms: 240_000,
    },
    concurrencySaturation: {
      samples: 10,
      maxActiveSlots: 4,
      maxConcurrent: 6,
      avgUtilization: 0.67,
      saturatedCount: 0,
      saturationRate: 0,
    },
    tokenUsage: {
      totalInputTokens: 120_000,
      totalOutputTokens: 28_000,
      totalCacheReadTokens: 80_000,
      totalCacheCreationTokens: 12_000,
      peakLegTokens: 45_000,
      peakRunTokens: 90_000,
      totalCostUsd: 4.5,
      meteredCostUsd: 3.1,
      subscriptionIncludedCostUsd: 1.4,
    },
    autonomousMerge: {
      totalMerges: 8,
      autonomousMerges: 7,
      humanAssistedMerges: 1,
      autonomousMergeShare: 0.875,
      laneEligibleMerges: 7,
      laneEligibleAutonomousMerges: 7,
      laneEligibleManualMerges: 0,
      humanAuthoredMerges: 1,
      laneEligibleAutonomousMergeShare: 1,
    },
    postMergeRevert: { totalMerges: 8, revertedMerges: 0, revertRate: 0 },
    perfBudget: {
      checksCount: 12,
      budgetBreaches: 0,
      maxDurationMs: 240_000,
      p95DurationMs: 210_000,
      budgetMs: 600_000,
    },
    ...overrides,
  };
}

function makeConvention(repo: string, valid = true): RepoConventionSummary {
  return {
    repository: repo,
    hasAutomationConfig: true,
    configValid: valid,
    configError: valid ? null : "invalid stage entry",
    enabledStages: ["work-triage", "work-implementation", "pull-request-review"],
    explicitEnabledStages: ["work-triage", "pull-request-review"],
    disabledStages: ["scheduled-sweep"],
    conwipEnabled: true,
    conwipLowWater: 1,
    conwipHighWater: 4,
    defaultAdapter: "claude-code",
    configuredReviewers: ["code-review", "security-review"],
    executionMode: "autonomous",
  };
}

function makeSingleFixture(): AutomationDashboardSnapshotInput {
  const status = computeFleetStatus(
    [
      {
        owner: "acme",
        repo: "solo",
        observedAt: NOW,
        openReadyIssues: 1,
        activeWipSlots: 1,
        maxConcurrent: 2,
        prs: [
          {
            number: 1,
            headSha: SHA,
            baseRef: "main",
            state: "OPEN",
            isDraft: false,
            mergeable: "MERGEABLE",
            reviewDecision: "APPROVED",
            checks: [{ name: "CI", kind: "check", state: "SUCCESS" }],
            unresolvedThreads: [],
            hadPreviousPassingCi: true,
            ownerGatePending: false,
          },
        ],
        prTimestamps: [{ number: 1, createdAt: "2026-12-20T16:00:00Z", title: "feat: single PR" }],
      },
    ],
    { observedAt: NOW },
  );
  const bottlenecks = analyzeBottlenecks({
    observedAt: NOW,
    events: [{ kind: "e2e-lead-time", leadTimeMs: 900_000 }],
  });
  const traces = queryTraces(
    [
      {
        kind: "lane-outcome",
        traceId: "1".repeat(32),
        spanId: "a".repeat(16),
        repository: "acme/solo",
        lane: "pull-request-review",
        stage: "pr-pipeline",
        outcome: "success",
        durationMs: 45_000,
        recordedAt: NOW,
      },
    ],
    { observedAt: NOW },
  );
  const worktrees: WorktreeAuditReport = {
    schemaVersion: 1,
    observedAt: NOW,
    readOnly: true,
    totalWorktrees: 1,
    dirtyCount: 0,
    staleCount: 0,
    lockedCount: 0,
    entries: [
      {
        repository: "acme/solo",
        path: "/work/acme-solo",
        branch: "main",
        headSha: SHA,
        dirty: false,
        detached: false,
        locked: false,
        prunable: false,
        stale: false,
        reasons: [],
      },
    ],
  };
  return {
    status,
    bottlenecks,
    traces,
    worktrees,
    history: [makeBaseKpi()],
    repoConventions: [makeConvention("acme/solo")],
  };
}

function buildMaxDensityRepos(): {
  readonly repoInputs: RepoSnapshotInput[];
  readonly conventions: RepoConventionSummary[];
  readonly worktreeEntries: WorktreeAuditEntry[];
} {
  const repoInputs: RepoSnapshotInput[] = [];
  const conventions: RepoConventionSummary[] = [];
  const worktreeEntries: WorktreeAuditEntry[] = [];
  for (let i = 1; i <= 50; i += 1) {
    const repo = `svc-${String(i).padStart(2, "0")}`;
    const full = `acme/${repo}`;
    const prs = [1, 2, 3, 4].map((offset) => {
      const num = i * 10 + offset;
      const blocked = offset === 1;
      const waiting = offset === 2;
      return {
        number: num,
        headSha: SHA,
        baseRef: "main",
        state: "OPEN" as const,
        isDraft: offset === 4,
        mergeable: blocked ? ("CONFLICTING" as const) : ("MERGEABLE" as const),
        reviewDecision: blocked || waiting ? ("REVIEW_REQUIRED" as const) : ("APPROVED" as const),
        checks: [
          {
            name: "ci-verify",
            kind: "check" as const,
            state: blocked
              ? ("FAILURE" as const)
              : waiting
                ? ("PENDING" as const)
                : ("SUCCESS" as const),
          },
        ],
        unresolvedThreads: [],
        hadPreviousPassingCi: blocked,
        ownerGatePending: waiting,
      };
    });
    repoInputs.push({
      owner: "acme",
      repo,
      observedAt: NOW,
      openReadyIssues: i % 5,
      activeWipSlots: i % 6,
      maxConcurrent: 4,
      prs,
      prTimestamps: prs.map((p) => ({
        number: p.number,
        createdAt: "2026-12-19T12:00:00Z",
        title: `fix(${repo}): resolve check #${p.number}`,
      })),
    });
    conventions.push(makeConvention(full, i % 10 !== 0));
    worktreeEntries.push({
      repository: full,
      path: `/worktrees/${repo}-wt`,
      branch: `feat/work-${i}`,
      headSha: SHA,
      dirty: i % 4 === 0,
      detached: i % 7 === 0,
      locked: i % 9 === 0,
      prunable: false,
      stale: i % 3 === 0,
      reasons: i % 4 === 0 ? ["dirty working tree"] : [],
    });
  }
  return { repoInputs, conventions, worktreeEntries };
}

function makeMaxDensityFixture(): AutomationDashboardSnapshotInput {
  const { repoInputs, conventions, worktreeEntries } = buildMaxDensityRepos();
  const findings: BottleneckFinding[] = [];
  const traceEntries: TraceQueryReport["traces"][number][] = [];
  const stages = [
    "work-triage",
    "triage-explore",
    "work-implementation",
    "pull-request-review",
    "pull-request-unblock",
    "pull-request-merge",
    "scheduled-sweep",
  ] as const;

  for (let a = 1; a <= 100; a += 1) {
    findings.push({
      id: `alert-${a}`,
      category: a % 3 === 0 ? "perf-budget" : a % 2 === 0 ? "pr-blocker" : "draft-pr",
      severity: a <= 25 ? "high" : a <= 65 ? "medium" : "low",
      summary: `Alert #${a} for acme/svc-${String((a % 50) + 1).padStart(2, "0")} PR #${a * 2}`,
      metricValue: a,
      repository: `acme/svc-${String((a % 50) + 1).padStart(2, "0")}`,
    });
  }

  for (let t = 0; t < 50; t += 1) {
    const spans = Array.from({ length: 10 }, (_, sIdx) => {
      const stage = stages[(t + sIdx) % stages.length] ?? "work-triage";
      return {
        spanId: `sp-${t}-${sIdx}`,
        parentSpanId: null,
        name: `${stage}-span-${sIdx}`,
        stage,
        lane: stage,
        status: sIdx === 0 ? "failure" : "success",
        durationMs: 15_000 + sIdx * 5_000,
        recordedAt: NOW,
        repository: `acme/svc-${String((t % 50) + 1).padStart(2, "0")}`,
      };
    });
    traceEntries.push({
      traceId: `trace-${String(t).padStart(4, "0")}`,
      entityKind: "pull_request",
      entityId: String(100 + t),
      spanCount: spans.length,
      spans,
    });
  }

  const handoffReasons = Object.fromEntries(
    Array.from({ length: 15 }, (_, idx) => [`reason_${idx + 1}`, idx + 1]),
  );

  return {
    status: computeFleetStatus(repoInputs, { observedAt: NOW }),
    bottlenecks: {
      schemaVersion: 1,
      observedAt: NOW,
      kpiRollup: makeBaseKpi(),
      bottlenecks: findings,
      wasteSummary: {
        maxTurnsCount: 12,
        maxTurnsCostUsd: 42.5,
        fallbackHandoffCount: 30,
        fallbackCostUsd: 18.2,
        failedRunCostUsd: 55.1,
        handoffReasons,
      },
    },
    traces: { schemaVersion: 1, observedAt: NOW, traces: traceEntries },
    worktrees: {
      schemaVersion: 1,
      observedAt: NOW,
      readOnly: true,
      totalWorktrees: worktreeEntries.length,
      dirtyCount: worktreeEntries.filter((w) => w.dirty).length,
      staleCount: worktreeEntries.filter((w) => w.stale).length,
      lockedCount: worktreeEntries.filter((w) => w.locked).length,
      entries: worktreeEntries,
    },
    history: Array.from({ length: 12 }, (_, idx) =>
      makeBaseKpi({
        e2eLeadTime: {
          count: 10,
          p50Ms: 1_200_000 + idx * 90_000,
          p90Ms: 3_000_000,
          minMs: 600_000,
          maxMs: 4_000_000,
        },
      }),
    ),
    repoConventions: conventions,
  };
}

interface TextFixtureSpec {
  readonly owner: string;
  readonly repo: string;
  readonly prTitle: string;
  readonly checkName: string;
  readonly wtPath: string;
}

function makeNamedTextFixture(spec: TextFixtureSpec): AutomationDashboardSnapshotInput {
  const full = `${spec.owner}/${spec.repo}`;
  const status = computeFleetStatus(
    [
      {
        owner: spec.owner,
        repo: spec.repo,
        observedAt: NOW,
        openReadyIssues: 2,
        activeWipSlots: 1,
        maxConcurrent: 3,
        prs: [
          {
            number: 7,
            headSha: SHA,
            baseRef: "main",
            state: "OPEN",
            isDraft: false,
            mergeable: "MERGEABLE",
            reviewDecision: "REVIEW_REQUIRED",
            checks: [{ name: spec.checkName, kind: "check", state: "FAILURE" }],
            unresolvedThreads: [],
            hadPreviousPassingCi: false,
            ownerGatePending: true,
          },
        ],
        prTimestamps: [{ number: 7, createdAt: "2026-12-18T12:00:00Z", title: spec.prTitle }],
      },
    ],
    { observedAt: NOW },
  );
  return {
    status,
    bottlenecks: {
      schemaVersion: 1,
      observedAt: NOW,
      kpiRollup: makeBaseKpi({
        perfBudget: {
          checksCount: 4,
          budgetBreaches: 1,
          maxDurationMs: 900_000,
          p95DurationMs: 900_000,
          budgetMs: 600_000,
        },
      }),
      bottlenecks: [
        {
          id: "perf-1",
          category: "perf-budget",
          severity: "high",
          summary: `${spec.checkName} exceeded budget on ${full}`,
          metricValue: 900_000,
          threshold: 600_000,
          repository: full,
          topOffenders: [
            {
              job: spec.checkName,
              repository: full,
              durationMs: 900_000,
              budgetMs: 600_000,
              url: `https://github.com/${full}/actions/runs/999`,
            },
          ],
        },
      ],
    },
    traces: { schemaVersion: 1, observedAt: NOW, traces: [] },
    worktrees: {
      schemaVersion: 1,
      observedAt: NOW,
      readOnly: true,
      totalWorktrees: 1,
      dirtyCount: 1,
      staleCount: 0,
      lockedCount: 0,
      entries: [
        {
          repository: full,
          path: spec.wtPath,
          branch: "feat/unbroken",
          headSha: SHA,
          dirty: true,
          detached: false,
          locked: false,
          prunable: false,
          stale: false,
          reasons: ["dirty"],
        },
      ],
    },
    repoConventions: [makeConvention(full)],
  };
}

function makeDegradedHilFixture(): AutomationDashboardSnapshotInput {
  const status = computeFleetStatus(
    [
      {
        owner: "acme",
        repo: "degraded-api",
        observedAt: NOW,
        stale: true,
        gaps: [
          { source: "Issues", reason: "rate-limited" },
          { source: "Checks", pr: 12, reason: "timeout" },
        ],
        openReadyIssues: 3,
        activeWipSlots: 4,
        maxConcurrent: 2,
        prs: [
          {
            number: 12,
            headSha: SHA,
            baseRef: "main",
            state: "OPEN",
            isDraft: false,
            mergeable: "CONFLICTING",
            reviewDecision: "CHANGES_REQUESTED",
            checks: [{ name: "e2e", kind: "check", state: "FAILURE" }],
            unresolvedThreads: [{ id: "t1", path: "src/app.ts", resolved: false, outdated: false }],
            hadPreviousPassingCi: true,
            ownerGatePending: true,
          },
        ],
      },
    ],
    { observedAt: NOW },
  );
  const collector: CollectorMetadata = {
    discoveryMode: "org",
    cycleCount: 3,
    startedAt: "2026-12-20T17:58:00Z",
    completedAt: "2026-12-20T17:59:00Z",
    lastSuccessAt: "2026-12-20T17:30:00Z",
    errors: [{ repository: "acme/degraded-api", message: "API budget reserve" }],
    historyLimits: [{ repository: "acme/degraded-api", message: "Capped at 200 workflow runs" }],
    cacheEntries: 12,
    since: "2026-12-13T00:00:00Z",
    latestEventAt: NOW,
    durationsMs: { Total: 4_200, Status: 1_800, Traces: 2_400 },
  };
  return {
    status,
    collector,
    budget: {
      requestsSent: 4950,
      notModifiedHits: 1200,
      remaining: 50,
      limit: 5000,
      resetAtIso: "2026-12-20T18:45:00Z",
      peakUtilizationRatio: 0.99,
    },
    repoConventions: [makeConvention("acme/degraded-api", false)],
  };
}

function makeExtremeNumbersFixture(): AutomationDashboardSnapshotInput {
  const fiveHundredDaysMs = 500 * 86_400_000;
  const extremeKpi = makeBaseKpi({
    e2eLeadTime: {
      count: 999_999,
      p50Ms: fiveHundredDaysMs,
      p90Ms: fiveHundredDaysMs,
      minMs: 0,
      maxMs: fiveHundredDaysMs,
    },
    tokenUsage: {
      totalInputTokens: 2_500_000_000,
      totalOutputTokens: 999_999,
      totalCacheReadTokens: 1_200_000_000_000,
      totalCacheCreationTokens: 0,
      peakLegTokens: 999_999,
      peakRunTokens: 2_500_000_000,
      totalCostUsd: 12_345_678.9,
      meteredCostUsd: 12_345_678.9,
      subscriptionIncludedCostUsd: 0,
    },
    perfBudget: {
      checksCount: 100,
      budgetBreaches: 2,
      maxDurationMs: -500,
      p95DurationMs: 0,
      budgetMs: 600_000,
    },
  });
  return {
    ...makeSingleFixture(),
    bottlenecks: {
      schemaVersion: 1,
      observedAt: NOW,
      kpiRollup: extremeKpi,
      bottlenecks: [],
      wasteSummary: {
        maxTurnsCount: 999_999,
        maxTurnsCostUsd: 1_234_567.89,
        fallbackHandoffCount: 12_345,
        fallbackCostUsd: -12.34,
        failedRunCostUsd: 2_345_678.9,
        handoffReasons: { budget: 999_999 },
      },
    },
    history: [extremeKpi, makeBaseKpi()],
  };
}

interface StressFixture {
  readonly name: string;
  readonly snapshot: AutomationDashboardSnapshotInput;
  readonly hilEnabled?: boolean;
  readonly collection?: CollectionStatus;
}

function buildAllStressFixtures(): readonly StressFixture[] {
  const coldCollector: CollectorMetadata = {
    discoveryMode: "org",
    cycleCount: 0,
    startedAt: NOW,
    errors: [],
    historyLimits: [],
    cacheEntries: 0,
    durationsMs: {},
  };
  const longSlug = `${"very-long-unbroken-repository-segment-".repeat(2)}end-95chars`;
  return [
    { name: "empty", snapshot: {} },
    {
      name: "cold-start",
      snapshot: { collector: coldCollector },
      collection: {
        enabled: true,
        state: "active",
        pollIntervalMs: 60_000,
        budgetReserve: 500,
        source: "config",
        message: "Collecting initial snapshot",
      },
    },
    { name: "single", snapshot: makeSingleFixture() },
    { name: "max-density", snapshot: makeMaxDensityFixture() },
    {
      name: "long-unbroken",
      snapshot: makeNamedTextFixture({
        owner: "org-alpha",
        repo: longSlug,
        prTitle: `fix(${longSlug}): ${"SuperLongUnbrokenIdentifierWithoutAnyWhitespace".repeat(2)}`,
        checkName: `check_${"extremely_long_continuous_job_name_segment".repeat(2)}`,
        wtPath: `/var/lib/automation/worktrees/${"unbroken_directory_path_segment".repeat(3)}`,
      }),
    },
    {
      name: "cjk-rtl",
      snapshot: makeNamedTextFixture({
        owner: "東京サービス",
        repo: "شركة-الأتمتة-検証自動化",
        prTitle: "PR #7 認証トークン検証 · תיקון בדיקות אינטגרציה אוטומטיות",
        checkName: "בדיקת-ci-日本語チェック",
        wtPath: "/work/東京/شركة/repo",
      }),
    },
    {
      name: "degraded-hil",
      snapshot: makeDegradedHilFixture(),
      hilEnabled: true,
      collection: {
        enabled: true,
        state: "budget-reserve",
        pollIntervalMs: 300_000,
        budgetReserve: 500,
        source: "app",
        message: "Waiting for GitHub API budget reserve",
      },
    },
    { name: "extreme-numbers", snapshot: makeExtremeNumbersFixture() },
    {
      name: "pseudolocalized",
      snapshot: makeNamedTextFixture({
        owner: "Þřǿĵḗƈŧ-Áúŧǿḿȧŧīǿƞ",
        repo: "Řḗƥǿşīŧǿřẏ-Ẅǿřķƒŀǿẃ-Ḗẋƥȧƞḓḗḓ",
        prTitle: "[Ƒīẋ ŧǿķḗƞ ṽȧŀīḓȧŧīǿƞ ḗḓɠḗ ƈȧşḗş ẃīŧħ ḓīȧƈřīŧīƈş ȧƞḓ ŀǿƞɠ ŀȧƀḗŀş]",
        checkName: "[Ṽḗřīƒīƈȧŧīǿƞ-Şúīŧḗ-Ḗẋŧḗƞḓḗḓ]",
        wtPath: "/ẃǿřķŧřḗḗş/ƥşḗúḓǿŀǿƈȧŀīẑḗḓ-ƥȧŧħ",
      }),
    },
  ];
}

function assertUniqueIds(html: string, label: string): void {
  const seen = new Set<string>();
  for (const match of html.matchAll(/\sid="([^"]+)"/gu)) {
    const id = match[1] ?? "";
    assert.equal(seen.has(id), false, `${label}: duplicate DOM id="${id}"`);
    seen.add(id);
  }
}

function assertHeadingHierarchy(html: string, label: string): void {
  const levels = [...html.matchAll(/<h([1-6])\b/giu)].map((m) => Number(m[1]));
  assert.ok(levels.length > 0, `${label}: expected at least one heading`);
  assert.equal(levels[0], 1, `${label}: first heading must be <h1> (got h${levels[0]})`);
  for (let i = 1; i < levels.length; i += 1) {
    const prev = levels[i - 1] ?? 1;
    const curr = levels[i] ?? 1;
    assert.ok(curr <= prev + 1, `${label}: heading level skipped from h${prev} to h${curr}`);
  }
}

function assertUniqueRegionLandmarks(html: string, label: string): void {
  const names = new Set<string>();
  for (const match of html.matchAll(/<[^>]+role="region"[^>]*>/giu)) {
    const tag = match[0];
    const ariaLabel = /\saria-label="([^"]+)"/iu.exec(tag)?.[1];
    const ariaBy = /\saria-labelledby="([^"]+)"/iu.exec(tag)?.[1];
    const key = ariaLabel ? `label:${ariaLabel}` : ariaBy ? `by:${ariaBy}` : "";
    if (!key) continue;
    assert.equal(names.has(key), false, `${label}: duplicate role="region" landmark ${key}`);
    names.add(key);
  }
}

function normalizeLabelText(raw: string): string {
  return raw
    .replace(/<svg\b[\s\S]*?<\/svg>/giu, " ")
    .replace(/<kbd\b[\s\S]*?<\/kbd>/giu, " ")
    .replace(/<[^>]+aria-hidden="true"[^>]*>[\s\S]*?<\/[^>]+>/giu, " ")
    .replace(/<[^>]+>/gu, " ")
    .replace(/&amp;/gu, "&")
    .replace(/&lt;/gu, "<")
    .replace(/&gt;/gu, ">")
    .replace(/&quot;/gu, '"')
    .replace(/&#39;/gu, "'")
    .replace(/[×↑↓→↗›‹…·]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim()
    .toLowerCase();
}

function assertLabelInName(html: string, label: string): void {
  for (const match of html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/giu)) {
    const attrs = match[1] ?? "";
    const body = match[2] ?? "";
    const ariaLabel = /\saria-label="([^"]+)"/iu.exec(attrs)?.[1];
    if (!ariaLabel) continue;
    const visible = normalizeLabelText(body);
    if (!visible) continue;
    const normalizedAria = normalizeLabelText(ariaLabel);
    assert.ok(
      normalizedAria.includes(visible),
      `${label}: WCAG 2.5.3 Label in Name violation (aria-label="${ariaLabel}", visible="${visible}")`,
    );
  }
}

function assertUniqueSvgDefs(html: string, label: string): void {
  const seen = new Set<string>();
  for (const match of html.matchAll(/<(?:clipPath|pattern)\b[^>]*\sid="([^"]+)"/giu)) {
    const id = match[1] ?? "";
    assert.equal(seen.has(id), false, `${label}: colliding SVG defs id="${id}"`);
    seen.add(id);
  }
}

function assertDocumentInvariants(html: string, label: string): void {
  const stripped = html.replace(/<style\b[\s\S]*?<\/style>/giu, "");
  assert.doesNotMatch(stripped, /\bNaN\b/u, `${label}: rendered NaN`);
  assert.doesNotMatch(stripped, /\bundefined\b/u, `${label}: rendered undefined`);
  assert.doesNotMatch(stripped, /\u2014/u, `${label}: rendered em-dash`);
  assert.doesNotMatch(stripped, /\sstyle="/iu, `${label}: emitted forbidden inline style="..."`);
  assertUniqueIds(stripped, label);
  assertHeadingHierarchy(stripped, label);
  assertUniqueRegionLandmarks(stripped, label);
  assertLabelInName(stripped, label);
  assertUniqueSvgDefs(stripped, label);
}

test("All 9 deterministic stress fixtures pass accessibility, ID, SVG, copy, and zero-inline-style invariants across all 7 hubs and /report", () => {
  const fixtures = buildAllStressFixtures();
  assert.equal(fixtures.length, 9);

  for (const fixture of fixtures) {
    const baseVm = buildDashboardViewModel(fixture.snapshot, {
      generatedAt: NOW,
      apiStateUrl: "/api/state",
    });
    const vm = fixture.collection ? { ...baseVm, collection: fixture.collection } : baseVm;

    for (const hub of HUB_REGISTRY) {
      const html = renderMonitor(vm, new URLSearchParams(`view=${hub.id}`), {
        liveConsole: true,
        hilEnabled: Boolean(fixture.hilEnabled),
        csrfToken: "stress-csrf-token",
      });
      assertDocumentInvariants(html, `${fixture.name}/${hub.id}`);
    }

    if (fixture.name === "degraded-hil") {
      const pausedVm = {
        ...vm,
        collection: {
          enabled: false as const,
          state: "paused" as const,
          pollIntervalMs: 300_000,
          budgetReserve: 500,
          source: "app" as const,
          message: "Paused by operator",
        },
      };
      const pausedHtml = renderMonitor(pausedVm, new URLSearchParams("view=overview"), {
        liveConsole: true,
        hilEnabled: true,
        csrfToken: "stress-csrf-token",
      });
      assertDocumentInvariants(pausedHtml, "degraded-hil/paused");
    }

    if (fixture.name === "max-density") {
      const subTabQueries = [
        "view=pulls&tab=pulls&size=25&page=2",
        "view=pulls&tab=alerts",
        "view=pulls&tab=slow",
        "view=pulls&tab=main",
        "view=repositories&tab=configuration",
        "view=delivery&tab=activity",
        "view=delivery&tab=metrics",
        "view=spend&tab=limits",
        "view=spend&tab=models",
        "view=spend&tab=credentials",
        "view=diagnostics&tab=traces",
        "view=diagnostics&tab=worktrees",
        "view=diagnostics&tab=sources",
      ];
      for (const qs of subTabQueries) {
        const subHtml = renderMonitor(vm, new URLSearchParams(qs), {
          liveConsole: true,
          csrfToken: "stress-csrf-token",
        });
        assertDocumentInvariants(subHtml, `max-density/${qs}`);
      }
    }

    const servedReport = renderAutomationDashboardHtml(fixture.snapshot, {
      generatedAt: NOW,
      apiStateUrl: "/api/state",
      served: true,
      refreshIntervalSec: fixture.name === "degraded-hil" ? null : 60,
    });
    assertDocumentInvariants(servedReport, `${fixture.name}/report-served`);

    const staticReport = renderAutomationDashboardHtml(fixture.snapshot, {
      generatedAt: NOW,
      served: false,
    });
    assertDocumentInvariants(staticReport, `${fixture.name}/report-static`);
  }
});

test("motion choreography stylesheet enforces scoped View Transitions, @starting-style, progress/skeleton/counter-punch, and frozen-motion hook", () => {
  const css = buildMonitorStylesheet();
  assert.match(css, /view-transition-name:\s*workspace-main/u);
  assert.match(css, /::view-transition-old\(workspace-main\)/u);
  assert.match(css, /::view-transition-new\(workspace-main\)/u);
  assert.match(css, /@starting-style/u);
  assert.match(css, /allow-discrete/u);
  assert.match(css, /@keyframes counter-punch/u);
  assert.match(css, /\.nav-progress-bar\s*\{/u);
  assert.match(css, /\.skeleton-line\s*\{/u);
  assert.match(css, /\.toast-undo-btn\s*\{/u);
  assert.match(css, /:root\[data-frozen-motion="true"\]\s*\*/u);
});

import assert from "node:assert/strict";
import { test } from "node:test";

import { computeKpiRollup } from "../../shared/kpi-rollup.ts";
import {
  collectPaginatedClosedPrs,
  enrichPrEventsWithDevExSignals,
} from "./devex-event-mappers.ts";
import { createGitHubEtagClient } from "./github-etag-client.ts";
import { createRepoMetadataProvider } from "./repo-metadata-provider.ts";
import { createTelemetryCollector } from "./telemetry-collector.ts";
import { buildTestZip } from "./test-zip.ts";

test("collectPaginatedClosedPrs paginates beyond the 30-PR cap and filters revert-tooling false positives", async () => {
  const page1 = Array.from({ length: 100 }, (_, i) => ({
    number: 300 - i,
    title:
      i === 0
        ? "feat: add silent-revert detector"
        : i === 1
          ? 'Revert "feat: break auth"'
          : i === 2
            ? "fix(ci): repair cache key"
            : `chore: update item ${i}`,
    created_at: "2026-12-18T10:00:00Z",
    updated_at: "2026-12-19T10:00:00Z",
    merged_at: "2026-12-19T10:00:00Z",
    head: { ref: "automation/task" },
    user: { type: "Bot", login: "github-actions[bot]" },
    labels: i === 3 ? [{ name: "post-merge: reverted" }] : [],
  }));
  const page2 = Array.from({ length: 40 }, (_, i) => ({
    number: 200 - i,
    title: `feat: page 2 change ${i}`,
    created_at: "2026-12-17T10:00:00Z",
    updated_at: "2026-12-17T12:00:00Z",
    merged_at: "2026-12-17T12:00:00Z",
    head: { ref: "automation/task" },
    user: { type: "Bot", login: "github-actions[bot]" },
    labels: [],
  }));

  const client = createGitHubEtagClient({
    token: "tok",
    fetchImpl: async (url) => {
      const parsed = new URL(String(url));
      const page = parsed.searchParams.get("page");
      if (page === "1") {
        return Response.json(page1, {
          headers: { link: '<https://api.github.com/next?page=2>; rel="next"' },
        });
      }
      return Response.json(page2);
    },
  });

  const limits: string[] = [];
  const events = await collectPaginatedClosedPrs({
    client,
    owner: "acme",
    repo: "app",
    repoKey: "acme/app",
    cutoffMs: null,
    onLimit: (_repo, msg) => limits.push(msg),
  });

  const merges = events.filter((e) => e.kind === "pr-merge");
  assert.equal(merges.length, 140);
  assert.equal(limits.length, 0);

  const rollup = computeKpiRollup(events, { generatedAt: "2026-12-20T00:00:00Z" });
  assert.equal(rollup.postMergeRevert.totalMerges, 140);
  assert.equal(rollup.postMergeRevert.explicitReverts, 1);
  assert.equal(rollup.postMergeRevert.labeledReverts, 1);
  assert.equal(rollup.postMergeRevert.revertedMerges, 2);
  assert.equal(rollup.postMergeRevert.fixForwardMerges, 1);
});

test("enrichPrEventsWithDevExSignals correlates 3-phase latency, pending releases, review rounds, and silent-revert demotions", () => {
  const prEvents = [
    {
      kind: "pr-merge",
      repository: "acme/app",
      prNumber: 10,
      createdAt: "2026-12-20T08:00:00Z",
      mergedAt: "2026-12-20T09:00:00Z",
      recordedAt: "2026-12-20T09:00:00Z",
      autonomous: true,
      reverted: false,
    },
    {
      kind: "pr-merge",
      repository: "acme/app",
      prNumber: 11,
      createdAt: "2026-12-20T10:00:00Z",
      mergedAt: "2026-12-20T11:00:00Z",
      recordedAt: "2026-12-20T11:00:00Z",
      autonomous: true,
      reverted: false,
    },
  ];
  const rawRuns = [
    {
      id: 101,
      path: ".github/workflows/on-pull-request-review.yml",
      status: "completed",
      conclusion: "failure",
      head_sha: "sha1",
      updated_at: "2026-12-20T08:15:00Z",
      pull_requests: [{ number: 10 }],
    },
    {
      id: 102,
      path: ".github/workflows/on-pull-request-review.yml",
      status: "completed",
      conclusion: "success",
      head_sha: "sha2",
      updated_at: "2026-12-20T08:30:00Z",
      pull_requests: [{ number: 10 }],
    },
    {
      id: 103,
      path: ".github/workflows/release-tag.yml",
      status: "completed",
      conclusion: "success",
      event: "push",
      head_branch: "main",
      head_sha: "merge-sha-10",
      created_at: "2026-12-20T09:30:00Z",
      updated_at: "2026-12-20T09:45:00Z",
    },
    {
      id: 104,
      path: ".github/workflows/on-pull-request-review.yml",
      status: "completed",
      conclusion: "success",
      head_sha: "sha3",
      updated_at: "2026-12-20T10:20:00Z",
      pull_requests: [{ number: 11 }],
    },
    {
      id: 105,
      path: ".github/workflows/maintenance-check-links.yml",
      status: "completed",
      conclusion: "success",
      event: "schedule",
      head_branch: "main",
      head_sha: "main-sha",
      created_at: "2026-12-20T11:20:00Z",
      updated_at: "2026-12-20T11:30:00Z",
    },
  ];

  const enriched = enrichPrEventsWithDevExSignals({
    prEvents,
    rawRuns,
    artifactRecords: [],
    repoKey: "acme/app",
    observedAt: "2026-12-20T12:00:00Z",
    snapshot: {
      owner: "acme",
      repo: "app",
      observedAt: "2026-12-20T12:00:00Z",
      prs: [],
      unattendedMergeDemotions: [
        {
          number: 99,
          signal: "silent-revert",
          sha: "deadbeef1234",
          title: "Silent revert detected",
          createdAt: "2026-12-20T11:30:00Z",
        },
      ],
    },
  });

  const rollup = computeKpiRollup(enriched, { generatedAt: "2026-12-20T12:00:00Z" });
  assert.equal(rollup.devexLatency.pushToApprovalMs.count, 2);
  assert.equal(rollup.devexLatency.pushToApprovalMs.p50Ms, 20 * 60_000);
  assert.equal(rollup.devexLatency.approvalToMergeMs.count, 2);
  assert.equal(rollup.devexLatency.mergeToReleaseMs.count, 1);
  assert.equal(rollup.devexLatency.mergeToReleaseMs.p50Ms, 45 * 60_000);
  assert.equal(rollup.devexLatency.pendingReleaseCount, 1);
  assert.equal(rollup.reviewRounds.reviewRoundsP95, 2);
  assert.equal(rollup.postMergeRevert.silentReverts, 1);
});

test("createTelemetryCollector ingests automation-evals-* ZIP artifacts and RepoMetadataProvider detects docs/review/policy.md", async () => {
  const evalSummary = {
    schemaVersion: 1,
    suite: "pr-review",
    mode: "deterministic",
    runAt: "2026-12-20T11:00:00Z",
    casesEvaluated: 44,
    recall: 0.88,
    precision: 0.93,
    baselinePass: true,
  };
  const zipBytes = buildTestZip([
    { name: "eval-summary.v1.json", content: JSON.stringify(evalSummary) },
  ]);

  const client = createGitHubEtagClient({
    token: "tok",
    fetchImpl: async (url) => {
      const p = new URL(String(url)).pathname;
      if (p.endsWith("/actions/artifacts")) {
        return Response.json({
          total_count: 1,
          artifacts: [
            {
              id: 8801,
              name: "automation-evals-pr-review-9001-1",
              expired: false,
              updated_at: "2026-12-20T11:00:00Z",
              workflow_run: { id: 9001, run_attempt: 1 },
            },
          ],
        });
      }
      if (p.endsWith("/actions/artifacts/8801/zip")) {
        return new Response(Buffer.from(zipBytes), { status: 200 });
      }
      if (p.endsWith("/contents/docs/review")) {
        return Response.json([{ name: "policy.md", type: "file" }]);
      }
      if (p.endsWith("/actions/workflows")) {
        return Response.json({
          workflows: [
            {
              path: ".github/workflows/on-red-main-recovery.yml",
              name: "Red Main",
              state: "active",
            },
          ],
        });
      }
      if (p.endsWith("/labels")) return Response.json([]);
      if (p.endsWith("/pulls")) return Response.json([]);
      if (p.endsWith("/actions/runs")) return Response.json({ workflow_runs: [] });
      return new Response("not found", { status: 404 });
    },
  });

  const meta = await createRepoMetadataProvider(client).loadRepoMetadata({
    owner: "acme",
    repo: "core",
  });
  assert.equal(meta.hasPolicyFile, true);
  assert.equal(meta.workflows[0]?.stem, "on-red-main-recovery");

  const collector = createTelemetryCollector({ client });
  const records = await collector.collectCycle({
    targets: [{ owner: "acme", repo: "core", defaultBranch: "main" }],
    snapshots: [],
    observedAt: "2026-12-20T12:00:00Z",
  });

  const rollup = computeKpiRollup(records, { generatedAt: "2026-12-20T12:00:00Z" });
  assert.equal(rollup.evalBaselines.runCount, 1);
  assert.equal(rollup.evalBaselines.recall, 0.88);
  assert.equal(rollup.evalBaselines.precision, 0.93);
  assert.equal(rollup.evalBaselines.baselinePass, true);
  assert.equal(rollup.evalBaselines.casesEvaluated, 44);
  assert.equal(rollup.evalBaselines.lastRunAt, "2026-12-20T11:00:00Z");
});

test("enrichPrEventsWithDevExSignals deduplicates review rounds across rawRuns and artifacts sharing runId", () => {
  const prEvents = [
    {
      kind: "pr-merge",
      repository: "acme/app",
      prNumber: 42,
      createdAt: "2026-12-20T08:00:00Z",
      mergedAt: "2026-12-20T09:00:00Z",
      recordedAt: "2026-12-20T09:00:00Z",
      autonomous: true,
      reverted: false,
    },
  ];
  const rawRuns = [
    {
      id: 5001,
      path: ".github/workflows/on-pull-request-review.yml",
      status: "completed",
      conclusion: "success",
      head_sha: "abc123def",
      created_at: "2026-12-20T08:05:00Z",
      updated_at: "2026-12-20T08:15:00Z",
      pull_requests: [{ number: 42 }],
    },
  ];
  const artifactRecords = [
    {
      kind: "lane-outcome",
      repository: "acme/app",
      lane: "code-review",
      entityKind: "pr",
      entityId: "42",
      runId: "5001",
      outcome: "success",
      recordedAt: "2026-12-20T08:15:00Z",
    },
  ];

  const enriched = enrichPrEventsWithDevExSignals({
    prEvents,
    rawRuns,
    artifactRecords,
    repoKey: "acme/app",
    observedAt: "2026-12-20T10:00:00Z",
  });
  assert.equal(enriched[0]?.reviewRounds, 1);
  const rollup = computeKpiRollup(enriched, { generatedAt: "2026-12-20T10:00:00Z" });
  assert.equal(rollup.reviewRounds.reviewRoundsP50, 1);
  assert.equal(rollup.reviewRounds.reviewRoundsP95, 1);
});

test("enrichPrEventsWithDevExSignals validates release ref/revision and leaves PRs older than the run window unknown", () => {
  const prEvents = [
    {
      kind: "pr-merge",
      repository: "acme/app",
      prNumber: 1,
      baseBranch: "main",
      mergeCommitSha: "old-pr-sha",
      createdAt: "2026-11-20T08:00:00Z",
      mergedAt: "2026-11-20T09:00:00Z",
      recordedAt: "2026-11-20T09:00:00Z",
    },
    {
      kind: "pr-merge",
      repository: "acme/app",
      prNumber: 2,
      baseBranch: "main",
      mergeCommitSha: "sha-pr-2",
      createdAt: "2026-12-20T08:00:00Z",
      mergedAt: "2026-12-20T09:00:00Z",
      recordedAt: "2026-12-20T09:00:00Z",
    },
    {
      kind: "pr-merge",
      repository: "acme/app",
      prNumber: 3,
      baseBranch: "main",
      mergeCommitSha: "sha-pr-3",
      createdAt: "2026-12-20T09:10:00Z",
      mergedAt: "2026-12-20T09:20:00Z",
      recordedAt: "2026-12-20T09:20:00Z",
    },
  ];

  const rawRuns = [
    {
      id: 700,
      path: ".github/workflows/deploy-prod.yml",
      status: "completed",
      conclusion: "success",
      event: "push",
      head_branch: "main",
      head_sha: "earlier-commit",
      created_at: "2026-12-20T08:50:00Z",
      updated_at: "2026-12-20T09:05:00Z",
    },
    {
      id: 701,
      path: ".github/workflows/deploy-preview.yml",
      status: "completed",
      conclusion: "success",
      event: "push",
      head_branch: "feat/preview-branch",
      head_sha: "preview-sha",
      created_at: "2026-12-20T09:25:00Z",
      updated_at: "2026-12-20T09:30:00Z",
    },
    {
      id: 702,
      path: ".github/workflows/release-prod.yml",
      status: "completed",
      conclusion: "success",
      event: "push",
      head_branch: "main",
      head_sha: "sha-pr-2",
      created_at: "2026-12-20T09:35:00Z",
      updated_at: "2026-12-20T09:45:00Z",
    },
  ];

  const enriched = enrichPrEventsWithDevExSignals({
    prEvents,
    rawRuns,
    artifactRecords: [],
    repoKey: "acme/app",
    defaultBranch: "main",
    releaseWindowStartMs: Date.parse("2026-12-20T08:50:00Z"),
    observedAt: "2026-12-20T10:00:00Z",
  });

  assert.equal(enriched[0]?.mergeToReleaseMs, undefined);
  assert.equal(enriched[0]?.releasePending, undefined);
  assert.equal(enriched[1]?.mergeToReleaseMs, 45 * 60_000);
  assert.equal(enriched[2]?.mergeToReleaseMs, null);
  assert.equal(enriched[2]?.releasePending, true);

  const rollup = computeKpiRollup(enriched, { generatedAt: "2026-12-20T10:00:00Z" });
  assert.equal(rollup.devexLatency.mergeToReleaseMs.count, 1);
  assert.equal(rollup.devexLatency.mergeToReleaseMs.p50Ms, 45 * 60_000);
  assert.equal(rollup.devexLatency.pendingReleaseCount, 1);
});

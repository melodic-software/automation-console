import assert from "node:assert/strict";
import { test } from "node:test";

import { computeKpiRollup } from "../../shared/kpi-rollup.ts";
import { summarizeLifecycleStages } from "../dashboard/index.ts";
import { computeFleetStatus } from "../status/index.ts";
import { queryTraces } from "../trace/index.ts";
import { createGitHubEtagClient, createTelemetryCollector } from "./index.ts";
import { etagJsonResponse } from "./test-etag-response.ts";
import { buildTestZip } from "./test-zip.ts";

const SHA = "f".repeat(40);

const STAGE_WORKFLOW_RUNS = new Map([
  [
    "triage-work-item.yml",
    [
      {
        id: 5001,
        path: ".github/workflows/triage-work-item.yml",
        status: "completed",
        conclusion: "success",
        run_started_at: "2026-12-05T09:00:00Z",
        updated_at: "2026-12-05T09:00:25Z",
        display_title: "Triage #88",
      },
      {
        id: 5099,
        path: ".github/workflows/review-pull-request.yml",
        status: "completed",
        conclusion: "success",
        run_started_at: "2026-12-05T11:00:00Z",
        updated_at: "2026-12-05T11:01:00Z",
        pull_requests: [{ number: 12 }],
      },
    ],
  ],
  [
    "explore.yml",
    [
      {
        id: 5002,
        path: ".github/workflows/explore.yml",
        status: "completed",
        conclusion: "success",
        run_started_at: "2026-12-05T09:10:00Z",
        updated_at: "2026-12-05T09:11:00Z",
        display_title: "Discovery #88",
      },
    ],
  ],
]);

const BUSY_REPO_RUNS = [
  {
    id: 5099,
    path: ".github/workflows/review-pull-request.yml",
    status: "completed",
    conclusion: "success",
    run_started_at: "2026-12-05T11:00:00Z",
    updated_at: "2026-12-05T11:01:00Z",
    pull_requests: [{ number: 12 }],
  },
  {
    id: 5100,
    path: ".github/workflows/implement-work-item.yml",
    status: "completed",
    conclusion: "success",
    run_started_at: "2026-12-05T10:30:00Z",
    updated_at: "2026-12-05T10:32:00Z",
    pull_requests: [{ number: 12 }],
  },
  {
    id: 5101,
    path: ".github/workflows/unblock-pull-request.yml",
    status: "completed",
    conclusion: "success",
    run_started_at: "2026-12-05T11:05:00Z",
    updated_at: "2026-12-05T11:06:00Z",
    pull_requests: [{ number: 12 }],
  },
  {
    id: 5102,
    path: ".github/workflows/merge-pull-request.yml",
    status: "completed",
    conclusion: "success",
    run_started_at: "2026-12-05T11:10:00Z",
    updated_at: "2026-12-05T11:11:00Z",
    pull_requests: [{ number: 12 }],
  },
  {
    id: 5103,
    path: ".github/workflows/admit-work-items.yml",
    status: "completed",
    conclusion: "success",
    run_started_at: "2026-12-05T11:15:00Z",
    updated_at: "2026-12-05T11:16:00Z",
  },
];

function stageWorkflowResponse(target: string, file: string, init: RequestInit | undefined) {
  const runs = STAGE_WORKFLOW_RUNS.get(file);
  return runs === undefined || target.includes("/repos/acme/no-stage-wf/")
    ? new Response("Not Found", { status: 404 })
    : etagJsonResponse(init, `"${file}-v1"`, { workflow_runs: runs });
}

function trackConcurrency(delayMs: number) {
  let inFlight = 0;
  let max = 0;
  return {
    max: () => max,
    wait: async () => {
      inFlight += 1;
      max = Math.max(max, inFlight);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      inFlight -= 1;
    },
  };
}

test("createTelemetryCollector parallelizes repos and artifact downloads (cap 20 per repo) and covers dedicated intake/discovery runs with 404 resilience", async () => {
  const sampleZip = buildTestZip([
    {
      name: "telemetry.jsonl",
      content: '{"kind":"perf-check","durationMs":1200}\n',
    },
  ]);

  const repoReads = trackConcurrency(20);
  const zipReads = trackConcurrency(15);
  const downloadedArtifactIds: number[] = [];
  const workflowStageCalls: string[] = [];
  const warnings: { readonly repository: string; readonly message: string }[] = [];

  const manyArtifacts = Array.from({ length: 26 }, (_, idx) => ({
    id: 9000 + idx,
    name: `automation-telemetry-work-${idx}-1`,
    expired: false,
    workflow_run: { id: 8000 + idx },
  }));

  const client = createGitHubEtagClient({
    token: "ghs_parallel_stage_token",
    fetchImpl: async (url, init) => {
      const target = String(url);
      const isBusyRepo = target.includes("/repos/acme/busy/");

      if (target.includes("/actions/artifacts?")) {
        await repoReads.wait();
        return isBusyRepo
          ? etagJsonResponse(init, '"busy-arts"', { artifacts: manyArtifacts })
          : Response.json({ artifacts: [] });
      }

      const zipMatch = /\/actions\/artifacts\/(\d+)\/zip$/u.exec(target);
      if (zipMatch?.[1]) {
        downloadedArtifactIds.push(Number(zipMatch[1]));
        await zipReads.wait();
        return new Response(Buffer.from(sampleZip), { status: 200 });
      }

      const stageFile = /\/actions\/workflows\/([^/]+)\/runs\?/u.exec(target)?.[1];
      if (stageFile) {
        workflowStageCalls.push(target);
        return stageWorkflowResponse(target, stageFile, init);
      }

      if (target.includes("/actions/runs?per_page=100")) {
        return Response.json({ workflow_runs: isBusyRepo ? BUSY_REPO_RUNS : [] });
      }
      return Response.json([]);
    },
  });

  const busyConvention = {
    repository: "acme/busy",
    hasAutomationConfig: true,
    configValid: true,
    configError: null,
    enabledStages: ["intake", "discovery", "work", "code-review"],
    disabledStages: [],
    conwipEnabled: true,
    conwipLowWater: 2,
    conwipHighWater: 5,
    defaultAdapter: "claude",
    configuredReviewers: [],
    executionMode: "parallel",
  };

  const targets = [
    { owner: "acme", repo: "busy" },
    { owner: "acme", repo: "no-stage-wf" },
    { owner: "acme", repo: "quiet-1" },
    { owner: "acme", repo: "quiet-2" },
    { owner: "acme", repo: "quiet-3" },
    { owner: "acme", repo: "quiet-4" },
  ];

  const snapshots = [
    {
      owner: "acme",
      repo: "busy",
      observedAt: "2026-12-05T12:00:00Z",
      prs: [],
      convention: busyConvention,
    },
    {
      owner: "acme",
      repo: "no-stage-wf",
      observedAt: "2026-12-05T12:00:00Z",
      prs: [
        {
          number: 7,
          headSha: SHA,
          baseRef: "main",
          state: "OPEN" as const,
          isDraft: false,
          mergeable: "MERGEABLE" as const,
          reviewDecision: "APPROVED" as const,
          checks: [],
          unresolvedThreads: [],
          hadPreviousPassingCi: false,
          ownerGatePending: false,
        },
      ],
    },
  ];

  const collector = createTelemetryCollector({
    client,
    maxColdArtifactsPerRepo: 20,
    onWarning: (repository, message) => warnings.push({ repository, message }),
  });

  const events1 = await collector.collectCycle({
    targets,
    snapshots,
    observedAt: "2026-12-05T12:00:00Z",
  });

  assert.equal(warnings.length, 0, "404 on missing stage workflow must not warn");
  assert.ok(
    repoReads.max() > 1 && repoReads.max() <= 4,
    `expected per-repo telemetry concurrency in (1..4], got ${repoReads.max()}`,
  );
  assert.ok(
    zipReads.max() > 1 && zipReads.max() <= 4,
    `expected artifact ZIP concurrency in (1..4], got ${zipReads.max()}`,
  );
  assert.equal(
    downloadedArtifactIds.length,
    20,
    "cold-start artifact downloads must cap at newest 20 telemetry artifacts per repo",
  );
  assert.equal(downloadedArtifactIds[0], 9000);
  assert.equal(downloadedArtifactIds.includes(9020), false);

  const busyWorkflowRuns = events1.filter(
    (e) => e.kind === "workflow-run" && e.repository === "acme/busy",
  );
  assert.equal(
    busyWorkflowRuns.filter((e) => e.runId === 5099).length,
    1,
    "duplicate run.id across general and dedicated workflow endpoints must be deduped",
  );
  assert.equal(
    busyWorkflowRuns.filter((e) => e.stage === "intake").length,
    1,
    "dedicated triage-work-item.yml runs must populate intake stage",
  );
  assert.equal(
    busyWorkflowRuns.filter((e) => e.stage === "discovery").length,
    1,
    "dedicated explore.yml runs must populate discovery stage",
  );
  assert.ok(
    workflowStageCalls.some((u) =>
      u.includes("/repos/acme/busy/actions/workflows/triage-work-item.yml/runs?per_page=10"),
    ),
  );
  assert.ok(
    workflowStageCalls.some((u) =>
      u.includes("/repos/acme/busy/actions/workflows/explore.yml/runs?per_page=10"),
    ),
  );

  const traces = queryTraces(events1, { observedAt: "2026-12-05T12:00:00Z" });
  const status = computeFleetStatus(snapshots, {
    observedAt: "2026-12-05T12:00:00Z",
  });
  const rollup = computeKpiRollup(events1, {
    generatedAt: "2026-12-05T12:00:00Z",
  });
  const stages = summarizeLifecycleStages(traces, status, rollup, [busyConvention]);
  assert.equal(stages.length, 7);
  for (const stage of stages) {
    assert.ok(stage.spanCount >= 1, `expected populated span count for stage ${stage.id}`);
  }

  const hitsBeforeCycle2 = client.getBudgetState().notModifiedHits;
  await collector.collectCycle({
    targets,
    snapshots,
    observedAt: "2026-12-05T12:01:00Z",
  });
  assert.equal(
    downloadedArtifactIds.length,
    26,
    "cycle 2 downloads remaining 6 uncached artifacts since cached items do not consume cold cap",
  );
  await collector.collectCycle({
    targets,
    snapshots,
    observedAt: "2026-12-05T12:02:00Z",
  });
  assert.equal(
    downloadedArtifactIds.length,
    26,
    "cycle 3 must perform zero additional artifact ZIP downloads once all artifacts are cached",
  );
  assert.ok(
    client.getBudgetState().notModifiedHits >= hitsBeforeCycle2 + 3,
    "cycle 2+ must get ETag 304 hits on artifacts and dedicated intake/discovery endpoints",
  );
});

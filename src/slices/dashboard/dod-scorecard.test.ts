import assert from "node:assert/strict";
import { test } from "node:test";

import { analyzeBottlenecks } from "../bottlenecks/index.ts";
import { queryTraces } from "../trace/index.ts";
import { buildDashboardViewModel } from "./index.ts";

test("dashboard accuracy: 0ms spans do not collapse stage p90DurationMs, green PRs emit zero CI-hold bottlenecks, and mainRedDurationMs drives DoD MQ card", () => {
  const observedAt = "2026-12-06T12:00:00Z";
  const mixedTraces = queryTraces(
    [
      ...Array.from({ length: 10 }, (_, idx) => ({
        kind: "lane-outcome",
        traceId: String(idx + 1).padStart(32, "a"),
        spanId: String(idx + 1).padStart(16, "b"),
        lane: "pull-request-review",
        stage: "pr-pipeline",
        outcome: idx % 2 === 0 ? "skip" : "success",
        durationMs: 0,
        recordedAt: observedAt,
      })),
      {
        kind: "lane-outcome",
        traceId: "c".repeat(32),
        spanId: "d".repeat(16),
        lane: "pull-request-review",
        stage: "pr-pipeline",
        outcome: "success",
        durationMs: 45_000,
        recordedAt: observedAt,
      },
      {
        kind: "lane-outcome",
        traceId: "e".repeat(32),
        spanId: "f".repeat(16),
        lane: "work-admission",
        stage: "sweep",
        outcome: "skip",
        durationMs: 0,
        recordedAt: observedAt,
      },
    ],
    { observedAt },
  );

  const greenBottlenecks = analyzeBottlenecks({
    observedAt,
    events: [
      { kind: "pr-ci-hold", held: false, holdCount: 0, recheckCount: 0 },
      { kind: "pr-ci-hold", held: false, holdCount: 0, recheckCount: 0 },
      { kind: "merge-queue", evicted: false, residencyMs: 60_000 },
      { kind: "pr-merge", autonomous: true, reverted: false },
      { kind: "pr-merge", autonomous: false, reverted: false },
    ],
  });
  assert.equal(
    greenBottlenecks.bottlenecks.some((b) => b.id === "kpi-ci-hold-churn"),
    false,
  );

  const passZeroRedVm = buildDashboardViewModel(
    {
      bottlenecks: greenBottlenecks,
      traces: mixedTraces,
      mainRedDurationMs: 0,
    },
    { generatedAt: observedAt },
  );
  const prStage = passZeroRedVm.stages.find((s) => s.id === "pr-pipeline");
  const sweepStage = passZeroRedVm.stages.find((s) => s.id === "sweep");
  assert.equal(prStage?.p90DurationMs, 45_000);
  assert.equal(sweepStage?.p90DurationMs, null);

  const zeroRedCard = passZeroRedVm.dodScorecard.items.find(
    (item) => item.id === "merge-queue-health",
  );
  assert.equal(zeroRedCard?.status, "pass");

  const autoCard = passZeroRedVm.dodScorecard.items.find(
    (item) => item.id === "autonomous-merge-share",
  );
  assert.match(autoCard?.detail ?? "", /lane-eligible auto/u);
  assert.match(autoCard?.detail ?? "", /all-PR 50\.0%/u);

  const underThresholdVm = buildDashboardViewModel(
    {
      bottlenecks: greenBottlenecks,
      mainRedDurationMs: 600_000,
    },
    { generatedAt: observedAt },
  );
  assert.equal(
    underThresholdVm.dodScorecard.items.find((item) => item.id === "merge-queue-health")?.status,
    "pass",
  );

  const atThresholdVm = buildDashboardViewModel(
    {
      bottlenecks: greenBottlenecks,
      mainRedDurationMs: 900_000,
    },
    { generatedAt: observedAt },
  );
  assert.equal(
    atThresholdVm.dodScorecard.items.find((item) => item.id === "merge-queue-health")?.status,
    "fail",
  );

  const pendingVm = buildDashboardViewModel(
    {
      bottlenecks: greenBottlenecks,
      mainRedDurationMs: null,
    },
    { generatedAt: observedAt },
  );
  assert.equal(
    pendingVm.dodScorecard.items.find((item) => item.id === "merge-queue-health")?.status,
    "pending",
  );
});

test("DoD Autonomous Merge Share gates on lane-eligible PRs (>=98%) while reporting all-PR share in detail", () => {
  const observedAt = "2026-12-09T12:00:00Z";

  const mixedPassEvents = [
    ...Array.from({ length: 49 }, () => ({
      kind: "pr-merge",
      laneEligible: true,
      humanAuthored: false,
      autonomous: true,
      reverted: false,
    })),
    {
      kind: "pr-merge",
      laneEligible: true,
      humanAuthored: false,
      autonomous: false,
      manualIntervention: true,
      reverted: false,
    },
    ...Array.from({ length: 20 }, () => ({
      kind: "pr-merge",
      laneEligible: false,
      humanAuthored: true,
      autonomous: false,
      reverted: false,
    })),
  ];
  const passVm = buildDashboardViewModel(
    {
      bottlenecks: analyzeBottlenecks({ observedAt, events: mixedPassEvents }),
    },
    { generatedAt: observedAt },
  );
  const passCard = passVm.dodScorecard.items.find((item) => item.id === "autonomous-merge-share");
  assert.equal(passCard?.status, "pass");
  assert.equal(passCard?.currentValue, "98.0%");
  assert.match(passCard?.detail ?? "", /49\/50 lane-eligible auto \(1 manual\)/u);
  assert.match(passCard?.detail ?? "", /all-PR 70\.0% \(49\/70, 20 human-authored excluded\)/u);

  const failEvents = [
    ...Array.from({ length: 48 }, () => ({
      kind: "pr-merge",
      laneEligible: true,
      humanAuthored: false,
      autonomous: true,
      reverted: false,
    })),
    ...Array.from({ length: 2 }, () => ({
      kind: "pr-merge",
      laneEligible: true,
      humanAuthored: false,
      autonomous: false,
      manualIntervention: true,
      reverted: false,
    })),
  ];
  const failVm = buildDashboardViewModel(
    {
      bottlenecks: analyzeBottlenecks({ observedAt, events: failEvents }),
    },
    { generatedAt: observedAt },
  );
  const failCard = failVm.dodScorecard.items.find((item) => item.id === "autonomous-merge-share");
  assert.equal(failCard?.status, "fail");
  assert.equal(failCard?.currentValue, "96.0%");
  assert.match(failCard?.detail ?? "", /48\/50 lane-eligible auto \(2 manual\)/u);

  const humanOnlyVm = buildDashboardViewModel(
    {
      bottlenecks: analyzeBottlenecks({
        observedAt,
        events: [
          {
            kind: "pr-merge",
            laneEligible: false,
            humanAuthored: true,
            autonomous: false,
          },
          {
            kind: "pr-merge",
            laneEligible: false,
            humanAuthored: true,
            autonomous: false,
          },
        ],
      }),
    },
    { generatedAt: observedAt },
  );
  const humanOnlyCard = humanOnlyVm.dodScorecard.items.find(
    (item) => item.id === "autonomous-merge-share",
  );
  assert.equal(humanOnlyCard?.status, "pending");
  assert.equal(humanOnlyCard?.currentValue, "Pending (0 lane-eligible)");
  assert.match(humanOnlyCard?.detail ?? "", /all-PR 0\.0% \(0\/2, 2 human-authored excluded\)/u);
});

test("dashboard repository scoping attributes canonical lifecycle spans by explicit repository", async () => {
  const { computeFleetStatus } = await import("../status/index.ts");
  const { attributedRepository, repositorySpans } = await import("./evidence.ts");
  const { renderMonitor } = await import("./index.ts");
  const observedAt = "2026-12-16T02:05:00Z";
  const traceReport = queryTraces(
    [
      {
        schemaVersion: 1,
        eventId: "lc-repo-attr-1",
        eventType: "stage.completed",
        timestamp: "2026-12-16T02:00:00Z",
        repository: "acme/app",
        stage: "work",
        status: "completed",
        traceparent: "00-9bf92f3577b34da6a3ce929d0e0e4736-30f067aa012902b7-01",
        runRef: { id: "run-lc-repo-1", runner: "github-actions", attempt: 1 },
        changeRef: { kind: "pull-request", id: "42" },
        dispatchMetadata: {
          capability: "work-implementation",
          outcome: "success",
        },
      },
    ],
    { observedAt },
  );

  const vm = buildDashboardViewModel(
    {
      traces: traceReport,
      status: computeFleetStatus(
        [
          {
            owner: "acme",
            repo: "app",
            observedAt,
            prs: [],
            openReadyIssues: 0,
            activeWipSlots: 0,
            maxConcurrent: 4,
          },
        ],
        { observedAt },
      ),
    },
    { generatedAt: observedAt },
  );

  const trace = vm.snapshot.traces.traces[0];
  const span = trace?.spans[0];
  assert.ok(trace && span);
  assert.equal(attributedRepository(vm, trace, span), "acme/app");
  assert.equal(repositorySpans(vm, "acme/app").length, 1);
  const html = renderMonitor(vm, new URLSearchParams({ view: "traces", repo: "acme/app" }));
  assert.match(html, /lane-outcome\.work-implementation/u);
  assert.match(html, /1 spans explicitly name this repository/u);
});

test("DoD scorecard handles clean 0-PR pr-ci-reliability, per-repo stalled ready issues, and incomplete main-red", async () => {
  const { computeFleetStatus } = await import("../status/index.ts");
  const observedAt = "2026-12-16T06:00:00Z";
  const prSpanTrace = queryTraces(
    [
      {
        kind: "lane-outcome",
        traceId: "a".repeat(32),
        spanId: "b".repeat(16),
        lane: "pull-request-review",
        stage: "pr-pipeline",
        outcome: "success",
        durationMs: 12_000,
        recordedAt: observedAt,
      },
    ],
    { observedAt },
  );

  const zeroPrCleanVm = buildDashboardViewModel(
    {
      status: computeFleetStatus(
        [
          {
            owner: "acme",
            repo: "clean",
            observedAt,
            prs: [],
            openReadyIssues: 0,
            activeWipSlots: 0,
          },
        ],
        { observedAt },
      ),
      traces: prSpanTrace,
      bottlenecks: analyzeBottlenecks({ observedAt, events: [] }),
    },
    { generatedAt: observedAt },
  );
  assert.equal(
    zeroPrCleanVm.dodScorecard.items.find((i) => i.id === "pr-ci-reliability")?.status,
    "pass",
  );

  const stalledOneRepoVm = buildDashboardViewModel(
    {
      status: computeFleetStatus(
        [
          {
            owner: "acme",
            repo: "stalled",
            observedAt,
            prs: [],
            openReadyIssues: 2,
            activeWipSlots: 0,
          },
          {
            owner: "acme",
            repo: "busy",
            observedAt,
            openReadyIssues: 0,
            activeWipSlots: 1,
            prs: [
              {
                number: 1,
                headSha: "a".repeat(40),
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
          },
        ],
        { observedAt },
      ),
      bottlenecks: analyzeBottlenecks({ observedAt, events: [] }),
    },
    { generatedAt: observedAt },
  );
  const burndown = stalledOneRepoVm.dodScorecard.items.find((i) => i.id === "issue-burndown");
  assert.equal(burndown?.status, "fail");
  assert.match(burndown?.detail ?? "", /stalled: acme\/stalled/u);

  const incompleteRedVm = buildDashboardViewModel(
    {
      bottlenecks: analyzeBottlenecks({
        observedAt,
        events: [{ kind: "merge-queue", evicted: false, residencyMs: 10_000 }],
        mainRedDurationMs: null,
        mainRedIncompleteRepos: ["acme/truncated"],
        mainRedByRepo: [
          {
            repository: "acme/red",
            durationMs: 1_200_000,
            intervals: [{ startAt: observedAt, endAt: observedAt, durationMs: 1_200_000 }],
          },
        ],
      }),
      mainRedDurationMs: null,
      mainRedByRepo: [
        {
          repository: "acme/red",
          durationMs: 1_200_000,
          intervals: [{ startAt: observedAt, endAt: observedAt, durationMs: 1_200_000 }],
        },
      ],
    },
    { generatedAt: observedAt },
  );
  const mqCard = incompleteRedVm.dodScorecard.items.find((i) => i.id === "merge-queue-health");
  assert.equal(mqCard?.status, "fail");
  assert.match(mqCard?.detail ?? "", /acme\/truncated/u);
});

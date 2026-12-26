import assert from "node:assert/strict";
import { test } from "node:test";

import { analyzeBottlenecks } from "./index.ts";
import { MAX_PERF_BUDGET_OFFENDERS } from "./perf-offenders.ts";

test("MAX_PERF_BUDGET_OFFENDERS is 100 with per-repo top-10 retention", () => {
  assert.equal(MAX_PERF_BUDGET_OFFENDERS, 100);

  const events = [
    ...Array.from({ length: 105 }, (_, i) => ({
      kind: "perf-check",
      repository: "acme/repo-a",
      runId: 10_000 + i,
      jobId: 20_000 + i,
      jobName: `job-a-${i}`,
      durationMs: 600_000 + i * 1_000,
      recordKind: "job",
    })),
    ...Array.from({ length: 12 }, (_, i) => ({
      kind: "perf-check",
      repository: "acme/repo-b",
      runId: 30_000 + i,
      jobId: 40_000 + i,
      jobName: `job-b-${i}`,
      durationMs: 310_000 + i * 1_000,
      recordKind: "job",
    })),
  ];
  const report = analyzeBottlenecks({ events, observedAt: "2026-12-20T04:00:00Z" });
  const finding = report.bottlenecks.find((b) => b.id === "kpi-perf-budget");
  assert.ok(finding?.topOffenders);
  assert.equal(finding.topOffenders.length, 100);
  const repoBOffenders = finding.topOffenders.filter((o) => o.repository === "acme/repo-b");
  assert.equal(repoBOffenders.length, 10, "expected per-repo top-10 guaranteed for acme/repo-b");
});

test("extractPerfBudgetOffenders guarantees fair round-robin representation across >10 repositories", () => {
  const events: Record<string, unknown>[] = [];
  for (let repoIdx = 1; repoIdx <= 15; repoIdx += 1) {
    for (let j = 1; j <= 12; j += 1) {
      events.push({
        kind: "perf-check",
        repository: `acme/repo-${String(repoIdx).padStart(2, "0")}`,
        runId: repoIdx * 1000 + j,
        jobId: repoIdx * 1000 + j,
        jobName: `job-${j}`,
        durationMs: (20 - repoIdx) * 60_000 + j * 1_000,
        recordKind: "job",
      });
    }
  }
  const report = analyzeBottlenecks({ events, observedAt: "2026-12-20T05:00:00Z" });
  const finding = report.bottlenecks.find((b) => b.id === "kpi-perf-budget");
  assert.ok(finding?.topOffenders);
  assert.equal(finding.topOffenders.length, 100);

  const countsByRepo = new Map<string, number>();
  for (const offender of finding.topOffenders) {
    countsByRepo.set(offender.repository, (countsByRepo.get(offender.repository) ?? 0) + 1);
  }
  assert.equal(countsByRepo.size, 15, "all 15 repos must be represented in the 100-entry cap");
  for (const count of countsByRepo.values()) {
    assert.ok(count >= 6 && count <= 7, `expected balanced round-robin count (6..7), saw ${count}`);
  }
});

test("perfBudget scores deterministic check jobs only, excluding AI agent lanes", () => {
  const events = [
    {
      kind: "perf-check",
      repository: "acme/repo",
      runId: 8001,
      workflow: "pr-require-checks",
      jobName: "unit-tests",
      durationMs: 120_000,
    },
    {
      kind: "lane-outcome",
      repository: "acme/repo",
      runId: 8002,
      lane: "code-review",
      stage: "agent-leg",
      outcome: "success",
      durationMs: 900_000,
    },
    {
      kind: "workflow-run",
      repository: "acme/repo",
      runId: 8003,
      lane: "work-implementation",
      stage: "work",
      outcome: "success",
      durationMs: 1_200_000,
    },
  ];
  const report = analyzeBottlenecks({ events, observedAt: "2026-12-20T02:00:00Z" });
  assert.equal(report.kpiRollup.perfBudget.checksCount, 1);
  assert.equal(report.kpiRollup.perfBudget.budgetBreaches, 0);
});

test("run links for events without a url use the configured GitHub web address", () => {
  const events = [
    { kind: "perf-check", repository: "acme/app", runId: 11, jobName: "build", durationMs: 9e5 },
    { kind: "lane-outcome", repository: "acme/app", runId: "12", failureClass: "max-turns" },
    {
      kind: "workflow-run",
      repository: "acme/app",
      runId: 13,
      runnerLabels: ["ubuntu-latest"],
      durationMs: 6e5,
    },
    {
      kind: "workflow-run",
      repository: "acme/app",
      runId: 14,
      conclusion: "cancelled",
      durationMs: 6e5,
    },
  ];
  const findingIds = [
    "kpi-perf-budget",
    "kpi-max-turns",
    "kpi-runner-x64-candidates",
    "kpi-cancelled-run-waste",
  ];
  const offenderUrls = (webBaseUrl?: string) => {
    const report = analyzeBottlenecks({
      events,
      observedAt: "2026-12-20T05:00:00Z",
      ...(webBaseUrl === undefined ? {} : { webBaseUrl }),
    });
    return findingIds.map(
      (id) => report.bottlenecks.find((b) => b.id === id)?.topOffenders?.[0]?.url,
    );
  };

  const runUrlsOn = (host: string) =>
    [11, 12, 13, 14].map((id) => `https://${host}/acme/app/actions/runs/${id}`);
  assert.deepEqual(offenderUrls("https://ghe.example.com"), runUrlsOn("ghe.example.com"));
  assert.deepEqual(offenderUrls(), runUrlsOn("github.com"));
});

test("run-checks checks + checks-repo-code spans collapse to 1 perf-budget sample and 1 offender", () => {
  const report = analyzeBottlenecks({
    observedAt: "2026-12-26T20:00:00Z",
    events: [
      {
        kind: "lane-outcome",
        repository: "acme/api",
        runId: 9901,
        runAttempt: 1,
        lane: "run-checks",
        stage: "checks",
        spanId: "1111000000000001",
        outcome: "success",
        durationMs: 838_000,
      },
      {
        kind: "lane-outcome",
        repository: "acme/api",
        runId: 9901,
        runAttempt: 1,
        lane: "run-checks",
        stage: "checks-repo-code",
        spanId: "1111000000000002",
        outcome: "success",
        durationMs: 838_000,
      },
    ],
  });

  assert.equal(report.kpiRollup.perfBudget.checksCount, 1);
  assert.equal(report.kpiRollup.perfBudget.budgetBreaches, 1);
  const finding = report.bottlenecks.find((b) => b.id === "kpi-perf-budget");
  assert.equal(finding?.topOffenders?.length, 1);
  assert.equal(finding?.topOffenders?.[0]?.durationMs, 838_000);
  assert.equal(finding?.topOffenders?.[0]?.url, "https://github.com/acme/api/actions/runs/9901");
});

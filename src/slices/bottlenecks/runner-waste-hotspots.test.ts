import assert from "node:assert/strict";
import { test } from "node:test";

import { analyzeBottlenecks } from "./index.ts";

test("analyzeBottlenecks flags x64-on-slim/ARM runner candidates and skips jobs already on slim, arm, or self-hosted", () => {
  const report = analyzeBottlenecks({
    observedAt: "2026-12-23T12:00:00Z",
    events: [
      {
        kind: "perf-check",
        repository: "acme/api",
        runId: 101,
        jobId: 1,
        jobName: "lint-and-typecheck",
        runnerLabels: ["ubuntu-latest"],
        durationMs: 180_000,
        recordedAt: "2026-12-23T11:00:00Z",
      },
      {
        kind: "perf-check",
        repository: "acme/api",
        runId: 102,
        jobId: 2,
        jobName: "unit-test-suite",
        runnerLabels: ["ubuntu-24.04"],
        durationMs: 600_000,
        recordedAt: "2026-12-23T11:10:00Z",
      },
      {
        kind: "perf-check",
        repository: "acme/api",
        runId: 103,
        jobId: 3,
        jobName: "already-slim-lint",
        runnerLabels: ["ubuntu-slim"],
        durationMs: 240_000,
        recordedAt: "2026-12-23T11:15:00Z",
      },
      {
        kind: "perf-check",
        repository: "acme/api",
        runId: 104,
        jobId: 4,
        jobName: "already-arm-build",
        runnerLabels: ["ubuntu-24.04-arm"],
        durationMs: 420_000,
        recordedAt: "2026-12-23T11:20:00Z",
      },
    ],
  });

  const finding = report.bottlenecks.find((b) => b.id === "kpi-runner-x64-candidates");
  assert.ok(finding, "expected kpi-runner-x64-candidates finding");
  assert.equal(finding.category, "runner-waste");
  assert.equal(finding.severity, "medium");
  assert.equal(finding.metricValue, 780_000);
  assert.match(finding.summary, /2 x64 runner job\/run candidate\(s\)/u);
  assert.match(finding.summary, /1 slim, 1 ARM/u);
  assert.equal(finding.topOffenders?.length, 2);
});

test("analyzeBottlenecks flags cancelled-run minute waste and deduplicates repeated events for the same run attempt", () => {
  const report = analyzeBottlenecks({
    observedAt: "2026-12-23T12:00:00Z",
    events: [
      {
        kind: "workflow-run",
        repository: "acme/web",
        runId: 501,
        runAttempt: 1,
        lane: "checks",
        outcome: "cancellation",
        durationMs: 210_000,
        recordedAt: "2026-12-23T10:00:00Z",
      },
      {
        kind: "lane-outcome",
        repository: "acme/web",
        runId: 501,
        runAttempt: 1,
        lane: "checks",
        outcome: "cancellation",
        durationMs: 180_000,
        recordedAt: "2026-12-23T10:00:00Z",
      },
      {
        kind: "workflow-run",
        repository: "acme/api",
        runId: 502,
        runAttempt: 1,
        lane: "review",
        conclusion: "cancelled",
        durationMs: 150_000,
        recordedAt: "2026-12-23T10:30:00Z",
      },
    ],
  });

  const finding = report.bottlenecks.find((b) => b.id === "kpi-cancelled-run-waste");
  assert.ok(finding, "expected kpi-cancelled-run-waste finding");
  assert.equal(finding.category, "runner-waste");
  assert.equal(finding.severity, "medium");
  assert.equal(finding.metricValue, 360_000);
  assert.match(finding.summary, /2 cancelled run\(s\) wasted 6\.0m \(7 billed min/u);
  assert.equal(finding.topOffenders?.length, 2);
});

test("x64 candidates prefer job records over run totals and skip cancelled runs", () => {
  const base = { repository: "acme/api", runAttempt: 1, recordedAt: "2026-12-23T11:00:00Z" };
  const billing = { ...base, kind: "runner-billing", byOs: { UBUNTU: 180_000 } };
  const job = {
    ...base,
    kind: "perf-check",
    recordKind: "job",
    runnerLabels: ["ubuntu-latest"],
    durationMs: 180_000,
  };
  const report = analyzeBottlenecks({
    observedAt: "2026-12-23T12:00:00Z",
    events: [
      { ...billing, runId: 1 },
      { ...job, runId: 1, jobId: 11, jobName: "lint" },
      { ...job, runId: 2, jobId: 21, jobName: "test" },
      { ...billing, runId: 2 },
      { ...base, kind: "workflow-run", runId: 2, outcome: "cancellation", durationMs: 180_000 },
      { ...billing, runId: 3 },
    ],
  });
  const finding = report.bottlenecks.find((b) => b.id === "kpi-runner-x64-candidates");
  assert.equal(finding?.metricValue, 360_000);
  assert.match(finding?.summary ?? "", /^2 x64 /u);
});

test("cancelled-run waste reads repo when repository is unknown and counts both copies as one run", () => {
  const run = { kind: "workflow-run", runId: 7, outcome: "cancellation", durationMs: 120_000 };
  const report = analyzeBottlenecks({
    observedAt: "2026-12-23T12:00:00Z",
    events: [
      { ...run, repository: "unknown", repo: "acme/api" },
      { ...run, repository: "acme/api" },
    ],
  });
  const finding = report.bottlenecks.find((b) => b.id === "kpi-cancelled-run-waste");
  assert.equal(finding?.repository, "acme/api");
  assert.equal(finding?.metricValue, 120_000);
  assert.equal(finding?.topOffenders?.[0]?.url, "https://github.com/acme/api/actions/runs/7");
});

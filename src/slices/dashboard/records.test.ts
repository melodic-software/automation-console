import assert from "node:assert/strict";
import { test } from "node:test";

import { classifyWorkflowStem } from "../daemon/index.ts";
import { buildDashboardViewModel, renderAutomationDashboardHtml, renderMonitor } from "./index.ts";
import { filterRows } from "./records.ts";

function makeBaseQuery(q: string) {
  return {
    hub: "pulls" as const,
    tab: "slow",
    view: "slow",
    repo: "",
    q,
    filter: "",
    group: "",
    open: "",
    page: "1",
    size: "24",
    theme: "auto" as const,
    accent: "emerald" as const,
    signals: "semantic" as const,
    density: "comfortable" as const,
    flash: "",
  };
}

test("records.filterRows searches row.links href targets", () => {
  const matched = filterRows(
    [
      {
        id: "acme/repo:check:1",
        cells: ["PR Require Checks", "6.0m", "repo", "1.0m"],
        fields: { Run: "PR Require Checks" },
        links: '<a href="https://github.com/acme/repo/actions/runs/50570376267">View run</a>',
      },
    ],
    {
      hub: "pulls",
      tab: "slow",
      view: "slow",
      repo: "",
      q: "50570376267",
      filter: "",
      group: "",
      open: "",
      page: "1",
      size: "24",
      theme: "auto",
      accent: "emerald",
      density: "comfortable",
      signals: "semantic",
      flash: "",
    },
  );
  assert.equal(matched.length, 1);
});

test("overview shows all 7 active repos (no slice(0,5)), taxonomy maps live workflows, Claimed/available & maxConcurrent are real, Inspect collection shows History", () => {
  assert.equal(classifyWorkflowStem("on-work-implement")?.lifecycleStage, "work");
  assert.equal(classifyWorkflowStem("on-pull-request-review")?.lifecycleStage, "pr-pipeline");
  assert.equal(classifyWorkflowStem("pr-require-checks")?.lifecycleStage, "pr-pipeline");

  const observedAt = "2026-12-20T04:00:00Z";
  const repos = Array.from({ length: 7 }, (_, idx) => ({
    repository: `acme/repo-${idx + 1}`,
    observedAt,
    prCount: 1,
    readyCount: 1,
    waitingCount: 0,
    blockedCount: 0,
    frontierPr: idx + 1,
    ciRegressions: [],
    ownerGatePendingPrs: [],
    openReadyIssues: 1,
    activeWipSlots: 2,
    maxConcurrent: 8,
    verdicts: [],
    ...(idx === 0 ? { gaps: [{ source: "Pull requests", reason: "Partial" }] } : {}),
  }));
  const vm = buildDashboardViewModel(
    {
      status: {
        schemaVersion: 1,
        observedAt,
        summary: {
          repoCount: 7,
          totalPrs: 7,
          readyPrs: 7,
          waitingPrs: 0,
          blockedPrs: 0,
          ciRegressions: 0,
          ownerGatePendingPrs: 0,
        },
        repositories: repos,
      },
      collector: {
        discoveryMode: "org",
        completedAt: observedAt,
        errors: [],
        historyLimits: [{ repository: "acme/repo-1", message: "Closed PRs · 30 latest updates" }],
      },
    },
    { generatedAt: observedAt },
  );

  const overviewHtml = renderMonitor(vm, new URLSearchParams("view=overview"));
  for (let i = 1; i <= 7; i += 1) {
    assert.match(overviewHtml, new RegExp(`repo-${i}`, "u"), `expected repo-${i} in overview`);
  }
  assert.doesNotMatch(
    overviewHtml,
    /filter=Incomplete/u,
    "Inspect collection must not hide History rows",
  );

  const repoDetailHtml = renderMonitor(
    vm,
    new URLSearchParams("view=repositories&open=acme/repo-1"),
  );
  assert.doesNotMatch(repoDetailHtml, /Unknown · open PRs include drafts/u);
  assert.match(repoDetailHtml, /2 active \/ 6 available/u);

  const metricsHtml = renderMonitor(
    vm,
    new URLSearchParams("view=metrics&repo=acme/repo-1&size=24"),
  );
  assert.match(metricsHtml, /2 active \/ 6 available/u);
});

test("filterRows strips HTML tags and attributes from row.links while preserving href target search", () => {
  const rows = [
    {
      id: "org/b:check:1",
      cells: ["unit-tests", "6.0m", "org/b", "1.0m"],
      fields: { Job: "unit-tests" },
      links: '<a href="https://example.org/items/50570376267" rel="noreferrer">View run</a>',
    },
  ];
  assert.equal(filterRows(rows, makeBaseQuery("50570376267")).length, 1);
  for (const noise of ["href", "rel", "noreferrer", "<a", "run"]) {
    assert.equal(
      filterRows(rows, makeBaseQuery(noise)).length,
      0,
      `searching "${noise}" must not match HTML markup or boilerplate link text`,
    );
  }
});

test("collection view summarizes repeated coverage gaps in table cells while keeping full details in the drawer", () => {
  const observedAt = "2026-12-20T11:14:04Z";
  const gaps = Array.from({ length: 51 }, (_, index) => ({
    source: "Threads",
    pr: 22600 + index,
    reason: "Review threads unavailable (REST fallback)",
  }));
  const vm = buildDashboardViewModel(
    {
      status: {
        schemaVersion: 1,
        observedAt,
        summary: {
          repoCount: 1,
          totalPrs: 51,
          readyPrs: 0,
          waitingPrs: 30,
          blockedPrs: 21,
          ciRegressions: 0,
          ownerGatePendingPrs: 0,
        },
        repositories: [
          {
            repository: "melodic-software/claude-code-plugins",
            observedAt,
            prCount: 51,
            readyCount: 0,
            waitingCount: 30,
            blockedCount: 21,
            frontierPr: null,
            ciRegressions: [],
            ownerGatePendingPrs: [],
            openReadyIssues: 12,
            activeWipSlots: 0,
            maxConcurrent: 25,
            verdicts: [],
            gaps,
          },
        ],
      },
    },
    { generatedAt: observedAt },
  );
  const html = renderMonitor(vm, new URLSearchParams("view=collection"));
  assert.match(html, /Threads \(51 PRs\) · Review threads unavailable \(REST fallback\)/u);
  assert.ok(
    !html.includes(
      "Threads #22600 · Review threads unavailable (REST fallback) · Threads #22601 · Review threads unavailable (REST fallback) · Threads #22602",
    ),
  );
});

test("diagnostics styles pass/fail/error/timeout badges properly and html-renderer avoids '2 spans (No spans yet)'", () => {
  const traces = {
    schemaVersion: 1 as const,
    observedAt: "2026-12-20T03:05:00Z",
    traces: [
      {
        traceId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        entityKind: "pr",
        entityId: "22639",
        spanCount: 2,
        spans: [
          {
            spanId: "1111111111111111",
            parentSpanId: null,
            name: "automation.checks.run-checks",
            stage: "pr-pipeline",
            lane: "checks",
            status: "pass",
            durationMs: 0,
            recordedAt: "2026-12-20T03:01:00Z",
            repository: "acme/repo",
          },
          {
            spanId: "2222222222222222",
            parentSpanId: null,
            name: "automation.checks.ci-status",
            stage: "pr-pipeline",
            lane: "checks",
            status: "fail",
            durationMs: 0,
            recordedAt: "2026-12-20T03:02:00Z",
            repository: "acme/repo",
          },
        ],
      },
    ],
  };

  const vm = buildDashboardViewModel({ traces }, { generatedAt: "2026-12-20T03:05:00Z" });
  const traceHtml = renderMonitor(vm, new URLSearchParams("view=traces"));
  assert.match(traceHtml, /class="badge badge-ok">Pass</u);
  assert.match(traceHtml, /class="badge badge-danger">Fail</u);
  assert.match(traceHtml, /<option value="Success">/u);
  assert.match(traceHtml, /<option value="Failed">/u);
  assert.doesNotMatch(traceHtml, /<option value="Pass">/u);

  const reportHtml = renderAutomationDashboardHtml(
    { traces },
    { generatedAt: "2026-12-20T03:05:00Z" },
  );
  assert.doesNotMatch(reportHtml, /2 spans \(No spans yet\)/u);
  assert.match(reportHtml, /2 spans \(Unmeasured\)/u);
});

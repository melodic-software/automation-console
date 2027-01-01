import assert from "node:assert/strict";
import { test } from "node:test";

import { analyzeBottlenecks } from "../bottlenecks/index.ts";
import { computeFleetStatus } from "../status/index.ts";
import { queryTraces } from "../trace/index.ts";
import {
  buildDashboardViewModel,
  buildMonitorStylesheet,
  HUB_REGISTRY,
  renderAutomationDashboardHtml,
  renderMonitor,
  renderMonitorFragment,
  resolveHubRoute,
} from "./index.ts";

const SHA = "abcdef0123456789abcdef0123456789abcdef01";

function buildHealthyViewModel() {
  const observedAt = "2026-12-20T12:00:00Z";
  const status = computeFleetStatus(
    [
      {
        owner: "acme",
        repo: "alpha",
        observedAt,
        openReadyIssues: 0,
        activeWipSlots: 1,
        maxConcurrent: 4,
        prs: [
          {
            number: 42,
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
      },
    ],
    { observedAt },
  );
  const bottlenecks = analyzeBottlenecks({
    observedAt,
    events: [
      { kind: "e2e-lead-time", leadTimeMs: 1_200_000 },
      { kind: "pr-ci-hold", held: false, holdCount: 0, recheckCount: 0 },
      { kind: "merge-queue", evicted: false, residencyMs: 60_000 },
      { kind: "pr-merge", autonomous: true, reverted: false },
    ],
  });
  const traces = queryTraces(
    [
      {
        kind: "lane-outcome",
        traceId: "1".repeat(32),
        spanId: "2".repeat(16),
        repository: "acme/alpha",
        lane: "pull-request-review",
        stage: "pr-pipeline",
        outcome: "success",
        durationMs: 30_000,
        recordedAt: observedAt,
      },
    ],
    { observedAt },
  );
  return buildDashboardViewModel(
    {
      status,
      bottlenecks,
      traces,
      mainRedDurationMs: 0,
      budget: {
        requestsSent: 20,
        notModifiedHits: 15,
        remaining: 4500,
        limit: 5000,
        resetAtIso: "2026-12-20T13:00:00Z",
        peakUtilizationRatio: 0.1,
      },
    },
    { generatedAt: observedAt },
  );
}

function renderReport(
  vm: ReturnType<typeof buildHealthyViewModel>,
  options: Parameters<typeof renderAutomationDashboardHtml>[1] = {},
): string {
  return renderAutomationDashboardHtml(vm.snapshot, {
    generatedAt: vm.observedAt,
    apiStateUrl: "/api/state",
    ...options,
  });
}

function outcomeStrip(html: string): string {
  const strip = /id="live-outcome-strip"[\s\S]*?<\/div>\s*<div class="live-grid">/u.exec(html)?.[0];
  assert.ok(strip, "live-outcome-strip must render");
  return strip;
}

test("HUB_REGISTRY exposes all 4 operator views and resolveHubRoute maps all legacy ?view= aliases cleanly", () => {
  assert.deepEqual(
    HUB_REGISTRY.map((h) => h.id),
    ["needs-you", "sessions", "runs", "system"],
  );

  const legacyCases: readonly [string, string, string][] = [
    ["overview", "needs-you", ""],
    ["needs-you", "needs-you", ""],
    ["inbox", "needs-you", ""],
    ["incidents", "system", "incidents"],
    ["bottlenecks", "system", "incidents"],
    ["pulls", "system", "pulls"],
    ["alerts", "system", "alerts"],
    ["slow", "system", "slow"],
    ["main", "system", "main"],
    ["repositories", "system", "matrix"],
    ["configuration", "system", "configuration"],
    ["delivery", "system", "targets"],
    ["targets", "system", "targets"],
    ["activity", "system", "activity"],
    ["metrics", "system", "metrics"],
    ["devex", "system", "devex"],
    ["spend", "system", "workflows"],
    ["workflows", "system", "workflows"],
    ["limits", "system", "limits"],
    ["models", "system", "models"],
    ["credentials", "system", "credentials"],
    ["diagnostics", "system", "collection"],
    ["collection", "system", "collection"],
    ["trace", "system", "traces"],
    ["traces", "system", "traces"],
    ["worktrees", "system", "worktrees"],
    ["sources", "system", "sources"],
    ["sessions", "sessions", "workspace"],
    ["runs", "runs", "live"],
    ["live", "runs", "live"],
  ];

  for (const [legacy, expectedHub, expectedTab] of legacyCases) {
    const resolved = resolveHubRoute(legacy);
    assert.equal(resolved.hub, expectedHub, `legacy view ${legacy} hub mismatch`);
    assert.equal(resolved.tab, expectedTab, `legacy view ${legacy} tab mismatch`);
  }
});

test("renderMonitor renders all 4 hubs with proper landmarks, client hooks, pure operator copy, and verify-live contracts", () => {
  const vm = buildHealthyViewModel();

  for (const hub of HUB_REGISTRY) {
    const html = renderMonitor(vm, new URLSearchParams(`view=${hub.id}`), {
      liveConsole: true,
      hilEnabled: true,
    });
    assert.match(html, /^<!doctype html>/u, hub.id);
    assert.match(html, /data-signals="semantic"/u, hub.id);
    assert.match(html, /<a class="skip" href="#main">/u, hub.id);
    assert.match(html, /<main id="main" tabindex="-1">/u, hub.id);
    assert.match(
      html,
      /<\/main>\s*<aside id="item-inspector-sheet"[\s\S]*?<\/aside>\s*<\/div>\s*<footer class="shell-footer">/u,
      `${hub.id} footer outside main`,
    );
    assert.match(html, /Local console \(actions enabled\)/u, hub.id);
    assert.match(html, /data-hil-enabled="true"/u, hub.id);
    assert.match(html, /id="system-status-trigger"/u, hub.id);
    assert.match(html, /id="rail-theme-toggle"/u, hub.id);
    assert.match(html, /id="run-inspector-drawer"/u, hub.id);
    assert.match(html, /id="cmdk-dialog"/u, hub.id);
    assert.match(html, /id="hil-confirm-dialog"/u, hub.id);
    assert.match(html, /<link rel="stylesheet" href="\/styles\.css">/u, hub.id);
    assert.match(html, /<script type="module" src="\/app\.js"><\/script>/u, hub.id);
    assert.doesNotMatch(html, /\bNaN\b/u, hub.id);
    assert.doesNotMatch(html, /\bundefined\b/u, hub.id);
    assert.doesNotMatch(html, /\u2014/u, hub.id);
    assert.doesNotMatch(html, /\bstyle=/iu, `${hub.id} must have zero inline style attributes`);
    assert.doesNotMatch(html, /Open in Browser Session/iu, `${hub.id} banned phrase`);
    assert.doesNotMatch(
      html,
      /\b(?:5-Pillar|Event Bus|L[0-3]|Tier [1-3]|HIL enabled)\b/u,
      `${hub.id} banned jargon`,
    );
    const firstH1 = html.indexOf("<h1");
    assert.ok(firstH1 > 0, `${hub.id} missing h1`);
    assert.doesNotMatch(
      html.slice(0, firstH1),
      /<h[2-6]\b/u,
      `${hub.id} must not render headings before h1`,
    );
    const navMatch = /<nav id="topics"[\s\S]*?<\/nav>/u.exec(html);
    assert.ok(navMatch, `${hub.id} missing nav`);
    assert.doesNotMatch(navMatch[0], /<h2\b/u, `${hub.id} nav must not contain h2 before h1`);
  }

  for (const view of ["needs-you", "overview", "delivery"] as const) {
    const html = renderMonitor(vm, new URLSearchParams(`view=${view}`));
    assert.match(html, /data-section="dod-scorecard"/u, view);
    assert.match(html, /Pending: 0/u, view);
    assert.match(html, /data-section="spend-waste"/u, view);
  }

  const roPulls = renderMonitor(vm, new URLSearchParams("view=pulls"), {
    liveConsole: true,
    hilEnabled: false,
  });
  assert.match(roPulls, /Local console \(read-only\)/u);
  assert.match(roPulls, /data-hil-enabled="false"/u);
  assert.doesNotMatch(roPulls, /data-hil-prefill/u);

  const roLive = renderMonitor(vm, new URLSearchParams("view=live"), {
    liveConsole: true,
    hilEnabled: false,
  });
  assert.match(roLive, /data-hil-readonly="true"/u);
  assert.doesNotMatch(roLive, /id="hil-dispatch-form"/u);
});

test("renderMonitorFragment and standalone /report expose accessible landmarks and valid fragment shells", () => {
  const vm = buildHealthyViewModel();
  const frag = renderMonitorFragment(vm, new URLSearchParams("view=pulls&repo=acme/alpha"), {
    liveConsole: true,
    hilEnabled: true,
  });
  assert.equal(frag.hub, "system");
  assert.equal(frag.repo, "acme/alpha");
  assert.match(frag.title, /System \(alpha\)/u);
  assert.match(frag.html, /<title>System \(alpha\)/u);
  assert.match(frag.html, /<main id="main" tabindex="-1">/u);
  assert.match(frag.html, /https:\/\/github\.com\/acme\/alpha\/pull\/42/u);
  assert.match(frag.html, /data-hil-prefill/u);

  const roFrag = renderMonitorFragment(vm, new URLSearchParams("view=pulls&repo=acme/alpha"), {
    liveConsole: true,
    hilEnabled: false,
  });
  assert.doesNotMatch(roFrag.html, /data-hil-prefill/u);

  const report = renderReport(vm);
  assert.match(report, /<a class="skip" href="#main">/u);
  assert.match(report, /<nav class="report-toc" aria-label="Report sections">/u);
  assert.match(report, /<main id="main" tabindex="-1">/u);
  assert.match(report, /<\/main>\s*<footer>/u);
  assert.match(report, /<ol class="stage-bars"/u);
  assert.doesNotMatch(report, /<script\b/iu);
});

test("polish contracts: topbar breadcrumb/icons, desktop rail hide, spend grid, mobile table reflow, and PR button symmetry", () => {
  const vm = buildHealthyViewModel();
  const overviewHtml = renderMonitor(vm, new URLSearchParams("view=overview"), {
    liveConsole: true,
  });
  assert.match(overviewHtml, /id="topbar-hub-label" class="crumb-hub topbar-crumb"/u);
  assert.match(overviewHtml, /id="cmdk-trigger"[\s\S]*?<svg\b/u);
  assert.match(overviewHtml, /id="customize-toggle"[\s\S]*?<svg\b/u);
  assert.match(overviewHtml, /id="collection-toggle"/u);
  assert.match(overviewHtml, /dod-card-head/u);
  assert.match(overviewHtml, /<link rel="icon" type="image\/svg\+xml" href="\/favicon\.svg">/u);
  assert.match(overviewHtml, /id="drawer-backdrop" class="drawer-backdrop" hidden/u);
  assert.match(overviewHtml, /<div id="run-inspector-drawer" class="drawer" role="dialog"/u);
  assert.match(overviewHtml, /<div id="toast-stack" class="toast-stack"><\/div>/u);

  const pullsHtml = renderMonitor(vm, new URLSearchParams("view=pulls"), {
    liveConsole: true,
    hilEnabled: true,
  });
  assert.match(pullsHtml, /class="btn btn-secondary btn-sm action-slot-item" data-hil-prefill/u);
  assert.match(pullsHtml, /class="btn btn-secondary btn-sm" data-save-preset/u);
  assert.match(
    pullsHtml,
    /data-pr-href="\/\?view=system&amp;tab=pulls&amp;open=acme%2Falpha%2342"/u,
  );
  assert.doesNotMatch(pullsHtml, /&amp;amp;/u);
  assert.doesNotMatch(pullsHtml, /id="results"/u);
  assert.ok(
    pullsHtml.indexOf("<h1>System</h1>") < pullsHtml.indexOf("Quick filters:"),
    "Quick filters must render below h1",
  );

  const scopedPullsHtml = renderMonitor(vm, new URLSearchParams("view=pulls&repo=acme/alpha"), {
    liveConsole: true,
  });
  assert.match(
    scopedPullsHtml,
    /data-pr-href="\/\?view=system&amp;tab=pulls&amp;repo=acme%2Falpha&amp;open=acme%2Falpha%2342"/u,
  );
  assert.doesNotMatch(scopedPullsHtml, /&amp;amp;/u);

  const css = buildMonitorStylesheet();
  assert.match(css, /\.spend-category-grid\s*\{/u);
  assert.match(css, /\.spend-waste-grid\s*\{/u);
  assert.match(
    css,
    /@container workspace \(max-width: 44rem\)[\s\S]*?content: attr\(data-label\)/u,
  );
  assert.match(css, /\.scope-pill select/u);
  assert.match(css, /\.rail-backdrop\.open,\s*\.rail-backdrop\[data-open="true"\]/u);
  assert.match(
    css,
    /\.cmd-results\s*\{[^}]*overflow-x:\s*hidden;[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\);/u,
  );
  assert.match(css, /\.inspector-summary \.kv-pair\s*\{/u);
  assert.doesNotMatch(css, /\.btn[^{]*text-box-trim:\s*trim-both/u);
  assert.match(css, /\.hil-row\s*\{[^}]*align-items: start/u);
  assert.match(css, /@layer overrides/u);

  const statusWithTimestamps = {
    ...vm.snapshot.status,
    repositories: vm.snapshot.status.repositories.map((repo) => ({
      ...repo,
      prTimestamps: [
        {
          number: 42,
          createdAt: "2026-12-20T09:00:00Z",
          title: "feat(auth): validate token audience",
        },
      ],
    })),
  };
  const vmWithTs = buildDashboardViewModel(
    { ...vm.snapshot, status: statusWithTimestamps },
    { generatedAt: vm.observedAt },
  );
  const agedPullsHtml = renderMonitor(vmWithTs, new URLSearchParams("view=pulls"));
  assert.match(agedPullsHtml, /<th scope="col" class="num">Age<\/th>/u);
  assert.match(agedPullsHtml, /#42 feat\(auth\): validate token audience/u);
  assert.match(agedPullsHtml, /3\.0h/u);
});

test("PR 35 review regressions: prototype-safe query resolution, historyLimits visibility, and /report served vs static controls", () => {
  for (const dangerous of ["__proto__", "constructor", "toString", "valueOf", "hasOwnProperty"]) {
    assert.deepEqual(resolveHubRoute(dangerous, "x"), { hub: "needs-you", tab: "" });
  }
  const vm = buildHealthyViewModel();
  const protoHtml = renderMonitor(
    vm,
    new URLSearchParams("view=__proto__&tab=x&accent=constructor&density=toString"),
  );
  assert.match(protoHtml, /data-accent="emerald"/u);
  assert.match(protoHtml, /data-density="comfortable"/u);
  assert.doesNotMatch(protoHtml, /view=undefined/u);

  const truncatedVm = buildDashboardViewModel(
    {
      ...vm.snapshot,
      collector: {
        discoveryMode: "configured",
        cycleCount: 2,
        completedAt: vm.observedAt,
        cacheEntries: 14,
        errors: [],
        historyLimits: [
          { repository: "acme/alpha", message: "Artifact history capped at 100 runs (truncated)" },
        ],
      },
    },
    { generatedAt: vm.observedAt },
  );
  const collectionHtml = renderMonitor(truncatedVm, new URLSearchParams("view=collection"));
  assert.match(collectionHtml, /Local history/u);
  assert.match(collectionHtml, /Limited/u);
  assert.match(collectionHtml, /Artifact history capped at 100 runs \(truncated\)/u);

  const staticExport = renderReport(vm);
  assert.doesNotMatch(staticExport, /Pause refresh/u);
  assert.doesNotMatch(staticExport, /href="\/"/u);
  assert.doesNotMatch(staticExport, /href="\/healthz"/u);
  assert.doesNotMatch(staticExport, /href="\/favicon\.svg"/u);
  assert.match(staticExport, /<style>/u);
  assert.doesNotMatch(staticExport, /role="region"/u);

  const servedUnconfigured = renderReport(vm, { served: true });
  assert.match(servedUnconfigured, /<link rel="stylesheet" href="\/report\.css">/u);
  assert.match(
    servedUnconfigured,
    /<link rel="icon" type="image\/svg\+xml" href="\/favicon\.svg">/u,
  );
  assert.doesNotMatch(servedUnconfigured, /<style>/u);
  assert.doesNotMatch(servedUnconfigured, /Refresh paused/u);
  assert.doesNotMatch(servedUnconfigured, /\bstyle=/iu);

  const servedActive = renderReport(vm, { refreshIntervalSec: 30, served: true });
  assert.match(servedActive, /<meta http-equiv="refresh" content="30">/u);
  assert.match(servedActive, /href="\/report\?pause=1">Pause refresh<\/a>/u);
  assert.match(servedActive, /href="\/">Live console<\/a>/u);
  assert.doesNotMatch(servedActive, /<style>/u);

  const servedPaused = renderReport(vm, { refreshIntervalSec: null, served: true });
  assert.doesNotMatch(servedPaused, /<meta http-equiv="refresh"/u);
  assert.match(servedPaused, /Refresh paused/u);
  assert.match(servedPaused, /href="\/report">Resume refresh<\/a>/u);

  const untimestampedVm = buildDashboardViewModel(
    {
      ...vm.snapshot,
      status: {
        ...vm.snapshot.status,
        repositories: vm.snapshot.status.repositories.map((repo) => ({
          ...repo,
          oldestPrAgeMs: 4 * 86_400_000,
          gaps: [{ source: "Threads", pr: 42, reason: "REST fallback" }],
        })),
      },
    },
    { generatedAt: vm.observedAt },
  );
  const scopedUntimestampedPulls = renderMonitor(
    untimestampedVm,
    new URLSearchParams("view=pulls&repo=acme/alpha"),
  );
  assert.doesNotMatch(scopedUntimestampedPulls, /4\.0d/u);

  const coverageDrawerHtml = renderMonitor(
    untimestampedVm,
    new URLSearchParams("view=collection&open=coverage/acme/alpha"),
  );
  assert.match(coverageDrawerHtml, /Threads #42 · REST fallback/u);
});

test("PR 38 review regressions: truthful Live outcomes, Overview KPI micro-viz, and DoD deep-links", () => {
  const observedAt = "2026-12-20T12:00:00Z";
  const status = computeFleetStatus(
    [
      {
        owner: "acme",
        repo: "alpha",
        observedAt,
        openReadyIssues: 3,
        activeWipSlots: 3,
        maxConcurrent: 4,
        prs: [
          {
            number: 10,
            headSha: SHA,
            baseRef: "main",
            state: "OPEN",
            isDraft: false,
            mergeable: "MERGEABLE",
            reviewDecision: "REVIEW_REQUIRED",
            checks: [{ name: "CI", kind: "check", state: "PENDING" }],
            unresolvedThreads: [],
            hadPreviousPassingCi: false,
            ownerGatePending: false,
          },
          {
            number: 11,
            headSha: SHA,
            baseRef: "main",
            state: "OPEN",
            isDraft: false,
            mergeable: "CONFLICTING",
            reviewDecision: "CHANGES_REQUESTED",
            checks: [{ name: "CI", kind: "check", state: "FAILURE" }],
            unresolvedThreads: [],
            hadPreviousPassingCi: true,
            ownerGatePending: false,
          },
        ],
      },
      {
        owner: "acme",
        repo: "beta",
        observedAt,
        openReadyIssues: 0,
        activeWipSlots: 2,
        maxConcurrent: 4,
        prs: [],
      },
    ],
    { observedAt },
  );
  const traces = queryTraces(
    [
      {
        kind: "lane-outcome",
        traceId: "a".repeat(32),
        spanId: "b".repeat(16),
        repository: "acme/alpha",
        lane: "pull-request-review",
        stage: "pr-pipeline",
        outcome: "success",
        durationMs: 25_000,
        recordedAt: observedAt,
      },
    ],
    { observedAt },
  );

  const vmNoRuns = buildDashboardViewModel({ status, traces }, { generatedAt: observedAt });
  const liveNoRuns = renderMonitor(vmNoRuns, new URLSearchParams("view=live"), {
    liveConsole: true,
  });
  const stripNoRuns = outcomeStrip(liveNoRuns);
  assert.match(stripNoRuns, /Passed 1/u);
  assert.match(stripNoRuns, /Failed 0/u);
  assert.doesNotMatch(stripNoRuns, /Running/u);
  assert.doesNotMatch(stripNoRuns, /Waiting/u);

  const vmWithRuns = buildDashboardViewModel(
    {
      status,
      traces,
      recentRuns: [
        { runId: "r-1", repository: "acme/alpha", status: "completed" },
        { runId: "r-2", repository: "acme/alpha", status: "waiting-human" },
        { runId: "r-3", repository: "acme/beta", status: "running" },
        { runId: "r-4", repository: "acme/beta", status: "failed" },
        { runId: "r-5", repository: "acme/alpha", status: "skip" },
      ],
    },
    { generatedAt: observedAt },
  );
  const liveScopedAlpha = renderMonitor(
    vmWithRuns,
    new URLSearchParams("view=live&repo=acme/alpha"),
    { liveConsole: true },
  );
  const stripAlpha = outcomeStrip(liveScopedAlpha);
  assert.match(stripAlpha, /Recent 3 discovered runs/u);
  assert.match(stripAlpha, /Succeeded 1/u);
  assert.match(stripAlpha, /Running 0/u);
  assert.match(stripAlpha, /Waiting human 1/u);
  assert.match(stripAlpha, /Failed 0/u);
  assert.match(stripAlpha, /Skipped 1/u);

  const overviewHtml = renderMonitor(vmNoRuns, new URLSearchParams("view=needs-you"));
  assert.match(overviewHtml, /href="\/\?view=system&amp;tab=targets#dod-e2e-lead-time"/u);
  assert.doesNotMatch(overviewHtml, /open=e2e-lead-time/u);

  const targetsHtml = renderMonitor(vmNoRuns, new URLSearchParams("view=delivery&tab=targets"));
  assert.match(targetsHtml, /id="dod-e2e-lead-time"/u);

  assert.deepEqual(resolveHubRoute("repos"), { hub: "system", tab: "matrix" });
  assert.deepEqual(resolveHubRoute("prs"), { hub: "system", tab: "pulls" });
  assert.deepEqual(resolveHubRoute("config"), { hub: "system", tab: "configuration" });
  assert.deepEqual(resolveHubRoute("checks"), { hub: "system", tab: "slow" });
  assert.deepEqual(resolveHubRoute("hil"), { hub: "runs", tab: "live" });
  assert.deepEqual(resolveHubRoute("health"), { hub: "system", tab: "collection" });
});

test("Diagnostics hub renders Harness problems section for empty and populated bottleneck reports", () => {
  const observedAt = "2026-12-22T12:00:00Z";
  const emptyVm = buildHealthyViewModel();
  const emptyDiagHtml = renderMonitor(emptyVm, new URLSearchParams("view=diagnostics"));
  assert.match(emptyDiagHtml, /data-section="harness-problems"/u);
  assert.match(emptyDiagHtml, /Harness problems/u);
  assert.match(emptyDiagHtml, /None reported/u);

  const bottlenecks = analyzeBottlenecks({
    observedAt,
    events: [
      {
        kind: "lane-outcome",
        repository: "acme/alpha",
        stage: "code-review",
        lane: "code-review",
        runId: "7701",
        outcome: "success",
        recordedAt: observedAt,
        harnessProblems: ["missing gh token in read-only runner"],
        harnessProblemsCount: 1,
      },
    ],
  });
  const vmWithProblems = buildDashboardViewModel({ bottlenecks }, { generatedAt: observedAt });
  const diagHtml = renderMonitor(vmWithProblems, new URLSearchParams("view=diagnostics"));
  assert.match(diagHtml, /data-section="harness-problems"/u);
  assert.match(diagHtml, /1 problem · 1 run/u);
  assert.match(diagHtml, /missing gh token in read-only runner/u);
  assert.match(diagHtml, /data-inspect-run="7701"/u);
  assert.doesNotMatch(diagHtml, /\u2014/u);
  assert.doesNotMatch(diagHtml, /\bstyle=/iu);

  const alertsHtml = renderMonitor(vmWithProblems, new URLSearchParams("view=pulls&tab=alerts"));
  assert.match(alertsHtml, /Harness problems/u);
  assert.match(alertsHtml, /view=system/u);

  const violationBottlenecks = analyzeBottlenecks({
    observedAt,
    events: [
      {
        kind: "lane-outcome",
        repository: "acme/alpha",
        stage: "work-triage",
        lane: "work-triage",
        runId: "7702",
        outcome: "success",
        recordedAt: observedAt,
        harnessProblemsCount: 2,
      },
      {
        kind: "harness-problem",
        source: "local-sidecar",
        repository: "local-sidecar",
        stage: "daily-fleet-ops",
        recordedAt: observedAt,
        harnessProblems: ["[tool-missing/ssh] probe binary unavailable"],
        harnessProblemsCount: 1,
      },
    ],
  });
  const violationVm = buildDashboardViewModel(
    { bottlenecks: violationBottlenecks },
    { generatedAt: observedAt },
  );
  const violationHtml = renderMonitor(violationVm, new URLSearchParams("view=diagnostics"));
  assert.match(violationHtml, /Contract violation/u);
  assert.match(violationHtml, /violated telemetry contract/u);
  assert.doesNotMatch(violationHtml, /Reported in telemetry/u);
  assert.match(violationHtml, /Local sidecar/u);
  assert.match(violationHtml, /\[tool-missing\/ssh\] probe binary unavailable/u);
  assert.doesNotMatch(violationHtml, /\u2014/u);
});

test("Diagnostics hub preserves per-repository harness-problem aggregates when fleet exceeds 50 affected runs", () => {
  const observedAt = "2026-12-22T12:00:00Z";
  const events: Record<string, unknown>[] = [];
  for (let i = 1; i <= 52; i += 1) {
    const mins = String(i).padStart(2, "0");
    events.push({
      kind: "lane-outcome",
      repository: "acme/alpha",
      stage: "code-review",
      lane: "code-review",
      runId: String(10_000 + i),
      outcome: "success",
      recordedAt: `2026-12-22T11:${mins}:00Z`,
      harnessProblems: [`alpha issue ${i}`],
    });
  }
  for (let i = 1; i <= 3; i += 1) {
    events.push({
      kind: "lane-outcome",
      repository: "acme/beta",
      stage: "work",
      lane: "work",
      runId: String(20_000 + i),
      outcome: "success",
      recordedAt: `2026-12-22T09:0${i}:00Z`,
      harnessProblems: i === 1 ? ["beta issue 1a", "beta issue 1b"] : [`beta issue ${i}`],
    });
  }

  const bottlenecks = analyzeBottlenecks({ observedAt, events });
  assert.equal(bottlenecks.harnessProblems?.entries.length, 50);
  assert.equal(bottlenecks.harnessProblems?.affectedRuns, 55);
  assert.equal(bottlenecks.harnessProblems?.totalProblems, 56);
  assert.deepEqual(bottlenecks.harnessProblems?.byRepository?.["acme/alpha"], {
    totalProblems: 52,
    affectedRuns: 52,
  });
  assert.deepEqual(bottlenecks.harnessProblems?.byRepository?.["acme/beta"], {
    totalProblems: 4,
    affectedRuns: 3,
  });

  const status = computeFleetStatus(
    [
      { owner: "acme", repo: "alpha", observedAt, openReadyIssues: 0, prs: [] },
      { owner: "acme", repo: "beta", observedAt, openReadyIssues: 0, prs: [] },
    ],
    { observedAt },
  );
  const vm = buildDashboardViewModel({ status, bottlenecks }, { generatedAt: observedAt });

  const betaDiagHtml = renderMonitor(vm, new URLSearchParams("view=diagnostics&repo=acme/beta"));
  assert.match(betaDiagHtml, /data-section="harness-problems"/u);
  assert.match(betaDiagHtml, /4 problems · 3 runs/u);
  assert.doesNotMatch(betaDiagHtml, /None reported/u);
  assert.match(betaDiagHtml, /badge-danger/u);

  const alphaDiagHtml = renderMonitor(vm, new URLSearchParams("view=diagnostics&repo=acme/alpha"));
  assert.match(alphaDiagHtml, /52 problems · 52 runs/u);
  assert.match(alphaDiagHtml, /\+42 more affected runs/u);
});

test("PR rows inspect the first run recorded for that repository and pull request", () => {
  const observedAt = "2026-12-20T12:00:00Z";
  const base = buildHealthyViewModel().snapshot;
  const verdict = {
    status: "READY" as const,
    tier: "ready",
    headSha: SHA,
    ownerGatePending: false,
    reasons: [],
    pendingChecks: [],
  };
  const repo = (repository: string) => ({
    ...base.status.repositories[0],
    repository,
    verdicts: [{ ...verdict, number: 42 }],
  });
  const span = (runId: string, extra: object) => ({
    spanId: runId,
    parentSpanId: null,
    name: "review",
    stage: "pr-pipeline",
    lane: "pull-request-review",
    status: "success",
    durationMs: 1,
    recordedAt: observedAt,
    entityKind: "pr",
    entityId: "42",
    runId,
    ...extra,
  });
  const spans = [
    span("other-pr", { repository: "acme/alpha", entityId: "7" }),
    span("", { repository: "acme/alpha" }),
    span("alpha-first", { repository: "acme/alpha" }),
    span("alpha-second", { repository: "acme/alpha" }),
    span("beta-by-name", { name: "review (acme/beta)" }),
  ];
  const vm = buildDashboardViewModel(
    {
      ...base,
      status: { ...base.status, repositories: [repo("acme/alpha"), repo("acme/beta")] },
      traces: {
        schemaVersion: 1,
        observedAt,
        traces: [{ traceId: "t1", entityKind: "pr", entityId: "42", spanCount: 5, spans }],
      },
    } as unknown as Parameters<typeof buildDashboardViewModel>[0],
    { generatedAt: observedAt },
  );
  const html = renderMonitor(vm, new URLSearchParams("view=pulls"));
  const inspected = [...html.matchAll(/data-inspect-run="([^"]+)" data-inspect-repo="([^"]+)"/gu)];
  assert.deepEqual(
    inspected.map((m) => [m[1], m[2]]),
    [
      ["alpha-first", "acme/alpha"],
      ["beta-by-name", "acme/beta"],
    ],
  );
});

test("trace outcome filters accept trace-only status aliases", () => {
  const vm = buildHealthyViewModel();
  const [trace] = vm.snapshot.traces.traces;
  assert.ok(trace);
  const statuses = ["errored", "cancel"];
  const spans = statuses.flatMap((status) =>
    trace.spans.map((span) => ({ ...span, spanId: status, status })),
  );
  const traces = { ...vm.snapshot.traces, traces: [{ ...trace, spans }] };
  const patched = { ...vm, snapshot: { ...vm.snapshot, traces } };

  const base = "view=diagnostics&tab=traces&repo=acme/alpha";
  const failed = renderMonitor(patched, new URLSearchParams(`${base}&filter=Failed`));
  assert.match(failed, /badge-danger">Errored</u);
  assert.doesNotMatch(failed, /badge-neutral">Cancel</u);
  const cancelled = renderMonitor(patched, new URLSearchParams(`${base}&filter=Cancelled`));
  assert.match(cancelled, /badge-neutral">Cancel</u);
  assert.doesNotMatch(cancelled, /badge-danger">Errored</u);
});

test("the live outcome strip and stage metrics count every status the trace list and run cards know", () => {
  const vm = buildHealthyViewModel();
  const [trace] = vm.snapshot.traces.traces;
  const [span] = trace?.spans ?? [];
  assert.ok(trace && span);
  const statuses = ["errored", "cancel", "hold", "action_required"];
  const { stages, snapshot } = buildDashboardViewModel({
    ...vm.snapshot,
    traces: {
      ...vm.snapshot.traces,
      traces: [
        { ...trace, spans: statuses.map((status) => ({ ...span, spanId: status, status })) },
      ],
    },
    recentRuns: statuses.map((status) => ({ runId: status, repository: "acme/alpha", status })),
  });
  const total = (key: "failureCount" | "cancelledCount") =>
    stages.reduce((sum, stage) => sum + stage[key], 0);
  assert.equal(total("failureCount"), 2);
  assert.equal(total("cancelledCount"), 1);

  const html = renderMonitor({ ...vm, snapshot }, new URLSearchParams("view=live"));
  assert.match(html, /Waiting human 1</u);
  assert.match(html, /Failed 2</u);
  assert.match(html, /Cancelled 1</u);
});

test("overview reports the first collection cycle until a cycle completes", () => {
  const render = (cycleCount: number) => {
    const collector = { discoveryMode: "org" as const, cycleCount, errors: [] };
    return renderMonitor(buildDashboardViewModel({ collector }), new URLSearchParams());
  };
  assert.match(render(0), /Starting first collection cycle/u);
  assert.match(render(1), /No repository data yet/u);
});

test("pull request list renders verdicts that omit their detail lists", () => {
  const observedAt = "2026-12-20T12:00:00Z";
  const verdicts = [
    { status: "WAITING", number: 7, headSha: SHA },
    { status: "BLOCKED", number: 8, headSha: SHA },
  ];
  const status = {
    schemaVersion: 1,
    observedAt,
    summary: { repoCount: 1, totalPrs: 2 },
    repositories: [{ repository: "acme/alpha", observedAt, prCount: 2, verdicts }],
  };
  const vm = buildDashboardViewModel(
    { status } as unknown as Parameters<typeof buildDashboardViewModel>[0],
    { generatedAt: observedAt },
  );
  const html = renderMonitor(vm, new URLSearchParams("view=pulls"));
  assert.match(html, /Waiting on checks/u);
  assert.match(html, /acme\/alpha#8|acme%2Falpha%238/u);
  assert.doesNotMatch(html, /\bundefined\b/u);
});

function buildReadyPrSnapshot() {
  return {
    status: {
      schemaVersion: 1,
      observedAt: "2026-12-24T18:00:00Z",
      repositories: [
        {
          repository: "acme/web",
          observedAt: "2026-12-24T18:00:00Z",
          prCount: 1,
          readyCount: 1,
          waitingCount: 0,
          blockedCount: 0,
          frontierPr: 42,
          ciRegressions: [],
          ownerGatePendingPrs: [],
          openReadyIssues: 0,
          activeWipSlots: 1,
          maxConcurrent: 3,
          verdicts: [
            {
              number: 42,
              headSha: "abcdef0123456789abcdef0123456789abcdef01",
              status: "READY",
              tier: "ready",
              reasons: [],
              pendingChecks: [],
              ownerGatePending: false,
            },
          ],
          prTimestamps: [
            { number: 42, createdAt: "2026-12-24T17:00:00Z", title: "feat: sample PR" },
          ],
        },
      ],
      summary: {
        repoCount: 1,
        totalPrs: 1,
        readyPrs: 1,
        waitingPrs: 0,
        blockedPrs: 0,
        ciRegressions: 0,
        ownerGatePendingPrs: 0,
      },
    },
  };
}

test("calm 3+1 rail, slim topbar, SVG sprite, Runs hub, System 5-tab hub, and focus inspector render with zero inline styles", () => {
  const vm = buildDashboardViewModel(buildReadyPrSnapshot() as never, {
    generatedAt: "2026-12-24T18:00:00Z",
  });
  const inboxHtml = renderMonitor(vm, new URLSearchParams("view=needs-you&open=acme/web%2342"), {
    liveConsole: true,
    hilEnabled: true,
    nowMs: Date.parse("2026-12-24T18:01:00Z"),
  });

  assert.match(inboxHtml, /<svg class="icon-sprite" aria-hidden="true"><defs>/u);
  assert.match(inboxHtml, /id="ic-runs"/u);
  assert.match(inboxHtml, /id="running-runs-pill"/u);
  assert.match(inboxHtml, /id="topbar-run-task-btn"[^>]*data-open-ad-hoc-modal/u);
  assert.match(
    inboxHtml,
    /class="rail-list"[\s\S]*data-hub="needs-you"[\s\S]*data-hub="sessions"[\s\S]*data-hub="runs"/u,
  );
  assert.match(
    inboxHtml,
    /class="rail-system"[\s\S]*data-hub="system"[^>]*data-system-alert="false"/u,
  );
  assert.match(inboxHtml, /id="item-inspector-expand"[^>]*data-toggle-focus-expand/u);
  assert.match(inboxHtml, /id="entity-decision-dock" class="decision-dock" hidden/u);
  assert.doesNotMatch(inboxHtml, /\bstyle=/iu);

  const runsHtml = renderMonitor(vm, new URLSearchParams("view=runs"), {
    liveConsole: true,
    hilEnabled: true,
  });
  assert.match(runsHtml, /<h1>Runs<\/h1>/u);
  assert.match(runsHtml, /id="runs-new-task-btn"[^>]*data-open-ad-hoc-modal/u);
  assert.match(runsHtml, /id="tracked-runs-section"/u);
  assert.doesNotMatch(runsHtml, /\bstyle=/iu);

  const sysHtml = renderMonitor(vm, new URLSearchParams("view=system"), {
    liveConsole: true,
    hilEnabled: true,
  });
  assert.match(sysHtml, /<h1>System<\/h1>/u);
  assert.match(sysHtml, /Incidents/u);
  assert.match(sysHtml, /Fleet &amp; Levers/u);
  assert.match(sysHtml, /Spend &amp; Waste/u);
  assert.match(sysHtml, /Delivery &amp; Traces/u);
  assert.match(sysHtml, /Worktrees &amp; Diagnostics/u);
  assert.doesNotMatch(sysHtml, /\bstyle=/iu);

  const tracesHtml = renderMonitor(vm, new URLSearchParams("view=system&tab=traces"), {
    liveConsole: true,
    hilEnabled: true,
  });
  assert.match(
    tracesHtml,
    /id="topbar-hub-label"[^>]*>System \/ Delivery &amp; Traces \/ Correlated traces<\/span>/u,
  );
  assert.match(tracesHtml, /aria-label="Delivery views"[\s\S]*Correlated traces/u);
  assert.match(inboxHtml, /id="fleet-overview-strip"/u);
  assert.match(inboxHtml, /rel="modulepreload" href="\/app\/main\.js"/u);
  assert.match(inboxHtml, /Collector: OK/u);
  assert.match(inboxHtml, /shortcuts-disable-single-key/u);
  assert.match(runsHtml, /id="pause-events-btn"/u);
});

test("the configuration of a repository shows one build limit, without a lower limit or a switch", () => {
  const stored = {
    repository: "acme/alpha",
    hasAutomationConfig: true,
    configValid: true,
    configError: null,
    enabledStages: ["work-implementation"],
    disabledStages: [],
    conwipEnabled: true,
    conwipLowWater: 571,
    conwipHighWater: 983,
    defaultAdapter: "claude-code",
    configuredReviewers: [],
    executionMode: "parallel",
  };
  const vm = buildDashboardViewModel({ repoConventions: [stored] });
  const html = renderMonitor(
    vm,
    new URLSearchParams("view=system&tab=configuration&open=acme/alpha"),
  );
  const record = /<div class="record"[\s\S]*?<\/dl>/u.exec(html)?.[0] ?? "";
  assert.match(record, /<dt>Max concurrent builds<\/dt><dd>983<\/dd>/u);
  assert.doesNotMatch(record, /571|CONWIP|work admission/iu);
});

test("a stored run of work admission is listed under its old name and counted as a scheduled check", () => {
  const observedAt = "2026-12-20T12:00:00Z";
  const traces = queryTraces(
    [
      {
        kind: "lane-outcome",
        traceId: "3".repeat(32),
        spanId: "4".repeat(16),
        repository: "acme/alpha",
        lane: "work-admission",
        stage: "work-admission",
        outcome: "success",
        durationMs: 7_000,
        recordedAt: observedAt,
      },
    ],
    { observedAt },
  );
  const vm = buildDashboardViewModel({ traces }, { generatedAt: observedAt });
  const counted = vm.stages.filter((stage) => stage.spanCount > 0).map((stage) => stage.id);
  assert.deepEqual(counted, ["sweep"]);
  const open = `${"3".repeat(32)}/${"4".repeat(16)}`;
  const html = renderMonitor(vm, new URLSearchParams(`view=diagnostics&tab=traces&open=${open}`));
  assert.match(html, /<dt>Workflow<\/dt><dd>work-admission<\/dd>/u);
});

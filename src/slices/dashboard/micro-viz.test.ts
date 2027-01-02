import assert from "node:assert/strict";
import test from "node:test";

import { WORKTREES_NOT_READ } from "../../shared/worktree-reasons.ts";
import { analyzeBottlenecks } from "../bottlenecks/index.ts";
import { computeFleetStatus } from "../status/index.ts";
import { queryTraces } from "../trace/index.ts";
import { renderPullsTabViz } from "./checks-view.ts";
import { buildDashboardViewModel } from "./dashboard-model.ts";
import { renderDodBulletMeter } from "./dod-scorecard.ts";
import { formatDurationMs } from "./formatters.ts";
import { renderAutomationDashboardHtml } from "./html-renderer.ts";
import { getIconInnerSvg, type IconName, renderIcon } from "./icons.ts";
import {
  renderBulletMeterSvg,
  renderCapacityMeterSvg,
  renderDistributionBarSvg,
  renderProportionalBarSvg,
  renderUptimeStripSvg,
} from "./micro-viz.ts";
import { parseQuery } from "./query.ts";
import { HUB_REGISTRY, HUB_LABELS as REGISTRY_HUB_LABELS } from "./registries.ts";
import {
  renderBottlenecksSection,
  renderDodCard,
  renderDodScorecardSection,
  renderPerfOffendersSection,
  renderTracesSection,
  renderWorktreesSection,
} from "./section-renderers.ts";
import { renderSpendSummaryBento } from "./spend-renderer.ts";
import { CARDS_CSS } from "./styles/cards.ts";
import { REPORT_LAYER_CSS } from "./styles/report.ts";
import { TABLES_CSS } from "./styles/tables.ts";
import {
  renderMeterBarSvg,
  renderSparklineSvg,
  renderStackedBarSvg,
  renderStagePipelineBars,
  renderStagePipelineSvg,
  svgStableId,
} from "./svg-charts.ts";
import {
  HUB_LABELS,
  renderBadge,
  renderSectionHeader,
  renderSubTabs,
  renderSwitch,
} from "./ui-primitives.ts";
import { renderHealthWasteView } from "./view-health-waste.ts";
import { renderNeedsYouView } from "./view-needs-you.ts";

test("icons.ts renders normalized 24x24 keyline SVGs with active accents and zero inline styles", () => {
  const allIcons: readonly IconName[] = [
    "needs-you",
    "sessions",
    "runs",
    "system",
    "menu",
    "close",
    "search",
    "sliders",
    "brand",
    "help",
    "presets",
    "arrow-right",
    "arrow-up-right",
    "chevron-right",
    "dots",
    "play",
    "tag",
    "radar",
    "sun",
    "copy",
    "filter",
    "refresh",
    "sparkles",
    "video",
    "lock",
    "expand",
  ];
  for (const name of allIcons) {
    const svg = renderIcon(name, { size: 18, active: true, className: "nav-icon" });
    assert.match(svg, /viewBox="0 0 24 24"/u, name);
    assert.match(svg, /stroke-width="1\.75"/u, name);
    assert.match(svg, /stroke-linecap="round"/u, name);
    assert.match(svg, /stroke-linejoin="round"/u, name);
    assert.match(svg, /aria-hidden="true"/u, name);
    assert.match(svg, /width="18" height="18"/u, name);
    assert.doesNotMatch(svg, /\bstyle=/iu, name);
    assert.ok(getIconInnerSvg(name).length > 0, name);
  }
  const activeNeeds = renderIcon("needs-you", { active: true });
  const idleNeeds = renderIcon("needs-you", { active: false });
  assert.notEqual(activeNeeds, idleNeeds);
  assert.match(activeNeeds, /fill-opacity=/u);
});

test("ui-primitives.ts renders WAI-ARIA sub-tabs, badges, native switches, section headers, and SSOT HUB_LABELS", () => {
  assert.equal(HUB_LABELS, REGISTRY_HUB_LABELS);
  for (const hub of HUB_REGISTRY) {
    assert.equal(hub.label, HUB_LABELS[hub.id]);
    assert.equal(hub.iconSvgPath, getIconInnerSvg(hub.id));
  }

  const q = parseQuery(new URLSearchParams("view=system&tab=matrix"));
  const tabsHtml = renderSubTabs("system", "matrix", q, { incidents: 12, matrix: 3 });
  assert.match(tabsHtml, /^<nav class="tabs" aria-label="Section views">/u);
  assert.match(tabsHtml, /aria-current="page"/u);
  assert.match(tabsHtml, /<span class="tab-count">12<\/span>/u);
  assert.doesNotMatch(tabsHtml, /role="tablist"/u);
  assert.doesNotMatch(tabsHtml, /role="tab"/u);
  assert.equal(renderSubTabs("needs-you", "", q), "");
  assert.equal(renderSubTabs("sessions", "workspace", q), "");

  assert.equal(renderBadge("Info", "info"), '<span class="badge badge-info">Info</span>');
  assert.equal(renderBadge("Pass", "ok"), '<span class="badge badge-ok">Pass</span>');

  const checkedSw = renderSwitch({
    id: "live-all",
    label: "Show all repositories",
    checked: true,
    dataAttrs: { "live-all-repos": "", "widget-toggle": "alerts" },
  });
  assert.match(checkedSw, /type="checkbox" role="switch" class="switch-input"/u);
  assert.match(checkedSw, /\bchecked\b/u);
  assert.doesNotMatch(checkedSw, /aria-checked=/u);
  assert.match(checkedSw, /data-live-all-repos\b/u);
  assert.match(checkedSw, /data-widget-toggle="alerts"/u);

  const uncheckedSw = renderSwitch({ label: "Paused", checked: false });
  assert.match(uncheckedSw, /role="switch"/u);
  assert.doesNotMatch(uncheckedSw, /\bchecked\b/u);
  assert.doesNotMatch(uncheckedSw, /aria-checked=/u);

  const header = renderSectionHeader(
    "Delivery",
    "Exit targets",
    renderBadge("Pass", "ok"),
    "del-h",
  );
  assert.match(header, /<h2 id="del-h">Delivery<\/h2>/u);
  assert.match(header, /<p class="muted">Exit targets<\/p>/u);
});

test("svgStableId writes the published FNV-1a 32-bit hash of its seed in base 36", () => {
  assert.equal(svgStableId("sb", ""), `sb-${(0x811c9dc5).toString(36)}`);
  assert.equal(svgStableId("sb", "a"), `sb-${(0xe40c292c).toString(36)}`);
  assert.equal(svgStableId("sb", "foobar"), `sb-${(0xbf9cf968).toString(36)}`);
});

test("svg-charts.ts and micro-viz.ts produce collision-free IDs, honest scales, and zero inline styles", () => {
  const idA = svgStableId("sb", "Repository pull request status distribution alpha");
  const idB = svgStableId("sb", "Repository pull request status distribution beta");
  assert.notEqual(idA, idB);

  const spark = renderSparklineSvg([10, 25, 18, 42], {
    tone: "info",
    ariaLabel: "Lead time",
    showMinMax: true,
  });
  assert.match(spark, /vector-effect="non-scaling-stroke"/u);
  assert.match(spark, /data-points="\[10,25,18,42\]"/u);
  assert.match(spark, /min 10/u);
  assert.match(spark, /max 42/u);
  assert.doesNotMatch(spark, /\bstyle=/iu);

  const durSpark = renderSparklineSvg([3_100_000, 3_480_000], {
    tone: "ok",
    ariaLabel: "Lead time",
    showMinMax: true,
    formatValue: formatDurationMs,
  });
  assert.match(durSpark, /min 51\.7m/u);
  assert.match(durSpark, /max 58\.0m/u);

  const longSpark = renderSparklineSvg(
    Array.from({ length: 200_000 }, (_, index) => index),
    { ariaLabel: "Stage durations" },
  );
  assert.match(longSpark, /200000 samples, min 0, max 199999, latest 199999/u);

  const meter = renderMeterBarSvg(0.65, { tone: "info", ariaLabel: "Coverage" });
  assert.match(meter, /<clipPath id="meter-clip-/u);
  assert.match(meter, /clip-path="url\(#meter-clip-/u);
  assert.doesNotMatch(meter, /\bstyle=/iu);

  const segments = [
    { label: "Ready", value: 3, tone: "ok" },
    { label: "Blocked", value: 1, tone: "danger" },
  ] as const;
  const stackedA = renderStackedBarSvg(segments, {
    ariaLabel: "Long shared prefix for stacked bar chart alpha",
  });
  const stackedB = renderStackedBarSvg(segments, {
    ariaLabel: "Long shared prefix for stacked bar chart beta",
  });
  assert.match(stackedA, /<clipPath id="clip-sb-/u);
  assert.notEqual(stackedA, stackedB);

  const bullet = renderBulletMeterSvg({
    value: 30,
    max: 100,
    target: 50,
    targetDirection: "below",
    tone: "ok",
    ariaLabel: "API peak",
  });
  const prop = renderProportionalBarSvg({
    value: 1,
    max: 500,
    tone: "warn",
    ariaLabel: "Tiny cost",
    label: "$0.05",
  });
  const uptime = renderUptimeStripSvg({
    greenPct: 99.4,
    redMinutes: 12,
    incidents: 2,
    ariaLabel: "Main branch",
  });
  const cap = renderCapacityMeterSvg({
    used: 5,
    limit: 4,
    warnRatio: 0.75,
    ariaLabel: "WIP slots",
  });
  const dist = renderDistributionBarSvg({
    segments: [
      { label: "Automation", value: 80, tone: "ok", displayValue: "$80.00" },
      { label: "Evals", value: 20, tone: "info", displayValue: "$20.00" },
    ],
    ariaLabel: "Spend split",
    showLegend: true,
  });

  for (const snippet of [bullet, prop, uptime, cap, dist]) {
    assert.doesNotMatch(snippet, /\bstyle=/iu);
    assert.doesNotMatch(snippet, /\u2014/u);
    assert.match(snippet, /<svg\b/u);
  }
  assert.match(prop, /\$0\.05/u);
  assert.match(uptime, /99\.40% green/u);
  assert.match(cap, /5 of 4 \(125%\)/u);
  assert.match(dist, /badge-info/u);
});

test("renderDodBulletMeter plots ready issues plus high alerts so 0 ready / 2 high alerts shows failing value 2", () => {
  const renderBurndown = (currentValue: string, detail: string) =>
    renderDodBulletMeter({
      id: "issue-burndown",
      label: "Ready issues and high alerts",
      target: "0 open ready issues / 0 high alerts",
      currentValue,
      status: "fail",
      tone: "danger",
      detail,
    });
  const highOnly = renderBurndown("0 ready / 2 high alerts", "2 repos");
  assert.match(highOnly, /aria-valuenow="2"/u);
  assert.match(highOnly, /fill="url\(#pat-danger-/u);

  const singularAlert = renderBurndown("0 ready / 1 high alert", "1 repo");
  assert.match(singularAlert, /aria-valuenow="1"/u);

  const combined = renderBurndown("3 ready / 2 high alerts", "2 repos");
  assert.match(combined, /aria-valuenow="5"/u);

  const mqMainRedFail = renderDodBulletMeter({
    id: "merge-queue-health",
    label: "Queue removals and main branch failures",
    target: "MQ eviction < 5% & main red < 15m/7d",
    currentValue: "0.0% evict / 4.0d red",
    status: "fail",
    tone: "danger",
    detail: "0/25 MQ evicted; main red 4.0d/7d",
  });
  assert.match(mqMainRedFail, /aria-valuenow="25"/u);
  assert.match(mqMainRedFail, /fill="url\(#pat-danger-/u);

  const circularHoldFail = renderDodBulletMeter({
    id: "pr-ci-reliability",
    label: "Failed and repeated PR checks",
    target: "raw fail < 15% & circular holds 0",
    currentValue: "5.4% fail / 1 circular hold",
    status: "fail",
    tone: "danger",
    detail: "250/4646 pipeline runs failed; 1 circular recheck across 12 PRs",
  });
  assert.match(circularHoldFail, /aria-valuenow="25"/u);
});

test("renderPullsTabViz normalizes fleet 7-day main-branch uptime by covered repo-time", () => {
  const observedAt = "2026-12-20T12:00:00Z";
  const threeHalfDaysMs = 3.5 * 86_400_000;
  const status = computeFleetStatus(
    [
      { owner: "acme", repo: "alpha", observedAt, prs: [] },
      { owner: "acme", repo: "beta", observedAt, prs: [] },
    ],
    { observedAt },
  );
  const vm = buildDashboardViewModel(
    {
      status,
      mainRedDurationMs: 2 * threeHalfDaysMs,
      mainRedByRepo: ["acme/alpha", "acme/beta"].map((repository) => ({
        repository,
        durationMs: threeHalfDaysMs,
        intervals: [
          {
            startAt: "2026-12-16T00:00:00Z",
            endAt: "2026-12-19T12:00:00Z",
            durationMs: threeHalfDaysMs,
          },
        ],
      })),
    },
    { generatedAt: observedAt },
  );
  const html = renderPullsTabViz(vm, parseQuery(new URLSearchParams("view=main")), "main", []);
  assert.match(html, /\b50\.00% green/u);
  assert.doesNotMatch(html, /\b0\.00% green/u);
  assert.match(html, /2 covered repos \(14 repo-days\): 50\.00% green/u);
});

test("stage pipeline bars, validation checks, DoD cards, KPI copy, and section renderers avoid inline styles and duplicate regions", () => {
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
        prs: [],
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
        traceId: "a".repeat(32),
        spanId: "b".repeat(16),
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
  const vm = buildDashboardViewModel(
    {
      status,
      bottlenecks,
      traces,
      mainRedDurationMs: 0,
      budget: {
        requestsSent: 10,
        notModifiedHits: 5,
        remaining: 4_500,
        limit: 5_000,
        resetAtIso: "2026-12-20T13:00:00Z",
        peakUtilizationRatio: 0.1,
      },
    },
    { generatedAt: observedAt },
  );

  const authCheck = vm.validationChecks.find((c) => c.id === "auth-token");
  assert.equal(authCheck?.status, "info");
  assert.equal(authCheck?.tone, "info");

  const rateCheck = vm.validationChecks.find((c) => c.id === "rate-limit");
  assert.match(rateCheck?.detailHtml ?? "", /<time datetime="2026-12-20T13:00:00Z"/u);

  const dodHtml = renderDodScorecardSection(vm.dodScorecard);
  assert.match(dodHtml, /data-section="dod-scorecard"/u);
  assert.match(dodHtml, /Pending: 0/u);
  assert.match(dodHtml, /bullet-meter/u);
  assert.match(dodHtml, />Pass<\/span>/u);
  assert.match(dodHtml, /id="dod-e2e-lead-time"/u);
  assert.doesNotMatch(dodHtml, /\bstyle=/iu);
  assert.doesNotMatch(dodHtml, /\u2014/u);

  const firstItem = vm.dodScorecard.items[0];
  assert.ok(firstItem);
  assert.match(renderDodBulletMeter(firstItem), /bullet-meter/u);
  const dodCardHtml = renderDodCard(firstItem, "/?view=delivery&tab=targets#dod-e2e-lead-time");
  assert.match(dodCardHtml, /^<a class="check-card dod-card"/u);
  assert.match(dodCardHtml, /class="dod-card-meta"/u);
  const dodArticleHtml = renderDodCard(firstItem);
  assert.match(dodArticleHtml, /^<article class="check-card dod-card" id="dod-e2e-lead-time"/u);

  const barsHtml = renderStagePipelineBars(vm.stages);
  assert.match(barsHtml, /<ol class="stage-bars"/u);
  assert.match(barsHtml, /<svg class="stage-bar-track"/u);
  assert.doesNotMatch(barsHtml, /\bstyle=/iu);

  const stageSvg = renderStagePipelineSvg(vm.stages);
  assert.doesNotMatch(stageSvg, /\bstyle=/iu);

  const sections = [
    renderPerfOffendersSection(vm.snapshot.bottlenecks),
    renderBottlenecksSection(vm.snapshot.bottlenecks),
    renderTracesSection(vm.snapshot.traces, "/api/state"),
    renderWorktreesSection(vm.snapshot.worktrees, "/api/state"),
  ];
  for (const html of sections) {
    assert.doesNotMatch(html, /role="region"/u);
    assert.doesNotMatch(html, /\bstyle=/iu);
    assert.doesNotMatch(html, /\u2014/u);
  }

  for (const kpi of vm.kpiCards) {
    assert.doesNotMatch(kpi.detail, /CacheRead|CacheCreate|\(ms\/s\/m\/h\)/u);
    assert.doesNotMatch(kpi.primaryValue, /offline \/ n\/a/u);
  }
});

test("a repository whose worktrees could not be read stays among the shown rows", () => {
  const row = {
    branch: "feat/x",
    headSha: "a".repeat(40),
    dirty: true,
    detached: false,
    locked: false,
    prunable: false,
    stale: false,
    reasons: ["uncommitted changes"],
  };
  const dirty = Array.from({ length: 60 }, (_, index) => ({ ...row, path: `/a/${index}` }));
  const unread = {
    ...row,
    path: "/z/unread",
    dirty: false,
    reasons: [`${WORKTREES_NOT_READ}: not a git repository`],
  };
  const html = renderWorktreesSection(
    {
      schemaVersion: 1,
      observedAt: "2026-12-05T12:00:00Z",
      readOnly: true,
      totalWorktrees: 61,
      dirtyCount: 60,
      staleCount: 0,
      lockedCount: 0,
      entries: [...dirty, unread],
    },
    null,
  );
  assert.match(html, /\/z\/unread/u);
});

test("UX polish: stage pipeline badge matches failure state, DoD details avoid duplicate target text, sparklines damp tiny deltas, and spend/hub headers stay consistent", () => {
  const barsHtml = renderStagePipelineBars([
    {
      id: "pr-pipeline",
      order: 4,
      label: "Pull request checks",
      workflowLane: "pull-request-review",
      spanCount: 18,
      successCount: 13,
      failureCount: 0,
      cancelledCount: 0,
      skipCount: 5,
      avgDurationMs: 120_000,
      p90DurationMs: 240_000,
      durationsMs: [100_000, 120_000],
      fleetSignal: "0 failed",
      tone: "warn",
    },
    {
      id: "intake",
      order: 1,
      label: "Issue intake",
      workflowLane: "work-triage",
      spanCount: 0,
      successCount: 0,
      failureCount: 0,
      cancelledCount: 0,
      skipCount: 0,
      avgDurationMs: null,
      p90DurationMs: null,
      durationsMs: [],
      fleetSignal: "Idle",
      tone: "neutral",
    },
    {
      id: "work",
      order: 3,
      label: "Work",
      workflowLane: "work-implementation",
      spanCount: 4,
      successCount: 2,
      failureCount: 2,
      cancelledCount: 0,
      skipCount: 0,
      avgDurationMs: 60_000,
      p90DurationMs: 90_000,
      durationsMs: [60_000],
      fleetSignal: "2 failed",
      tone: "danger",
    },
  ]);
  assert.match(barsHtml, /badge-ok">Healthy<\/span>/u);
  assert.doesNotMatch(barsHtml, /badge-warn">Healthy<\/span>/u);
  assert.match(barsHtml, /badge-neutral">Idle<\/span>/u);
  assert.match(barsHtml, /badge-danger">2 failed<\/span>/u);

  const narrowPctSpark = renderSparklineSvg([0.0714, 0.0712, 0.0708, 0.0704], {
    tone: "ok",
    ariaLabel: "PRs relative to limits trend",
    showMinMax: true,
    formatValue: (v: number) => `${Math.round(v * 100)}%`,
  });
  assert.match(narrowPctSpark, /min 7\.0%/u);
  assert.match(narrowPctSpark, /max 7\.1%/u);
  assert.doesNotMatch(narrowPctSpark, /min 7%.*max 7%/u);
  const polyMatch = /<polyline[^>]*points="([^"]+)"/u.exec(narrowPctSpark);
  assert.ok(polyMatch?.[1]);
  const ys = polyMatch[1].split(" ").map((pt) => Number(pt.split(",")[1]));
  assert.ok(
    Math.max(...ys) - Math.min(...ys) < 5,
    `expected damped sparkline amplitude, got ys=${ys.join(",")}`,
  );

  const flatSpark = renderSparklineSvg([0.07, 0.07, 0.07], {
    tone: "ok",
    ariaLabel: "Steady trend",
    showMinMax: true,
    formatValue: (v: number) => `${Math.round(v * 100)}%`,
  });
  assert.match(flatSpark, />7% steady<\/text>/u);

  const observedAt = "2026-12-21T09:00:00Z";
  const status = computeFleetStatus(
    [{ owner: "acme", repo: "alpha", observedAt, openReadyIssues: 0, prs: [] }],
    { observedAt },
  );
  const bottlenecks = analyzeBottlenecks({
    observedAt,
    events: [
      { kind: "e2e-lead-time", leadTimeMs: 1_800_000 },
      { kind: "merge-queue", evicted: false, residencyMs: 60_000 },
      { kind: "pr-merge", autonomous: true, reverted: false },
    ],
  });
  const vm = buildDashboardViewModel(
    { status, bottlenecks, mainRedDurationMs: 0 },
    { generatedAt: observedAt },
  );
  for (const item of vm.dodScorecard.items) {
    assert.doesNotMatch(item.detail, /\(target\b/iu, `${item.id} detail repeats target text`);
  }
  const needsHtml = renderNeedsYouView(vm, parseQuery(new URLSearchParams("view=needs-you")));
  assert.match(needsHtml, /Observed <time datetime="2026-12-21T09:00:00Z"/u);
  const spendViewHtml = renderHealthWasteView(vm, parseQuery(new URLSearchParams("view=spend")));
  assert.match(spendViewHtml, /Observed <time datetime="2026-12-21T09:00:00Z"/u);

  const spendHtml = renderSpendSummaryBento(
    {
      ...vm.spendBreakdown,
      totalCostUsd: 12.5,
      meteredCostUsd: 0,
      subscriptionIncludedCostUsd: 12.5,
      totalCacheCreationTokens: 420_000,
    },
    vm.wasteSummary,
  );
  assert.match(spendHtml, /Metered: \$0\.00/u);
  assert.match(spendHtml, /OAuth Subscription: \$12\.50/u);
  assert.match(
    spendHtml,
    /\$0\.00<\/span> metered · <span title="\$12\.50">\$12\.50<\/span> OAuth/u,
  );
  assert.doesNotMatch(spendHtml, /Metered vs OAuth Subscription[\s\S]{0,180}Cache write/u);
  assert.match(CARDS_CSS, /td\.num \.viz-inline \{ justify-content: flex-end; \}/u);
});

test("/report tables include accessible captions, narrow-viewport data-label attributes, and card-table CSS", () => {
  const observedAt = "2026-12-21T09:00:00Z";
  const status = computeFleetStatus(
    [
      {
        owner: "acme",
        repo: "alpha",
        observedAt,
        openReadyIssues: 1,
        activeWipSlots: 1,
        maxConcurrent: 4,
        prs: [],
      },
    ],
    { observedAt },
  );
  const bottlenecks = analyzeBottlenecks({
    observedAt,
    events: [
      {
        kind: "perf-check",
        repository: "acme/alpha",
        checkName: "build",
        durationMs: 90_000,
        budgetMs: 60_000,
      },
      {
        kind: "token-usage",
        repository: "acme/alpha",
        lane: "code-review",
        model: "claude-sonnet-4-6",
        credential: "oauth-primary",
        inputTokens: 1000,
        outputTokens: 200,
        costUsd: 0.05,
        outcome: "success",
      },
      {
        kind: "runner-billing",
        repository: "acme/alpha",
        runId: 501,
        runAttempt: 1,
        totalBillableMs: 180_000,
        byOs: { UBUNTU: 180_000 },
      },
    ],
  });
  const traces = queryTraces(
    [
      {
        kind: "lane-outcome",
        traceId: "a".repeat(32),
        spanId: "b".repeat(16),
        repository: "acme/alpha",
        lane: "code-review",
        stage: "code-review",
        outcome: "success",
        durationMs: 12_000,
        recordedAt: observedAt,
      },
    ],
    { observedAt },
  );
  const html = renderAutomationDashboardHtml(
    {
      status,
      bottlenecks,
      traces,
      repoConventions: [
        {
          repository: "acme/alpha",
          hasAutomationConfig: true,
          configValid: true,
          configError: null,
          enabledStages: ["intake", "work"],
          disabledStages: [],
          conwipEnabled: true,
          conwipLowWater: 1,
          conwipHighWater: 4,
          defaultAdapter: "claude",
          configuredReviewers: ["code-review:claude"],
          executionMode: "parallel",
        },
      ],
    },
    { generatedAt: observedAt, served: true },
  );
  const tables = html.match(/<table class="matrix">[\s\S]*?<\/table>/gu) ?? [];
  assert.ok(tables.length >= 8);
  for (const tbl of tables) {
    assert.match(tbl, /<caption class="sr-only">[^<]+<\/caption>/u);
  }
  const nonEmptyTds = [...html.matchAll(/<td\b([^>]*)>/gu)].filter(
    (m) => !(m[1] ?? "").includes("colspan="),
  );
  assert.ok(nonEmptyTds.length >= 20);
  for (const m of nonEmptyTds) {
    assert.match(m[1] ?? "", /data-label="[^"]+"/u, `missing data-label on <td${m[1] ?? ""}>`);
  }
  assert.match(REPORT_LAYER_CSS, /@container workspace \(max-width: 44rem\)/u);
  assert.match(
    REPORT_LAYER_CSS,
    /\.report-doc tr:last-child th\[scope="row"\]\s*\{[\s\S]*border-block-end:\s*var\(--border-w\) solid var\(--border\)/u,
  );
  assert.match(TABLES_CSS, /content: attr\(data-label\)/u);
  assert.match(TABLES_CSS, /\.matrix tbody td > \.cell-group \{ justify-content: flex-end; \}/u);
  assert.match(html, /data-label="Enabled Stages"><span class="cell-group">/u);
  const runnerCard =
    /<article class="check-card" data-spend-category="runner-minutes">([\s\S]*?)<\/article>/u.exec(
      html,
    );
  assert.ok(runnerCard, "expected runner-minutes spend card in /report");
  const runnerDirectDivs = [...(runnerCard[1] ?? "").matchAll(/<div\b/gu)];
  assert.equal(
    runnerDirectDivs.length,
    4,
    "runner-minutes card must have 4 child blocks to match .spend-category-grid 4-row subgrid",
  );
  assert.match(
    CARDS_CSS,
    /\.spend-category-grid\s*\{[\s\S]*minmax\(min\(100%, 13\.5rem\), 1fr\)/u,
    "4-card .spend-category-grid must fit 4 columns at 1280px desktop without orphan wrap",
  );
  assert.match(
    CARDS_CSS,
    /\.spend-category-grid:has\(> :nth-child\(4\)\)\s*\{\s*grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\);/u,
    "4-card .spend-category-grid must collapse cleanly to 2x2 at medium container widths",
  );
});

import assert from "node:assert/strict";
import test from "node:test";

import { analyzeBottlenecks } from "../bottlenecks/index.ts";
import { computeFleetStatus } from "../status/index.ts";
import { queryTraces } from "../trace/index.ts";
import {
  categoryLabel,
  configStatusLabel,
  eventTypeLabel,
  formatCompactUsd,
  formatGroupedInt,
  formatPaginationRange,
  formatUsd,
  pluralize,
  renderTimeTag,
  signalLabelDescription,
  statusBadgeLabel,
  toneLabel,
  workflowDescription,
} from "./copy-vocabulary.ts";
import { buildDashboardViewModel } from "./dashboard-model.ts";
import { renderDodBulletMeter } from "./dod-scorecard.ts";
import { formatCompactCount, formatDurationMs } from "./formatters.ts";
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

test("renderTimeTag formats ISO timestamps, handles empty/whitespace fallbacks, and escapes HTML", () => {
  assert.equal(renderTimeTag(null), "Not reported");
  assert.equal(renderTimeTag(undefined), "Not reported");
  assert.equal(renderTimeTag("   ", "Unavailable"), "Unavailable");
  assert.equal(renderTimeTag("", "<script>x</script>"), "&lt;script&gt;x&lt;/script&gt;");
  assert.equal(
    renderTimeTag("2026-12-20T12:34:56.789Z"),
    '<time datetime="2026-12-20T12:34:56.789Z" title="2026-12-20T12:34:56.789Z">2026-12-20 12:34:56 UTC</time>',
  );
  const escaped = renderTimeTag('2026-12-20T00:00:00Z" onclick="alert(1)');
  assert.ok(escaped.includes("&quot;"));
  assert.ok(!escaped.includes('" onclick="'));
});

test("pluralize, pagination range, and vocabulary labels map cleanly", () => {
  assert.equal(pluralize(1, "repository", "repositories"), "1 repository");
  assert.equal(pluralize(0, "repository", "repositories"), "0 repositories");
  assert.equal(pluralize(4, "run"), "4 runs");
  assert.equal(pluralize(-1, "item"), "-1 item");
  assert.equal(pluralize(Number.NaN, "check"), "0 checks");
  assert.equal(pluralize(Number.POSITIVE_INFINITY, "span"), "0 spans");
  assert.equal(formatGroupedInt(12_345), "12,345");
  assert.equal(formatPaginationRange(1, 24, 48), "1\u201324 of 48");
  assert.equal(formatPaginationRange(0, 0, 0), "0 of 0");
  assert.doesNotMatch(formatPaginationRange(1, 24, 48), /\u2014/u);

  assert.equal(categoryLabel("pr-blocker"), "Blocked PR");
  assert.equal(categoryLabel("ci-hold-churn"), "Repeated CI holds");
  assert.equal(categoryLabel("custom_new-metric"), "Custom new metric");
  assert.equal(categoryLabel("   "), "");

  assert.equal(eventTypeLabel("stage.completed"), "Stage completed");
  assert.equal(eventTypeLabel("custom.event_name"), "Custom event name");

  assert.equal(
    workflowDescription(".github/workflows/on-pull-request-review.yml"),
    "Run pull request checks, review gates, and verdict synthesis.",
  );
  assert.equal(
    workflowDescription("custom-job.yml"),
    "Dispatch custom-job.yml via GitHub Actions.",
  );
  assert.equal(workflowDescription("  "), "Dispatch workflow via GitHub Actions.");

  assert.match(signalLabelDescription("owner-approved"), /owner approval/iu);
  assert.equal(signalLabelDescription("custom-label"), "Apply or remove label custom-label.");
  assert.equal(toneLabel("danger"), "Action needed");
  assert.equal(toneLabel("info"), "Info");
  assert.equal(statusBadgeLabel("pass"), "Pass");
  assert.equal(statusBadgeLabel("pending"), "Pending");
  assert.equal(statusBadgeLabel("info"), "Info");
  assert.deepEqual(configStatusLabel(false, false), { label: "Missing", tone: "neutral" });
  assert.deepEqual(configStatusLabel(true, true), { label: "Valid", tone: "ok" });
  assert.deepEqual(configStatusLabel(true, false), { label: "Invalid", tone: "warn" });
});

test("formatCompactCount, formatDurationMs, formatUsd, and formatCompactUsd handle extreme magnitudes", () => {
  assert.equal(formatCompactCount(0), "0");
  assert.equal(formatCompactCount(-0), "0");
  assert.equal(formatCompactCount(999), "999");
  assert.equal(formatCompactCount(1_000), "1.0k");
  assert.equal(formatCompactCount(999_999), "1.00M");
  assert.equal(formatCompactCount(999_950), "1.00M");
  assert.equal(formatCompactCount(1_500_000_000), "1.50B");
  assert.equal(formatCompactCount(999_995_000), "1.00B");
  assert.equal(formatCompactCount(2_500_000_000_000), "2.50T");
  assert.equal(formatCompactCount(999_995_000_000), "1.00T");
  assert.equal(formatCompactCount(-1_500), "-1.5k");
  assert.equal(formatCompactCount(-999_999), "-1.00M");
  assert.equal(formatCompactCount(Number.NaN), "0");

  assert.equal(formatDurationMs(-500), "0ms");
  assert.equal(formatDurationMs(0), "0ms");
  assert.equal(formatDurationMs(450), "450ms");
  assert.equal(formatDurationMs(1_500), "1.5s");
  assert.equal(formatDurationMs(90_000), "1.5m");
  assert.equal(formatDurationMs(7_200_000), "2.0h");
  assert.equal(formatDurationMs(3 * 86_400_000), "3.0d");
  assert.equal(formatDurationMs(365 * 86_400_000), "1.0y");
  assert.equal(formatDurationMs(730 * 86_400_000), "2.0y");
  assert.equal(formatDurationMs(null), "n/a");

  assert.equal(formatUsd(0), "$0.00");
  assert.equal(formatUsd(-5), "$0.00");
  assert.equal(formatUsd(Number.NaN), "$0.00");
  assert.equal(formatUsd(0.004), "<$0.01");
  assert.equal(formatUsd(0.01), "$0.01");
  assert.equal(formatUsd(12.345), "$12.35");

  assert.equal(formatCompactUsd(0), "$0.00");
  assert.equal(formatCompactUsd(9_999.99), "$9,999.99");
  assert.equal(formatCompactUsd(10_000), "$10.0k");
  assert.equal(formatCompactUsd(12_345_678.9), "$12.3M");
  assert.equal(formatCompactUsd(1_500_000_000), "$1.5B");
  assert.equal(formatCompactUsd(2_500_000_000_000), "$2.5T");
  assert.equal(formatCompactUsd(-42), "$0.00");
});

test("icons.ts renders normalized 24x24 keyline SVGs with active accents and zero inline styles", () => {
  const allIcons: readonly IconName[] = [
    "overview",
    "pulls",
    "repositories",
    "live",
    "delivery",
    "spend",
    "diagnostics",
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
  const activeOverview = renderIcon("overview", { active: true });
  const idleOverview = renderIcon("overview", { active: false });
  assert.notEqual(activeOverview, idleOverview);
  assert.match(activeOverview, /fill-opacity=/u);
});

test("ui-primitives.ts renders WAI-ARIA sub-tabs, badges, switches, section headers, and SSOT HUB_LABELS", () => {
  assert.equal(HUB_LABELS, REGISTRY_HUB_LABELS);
  for (const hub of HUB_REGISTRY) {
    assert.equal(hub.label, HUB_LABELS[hub.id]);
    assert.equal(hub.iconSvgPath, getIconInnerSvg(hub.id));
  }

  const q = parseQuery(new URLSearchParams("view=pulls&tab=alerts"));
  const tabsHtml = renderSubTabs("pulls", "alerts", q, { pulls: 12, alerts: 3 });
  assert.match(tabsHtml, /^<nav class="tabs" aria-label="Section views">/u);
  assert.match(tabsHtml, /aria-current="page"/u);
  assert.match(tabsHtml, /<span class="tab-count">12<\/span>/u);
  assert.doesNotMatch(tabsHtml, /role="tablist"/u);
  assert.doesNotMatch(tabsHtml, /role="tab"/u);
  assert.equal(renderSubTabs("overview", "", q), "");

  assert.equal(renderBadge("Info", "info"), '<span class="badge badge-info">Info</span>');
  assert.equal(renderBadge("Pass", "ok"), '<span class="badge badge-ok">Pass</span>');

  const sw = renderSwitch({
    id: "live-all",
    label: "Show all repositories",
    checked: true,
    dataAttrs: { "live-all-repos": "", "widget-toggle": "alerts" },
  });
  assert.match(sw, /role="switch"/u);
  assert.match(sw, /aria-checked="true"/u);
  assert.match(sw, /data-live-all-repos\b/u);
  assert.match(sw, /data-widget-toggle="alerts"/u);

  const header = renderSectionHeader(
    "Delivery",
    "Exit targets",
    renderBadge("Pass", "ok"),
    "del-h",
  );
  assert.match(header, /<h2 id="del-h">Delivery<\/h2>/u);
  assert.match(header, /<p class="muted">Exit targets<\/p>/u);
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

  const meter = renderMeterBarSvg(0.65, { tone: "info", ariaLabel: "Coverage" });
  assert.match(meter, /<clipPath id="meter-clip-/u);
  assert.match(meter, /clip-path="url\(#meter-clip-/u);
  assert.doesNotMatch(meter, /\bstyle=/iu);

  const stackedA = renderStackedBarSvg(
    [
      { label: "Ready", value: 3, tone: "ok" },
      { label: "Blocked", value: 1, tone: "danger" },
    ],
    { ariaLabel: "Long shared prefix for stacked bar chart alpha" },
  );
  const stackedB = renderStackedBarSvg(
    [
      { label: "Ready", value: 3, tone: "ok" },
      { label: "Blocked", value: 1, tone: "danger" },
    ],
    { ariaLabel: "Long shared prefix for stacked bar chart beta" },
  );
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
  assert.doesNotMatch(dodHtml, /\bstyle=/iu);
  assert.doesNotMatch(dodHtml, /\u2014/u);

  const firstItem = vm.dodScorecard.items[0];
  assert.ok(firstItem);
  assert.match(renderDodBulletMeter(firstItem), /bullet-meter/u);
  const dodCardHtml = renderDodCard(firstItem, "/?view=delivery");
  assert.match(dodCardHtml, /^<a class="check-card dod-card"/u);
  assert.match(dodCardHtml, /class="dod-card-meta"/u);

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

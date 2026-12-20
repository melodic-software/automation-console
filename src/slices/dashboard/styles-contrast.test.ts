import assert from "node:assert/strict";
import { test } from "node:test";

import {
  categoryLabel,
  configStatusLabel,
  eventTypeLabel,
  formatGroupedInt,
  formatUsd,
  pluralize,
  renderTimeTag,
  signalLabelDescription,
  toneLabel,
  workflowDescription,
} from "./copy-vocabulary.ts";
import type { StageMetricsSummary } from "./stage-taxonomy.ts";
import {
  ACCENT_IDS,
  ACCENT_TOKENS,
  buildMonitorStylesheet,
  buildStandaloneReportStylesheet,
  SIGNAL_HEX_PALETTES,
  SURFACE_HEX_PALETTES,
} from "./styles/index.ts";
import {
  renderMeterBarSvg,
  renderSparklineSvg,
  renderStackedBarSvg,
  renderStagePipelineBars,
  renderStagePipelineSvg,
} from "./svg-charts.ts";

function parseHex(hex: string): readonly [number, number, number] {
  const clean = hex.replace(/^#/u, "");
  assert.equal(clean.length, 6, `Expected 6-digit hex color, got ${hex}`);
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function relativeLuminance(hex: string): number {
  const channels = parseHex(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const [r = 0, g = 0, b = 0] = channels;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function assertContrast(label: string, fg: string, bg: string, minRatio: number): void {
  const actual = contrastRatio(fg, bg);
  assert.ok(
    actual >= minRatio,
    `${label}: ${fg} on ${bg} measured ${actual.toFixed(2)}:1 (requires >= ${minRatio}:1)`,
  );
}

function verifySurfaceContrast(mode: "dark" | "light"): void {
  const surface = SURFACE_HEX_PALETTES[mode];
  const backgrounds = [
    ["bg", surface.bg],
    ["surface", surface.surface],
    ["surfaceElevated", surface.surfaceElevated],
  ] as const;

  for (const [textName, fg] of [
    ["textPrimary", surface.textPrimary],
    ["textSecondary", surface.textSecondary],
    ["textMuted", surface.textMuted],
  ] as const) {
    for (const [bgName, bg] of backgrounds) {
      assertContrast(`${mode} ${textName} on ${bgName}`, fg, bg, 4.5);
    }
  }
  for (const [bgName, bg] of backgrounds) {
    assertContrast(`${mode} interactive --edge on ${bgName}`, surface.edge, bg, 3.0);
  }
}

function verifyAccentContrast(mode: "dark" | "light"): void {
  const surface = SURFACE_HEX_PALETTES[mode];
  const backgrounds = [
    ["bg", surface.bg],
    ["surface", surface.surface],
    ["surfaceElevated", surface.surfaceElevated],
  ] as const;

  for (const accent of ACCENT_TOKENS) {
    const accentFg = mode === "dark" ? accent.darkFallbackHex : accent.lightFallbackHex;
    const accentHover = mode === "dark" ? accent.darkHoverHex : accent.lightHoverHex;
    const ink = mode === "dark" ? accent.darkInkHex : accent.lightInkHex;

    for (const [bgName, bg] of backgrounds) {
      assertContrast(`${mode}/${accent.accent} accent on ${bgName}`, accentFg, bg, 4.5);
      assertContrast(`${mode}/${accent.accent} focus ring on ${bgName}`, accentFg, bg, 3.0);
    }
    assertContrast(`${mode}/${accent.accent} button ink on accent`, ink, accentFg, 4.5);
    assertContrast(`${mode}/${accent.accent} button ink on accentHover`, ink, accentHover, 4.5);
  }
}

function verifySignalContrast(mode: "dark" | "light", signalMode: "semantic" | "monochrome"): void {
  const surface = SURFACE_HEX_PALETTES[mode];
  const sig = SIGNAL_HEX_PALETTES[signalMode][mode];
  const backgrounds = [
    ["bg", surface.bg],
    ["surface", surface.surface],
    ["surfaceElevated", surface.surfaceElevated],
  ] as const;
  const tonePairs = [
    ["ok", sig.ok, sig.okBg],
    ["warn", sig.warn, sig.warnBg],
    ["danger", sig.danger, sig.dangerBg],
    ["neutral", sig.neutral, sig.neutralBg],
  ] as const;

  for (const [toneName, fg, badgeBg] of tonePairs) {
    for (const [bgName, bg] of backgrounds) {
      assertContrast(`${mode}/${signalMode} ${toneName} on ${bgName}`, fg, bg, 4.5);
    }
    assertContrast(`${mode}/${signalMode} ${toneName} on badgeBg`, fg, badgeBg, 4.5);
    assertContrast(
      `${mode}/${signalMode} ${toneName} meter fill on surfaceTrack`,
      fg,
      surface.surfaceTrack,
      3.0,
    );
  }
}

test("WCAG 2.1 AA contrast across all 2 themes x 5 accents x 2 signal modes and standalone report", () => {
  assert.deepEqual([...ACCENT_IDS], ["emerald", "cyan", "violet", "amber", "slate"]);
  for (const mode of ["dark", "light"] as const) {
    verifySurfaceContrast(mode);
    verifyAccentContrast(mode);
    verifySignalContrast(mode, "semantic");
    verifySignalContrast(mode, "monochrome");
  }
});

test("Monitor and standalone stylesheets enforce required @layer, @container, a11y, and polish invariants", () => {
  const monitorCss = buildMonitorStylesheet();
  const reportCss = buildStandaloneReportStylesheet();

  for (const [name, css] of [
    ["monitor", monitorCss],
    ["standalone-report", reportCss],
  ] as const) {
    assert.match(css, /@layer tokens, base, shell, components, overlays, report;/u, name);
    assert.match(css, /@container workspace/u, name);
    assert.match(css, /@media \(forced-colors: active\)/u, name);
    assert.match(css, /\.badge\.badge-ok::before.*border-color: CanvasText/u, name);
    assert.match(css, /@media \(prefers-reduced-motion: reduce\)/u, name);
    assert.match(css, /@media print/u, name);
    assert.match(css, /@supports not \(color: oklch\(/u, name);
    assert.doesNotMatch(css, /@supports not \(color: light-dark\(/u, name);
    assert.match(
      css,
      /@supports \(color: oklch\([\s\S]*?@media \(prefers-color-scheme: light\)\s*\{\s*:root\[data-theme="auto"\]\s*\{[\s\S]*?--bg-glow:[\s\S]*?--accent-soft:[\s\S]*?--accent-ring:/u,
      `${name} must mirror light oklch glow/accent tokens for data-theme="auto"`,
    );
    assert.match(
      css,
      /@supports not \(color: oklch\([\s\S]*?@media \(prefers-color-scheme: light\)\s*\{\s*:root\[data-theme="auto"\]\s*\{[\s\S]*?--accent-soft:/u,
      `${name} must mirror light fallback tokens for data-theme="auto"`,
    );
    assert.match(css, /@media \(pointer: coarse\)/u, name);
    assert.match(css, /min-height: 2\.75rem/u, name);
    assert.match(css, /\.menu-toggle, \.rail-close, \.rail-backdrop \{ display: none; \}/u, name);
    assert.match(css, /\.cards-grid-6 \{ display: grid; grid-template-columns: repeat\(3/u, name);
    assert.match(css, /\.hil-row select \{[^}]*text-overflow: ellipsis/u, name);
    assert.doesNotMatch(
      css,
      /font-size:\s*0(?:px|rem|em)?(?=[;}\s])/u,
      `${name} must never hide labels via font-size: 0`,
    );
    assert.doesNotMatch(css, /\u2014/u, `${name} must contain zero em-dashes`);
  }

  assert.match(monitorCss, /\.popover\[hidden\].*display: none !important/u);
  assert.match(monitorCss, /\.drawer-meta-item/u);
  assert.match(monitorCss, /\.spend-category-grid\s*\{/u);
  assert.match(reportCss, /\.checks-grid, \.spend-waste-grid/u);
  assert.match(reportCss, /\.report-doc \.table-wrap/u);
  assert.match(reportCss, /minmax\(min\(100%/u);
});

test("copy-vocabulary produces human labels with zero raw enums, zero em-dashes, and clean plurals", () => {
  assert.equal(toneLabel("ok"), "Healthy");
  assert.equal(toneLabel("warn"), "Watch");
  assert.equal(toneLabel("danger"), "Action needed");
  assert.equal(toneLabel("neutral"), "No data");
  assert.equal(categoryLabel("pr-blocker"), "Blocked PR");
  assert.equal(categoryLabel("evals"), "Evals");
  assert.deepEqual(configStatusLabel(true, true), { label: "Valid", tone: "ok" });
  assert.deepEqual(configStatusLabel(true, false), { label: "Invalid", tone: "warn" });
  assert.deepEqual(configStatusLabel(false, false), { label: "Missing", tone: "neutral" });
  assert.equal(eventTypeLabel("human.action_required"), "Human action required");
  assert.match(workflowDescription("on-pull-request-review.yml"), /pull request checks/iu);
  assert.match(signalLabelDescription("owner-approved"), /owner approval/iu);
  assert.equal(pluralize(1, "repository", "repositories"), "1 repository");
  assert.equal(pluralize(18, "repository", "repositories"), "18 repositories");
  assert.equal(formatUsd(0), "$0.00");
  assert.equal(formatUsd(0.002), "<$0.01");
  assert.equal(formatUsd(1234.5), "$1,234.50");
  assert.equal(formatGroupedInt(48200), "48,200");
  assert.equal(
    renderTimeTag("2026-12-20T18:14:22.000Z"),
    '<time datetime="2026-12-20T18:14:22.000Z" title="2026-12-20T18:14:22.000Z">2026-12-20 18:14:22 UTC</time>',
  );
  assert.equal(renderTimeTag(null), "Not reported");
});

test("accessible SVG and HTML/CSS charts emit quantitative aria-labels, role=meter, patterns, and human labels", () => {
  const emptySpark = renderSparklineSvg([10], { ariaLabel: "Lead time trend" });
  assert.match(emptySpark, /aria-label="Lead time trend: insufficient data"/u);
  assert.match(emptySpark, /stroke="var\(--edge\)"/u);

  const spark = renderSparklineSvg([10, 25, 15], { ariaLabel: "Lead time trend", tone: "ok" });
  assert.match(spark, /aria-label="Lead time trend: 3 samples, min 10, max 25, latest 15"/u);

  const meter = renderMeterBarSvg(0.75, { ariaLabel: "WIP utilization", tone: "warn" });
  assert.match(meter, /role="meter"/u);
  assert.match(meter, /aria-valuenow="75"/u);
  assert.match(meter, /aria-valuetext="75%"/u);
  assert.match(meter, /stroke="var\(--edge\)"/u);

  const stacked = renderStackedBarSvg(
    [
      { label: "Ready", value: 4, tone: "ok" },
      { label: "Waiting", value: 2, tone: "warn" },
      { label: "Blocked", value: 3, tone: "danger" },
    ],
    { ariaLabel: "Open PRs distribution" },
  );
  assert.match(stacked, /aria-label="Open PRs distribution: Ready 4, Waiting 2, Blocked 3"/u);
  assert.match(stacked, /<pattern id="pat-warn-/u);
  assert.match(stacked, /<pattern id="pat-danger-/u);

  const stages: readonly StageMetricsSummary[] = [
    {
      id: "pr-pipeline",
      workflowLane: "pull-request-review",
      label: "Pull request checks",
      order: 4,
      spanCount: 42,
      successCount: 38,
      failureCount: 4,
      cancelledCount: 0,
      skipCount: 0,
      avgDurationMs: 120_000,
      p90DurationMs: 240_000,
      durationsMs: [120_000, 240_000],
      fleetSignal: "12 open PRs",
      tone: "warn",
    },
  ];
  const bars = renderStagePipelineBars(stages);
  assert.match(bars, /<ol class="stage-bars"/u);
  assert.match(bars, /Pull request checks/u);
  assert.match(bars, /role="meter"/u);
  assert.match(bars, /p90 4\.0m/u);

  const svg = renderStagePipelineSvg(stages);
  assert.match(svg, /<svg class="stage-chart"/u);
  assert.match(svg, /Pull request checks/u);
  assert.match(svg, /aria-label="Automation spans by stage: Pull request checks 42"/u);
});

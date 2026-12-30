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
  buildDtcgTokenManifest,
  buildMonitorStylesheet,
  buildStandaloneReportStylesheet,
  HIGH_CONTRAST_HEX_PALETTES,
  SIGNAL_HEX_PALETTES,
  STYLE_LAYERS,
  SURFACE_ALIAS_PAIRS,
  SURFACE_HEX_PALETTES,
} from "./styles/index.ts";
import type { DtcgToken, DtcgTokenGroup } from "./styles/primitives.ts";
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

function srgbChannelToLinear(c255: number): number {
  const c = c255 / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function hexToLinearSrgb(hex: string): readonly [number, number, number] {
  const [r, g, b] = parseHex(hex);
  return [srgbChannelToLinear(r), srgbChannelToLinear(g), srgbChannelToLinear(b)];
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToLinearSrgb(hex);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

const APCA_BLK_CLAMP = 1414 / 1000;

function apcaLuminance(hex: string): number {
  const [r, g, b] = parseHex(hex);
  const y =
    0.2126729 * (r / 255) ** 2.4 + 0.7151522 * (g / 255) ** 2.4 + 0.072175 * (b / 255) ** 2.4;
  return y > 0.022 ? y : y + (0.022 - y) ** APCA_BLK_CLAMP;
}

function apcaLc(textHex: string, bgHex: string): number {
  const yTxt = apcaLuminance(textHex);
  const yBg = apcaLuminance(bgHex);
  if (Math.abs(yBg - yTxt) < 0.0005) return 0;
  if (yBg > yTxt) {
    const sapc = (yBg ** 0.56 - yTxt ** 0.57) * 1.14;
    return sapc < 0.1 ? 0 : (sapc - 0.027) * 100;
  }
  const sapc = (yBg ** 0.65 - yTxt ** 0.62) * 1.14;
  return sapc > -0.1 ? 0 : (sapc + 0.027) * 100;
}

function parseOklch(expr: string): readonly [number, number, number] {
  const match = /^oklch\(\s*([\d.]+)%\s+([\d.]+)\s+([\d.]+)\s*\)$/u.exec(expr);
  assert.ok(match, `Invalid oklch() expression: ${expr}`);
  return [Number(match[1]) / 100, Number(match[2]), Number(match[3])];
}

function oklchToLinearSrgb(l: number, c: number, hDeg: number): readonly [number, number, number] {
  const h = (hDeg * Math.PI) / 180;
  const a = c * Math.cos(h);
  const b = c * Math.sin(h);
  const lPrime = l + 0.3963377774 * a + 0.2158037573 * b;
  const mPrime = l - 0.1055613458 * a - 0.0638541728 * b;
  const sPrime = l - 0.0894841775 * a - 1.291485548 * b;
  const l3 = lPrime ** 3;
  const m3 = mPrime ** 3;
  const s3 = sPrime ** 3;
  return [
    4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3,
    -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3,
    -0.0041960863 * l3 - 0.7034186147 * m3 + 1.707614701 * s3,
  ];
}

function hexToOklab(hex: string): readonly [number, number, number] {
  const [r, g, b] = hexToLinearSrgb(hex);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function assertInSrgbOklch(label: string, oklchExpr: string, fallbackHex: string): void {
  const [l, c, hDeg] = parseOklch(oklchExpr);
  const [r, g, b] = oklchToLinearSrgb(l, c, hDeg);
  const eps = 0.0005;
  assert.ok(
    r >= -eps && r <= 1 + eps && g >= -eps && g <= 1 + eps && b >= -eps && b <= 1 + eps,
    `${label}: ${oklchExpr} clips outside sRGB gamut (${r.toFixed(4)}, ${g.toFixed(4)}, ${b.toFixed(4)})`,
  );
  const [l2, a2, b2] = hexToOklab(fallbackHex);
  const h = (hDeg * Math.PI) / 180;
  const dE = Math.hypot(l - l2, c * Math.cos(h) - a2, c * Math.sin(h) - b2);
  assert.ok(
    dE <= 0.01,
    `${label}: ${oklchExpr} diverges from ${fallbackHex} by dE_OK=${dE.toFixed(4)} (> 0.01)`,
  );
}

function assertContrast(label: string, fg: string, bg: string, minRatio: number): void {
  const actual = contrastRatio(fg, bg);
  assert.ok(
    actual >= minRatio,
    `${label}: ${fg} on ${bg} measured ${actual.toFixed(2)}:1 (requires >= ${minRatio}:1)`,
  );
}

function assertApca(label: string, fg: string, bg: string, minAbsLc: number): void {
  const actual = Math.abs(apcaLc(fg, bg));
  assert.ok(
    actual >= minAbsLc,
    `${label}: ${fg} on ${bg} measured |Lc|=${actual.toFixed(1)} (requires >= ${minAbsLc})`,
  );
}

function modeBackgrounds(mode: "dark" | "light"): readonly (readonly [string, string])[] {
  const s = SURFACE_HEX_PALETTES[mode];
  return [
    ["bg", s.bg],
    ["surface", s.surface],
    ["surfaceElevated", s.surfaceElevated],
  ];
}

function verifySurfaceContrast(mode: "dark" | "light"): void {
  const s = SURFACE_HEX_PALETTES[mode];
  const hc = HIGH_CONTRAST_HEX_PALETTES[mode];
  const allSurfaces = [
    ...modeBackgrounds(mode),
    ["surfaceHover", s.surfaceHover],
    ["surfaceTrack", s.surfaceTrack],
  ] as const;

  for (const [bgName, bg] of modeBackgrounds(mode)) {
    assertContrast(`${mode} textPrimary on ${bgName}`, s.textPrimary, bg, 4.5);
    assertApca(`${mode} textPrimary on ${bgName}`, s.textPrimary, bg, 90);
    assertContrast(`${mode} textSecondary on ${bgName}`, s.textSecondary, bg, 4.5);
    assertApca(`${mode} textSecondary on ${bgName}`, s.textSecondary, bg, 75);
    assertContrast(`${mode} interactive --edge on ${bgName}`, s.edge, bg, 3.0);
    assertApca(`${mode} high-contrast textPrimary on ${bgName}`, hc.textPrimary, bg, 90);
    assertApca(`${mode} high-contrast textMuted on ${bgName}`, hc.textMuted, bg, 75);
  }
  for (const [bgName, bg] of allSurfaces) {
    assertContrast(`${mode} textMuted on ${bgName}`, s.textMuted, bg, 4.5);
    assertApca(`${mode} textMuted on ${bgName}`, s.textMuted, bg, 62);
  }
}

function verifyAccentContrast(mode: "dark" | "light"): void {
  const backgrounds = modeBackgrounds(mode);
  for (const accent of ACCENT_TOKENS) {
    const fg = mode === "dark" ? accent.darkFallbackHex : accent.lightFallbackHex;
    const hover = mode === "dark" ? accent.darkHoverHex : accent.lightHoverHex;
    const ink = mode === "dark" ? accent.darkInkHex : accent.lightInkHex;
    const oklch = mode === "dark" ? accent.darkOklch : accent.lightOklch;
    const hoverOklch = mode === "dark" ? accent.darkHoverOklch : accent.lightHoverOklch;

    assertInSrgbOklch(`${mode}/${accent.accent} base`, oklch, fg);
    assertInSrgbOklch(`${mode}/${accent.accent} hover`, hoverOklch, hover);
    assert.ok(accent.p3LightOklch && accent.p3DarkOklch, `${accent.accent} missing P3 boost`);

    for (const [bgName, bg] of backgrounds) {
      assertContrast(`${mode}/${accent.accent} accent on ${bgName}`, fg, bg, 4.5);
      assertApca(`${mode}/${accent.accent} accent on ${bgName}`, fg, bg, 72);
    }
    assertContrast(`${mode}/${accent.accent} ink on accent`, ink, fg, 4.5);
    assertContrast(`${mode}/${accent.accent} ink on accentHover`, ink, hover, 4.5);
    assertApca(`${mode}/${accent.accent} ink on accent`, ink, fg, 72);
  }
}

function verifySignalContrast(mode: "dark" | "light", signalMode: "semantic" | "monochrome"): void {
  const s = SURFACE_HEX_PALETTES[mode];
  const sig = SIGNAL_HEX_PALETTES[signalMode][mode];
  const backgrounds = modeBackgrounds(mode);
  const minLc = signalMode === "semantic" ? 72 : 62;
  const tonePairs = [
    ["ok", sig.ok, sig.okBg],
    ["warn", sig.warn, sig.warnBg],
    ["danger", sig.danger, sig.dangerBg],
    ["info", sig.info, sig.infoBg],
    ["neutral", sig.neutral, sig.neutralBg],
  ] as const;

  for (const [toneName, fg, badgeBg] of tonePairs) {
    for (const [bgName, bg] of backgrounds) {
      assertContrast(`${mode}/${signalMode} ${toneName} on ${bgName}`, fg, bg, 4.5);
      assertApca(`${mode}/${signalMode} ${toneName} on ${bgName}`, fg, bg, minLc);
    }
    assertContrast(`${mode}/${signalMode} ${toneName} on badgeBg`, fg, badgeBg, 4.5);
    assertApca(`${mode}/${signalMode} ${toneName} on badgeBg`, fg, badgeBg, minLc);
    assertContrast(`${mode}/${signalMode} ${toneName} on surfaceTrack`, fg, s.surfaceTrack, 3.0);
  }
}

function isDtcgLeaf(node: DtcgToken | DtcgTokenGroup): node is DtcgToken {
  return "$value" in node && "$type" in node && "$description" in node;
}

function countDtcgLeaves(group: DtcgTokenGroup, trail = ""): number {
  let count = 0;
  for (const [key, entry] of Object.entries(group)) {
    const loc = trail ? `${trail}.${key}` : key;
    if (isDtcgLeaf(entry)) {
      assert.ok(entry.$type.length > 0, `Empty $type at ${loc}`);
      assert.ok(entry.$description.length > 0, `Empty $description at ${loc}`);
      count += 1;
    } else {
      count += countDtcgLeaves(entry, loc);
    }
  }
  return count;
}

function stripPrintBlocks(css: string): string {
  const markerRe = /@media\s+print\s*\{/gu;
  let result = "";
  let cursor = 0;
  for (;;) {
    markerRe.lastIndex = cursor;
    const match = markerRe.exec(css);
    if (!match) {
      result += css.slice(cursor);
      break;
    }
    result += css.slice(cursor, match.index);
    let idx = match.index + match[0].length;
    let depth = 1;
    while (idx < css.length && depth > 0) {
      const ch = css[idx];
      if (ch === "{") depth += 1;
      else if (ch === "}") depth -= 1;
      idx += 1;
    }
    cursor = idx;
  }
  return result;
}

function extractPrimitiveMap(tokensCss: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const match of tokensCss.matchAll(/(--p-[a-z0-9-]+)\s*:\s*([^;}\n]+)/gu)) {
    const key = match[1];
    const value = match[2]?.trim();
    if (key && value) map.set(key, value);
  }
  return map;
}

test("Dual WCAG 2.1 AA + APCA-W3 (0.0.98G-4g) + in-sRGB OKLCH across all 5 accents x 2 themes x 2 signal modes x high contrast", () => {
  assert.deepEqual([...ACCENT_IDS], ["emerald", "cyan", "violet", "amber", "slate"]);
  for (const mode of ["dark", "light"] as const) {
    verifySurfaceContrast(mode);
    verifyAccentContrast(mode);
    verifySignalContrast(mode, "semantic");
    verifySignalContrast(mode, "monochrome");
  }
});

test("SURFACE_ALIAS_PAIRS resolve every surface token to its exact SURFACE_HEX_PALETTES value and stripPrintBlocks preserves trailing CSS", () => {
  const primitives = extractPrimitiveMap(STYLE_LAYERS.tokens);
  const surfaceKeys = [
    ["--bg", "bg"],
    ["--surface", "surface"],
    ["--surface-elevated", "surfaceElevated"],
    ["--surface-hover", "surfaceHover"],
    ["--surface-track", "surfaceTrack"],
    ["--border", "border"],
    ["--edge", "edge"],
    ["--text-primary", "textPrimary"],
    ["--text-secondary", "textSecondary"],
    ["--text-muted", "textMuted"],
  ] as const;

  for (const mode of ["dark", "light"] as const) {
    const aliasMap = new Map(SURFACE_ALIAS_PAIRS[mode]);
    const palette = SURFACE_HEX_PALETTES[mode];
    for (const [cssVar, paletteKey] of surfaceKeys) {
      const aliasExpr = aliasMap.get(cssVar);
      assert.ok(aliasExpr, `Missing ${mode} SURFACE_ALIAS_PAIRS entry for ${cssVar}`);
      const ref = /^var\((--p-[a-z0-9-]+)\)$/u.exec(aliasExpr);
      assert.ok(ref?.[1], `${mode} ${cssVar} must reference a --p-* primitive, got ${aliasExpr}`);
      assert.equal(
        primitives.get(ref[1]),
        palette[paletteKey],
        `${mode} ${cssVar} (${ref[1]}) must resolve to SURFACE_HEX_PALETTES.${mode}.${paletteKey}`,
      );
    }
  }

  const lightBorderRef = new Map(SURFACE_ALIAS_PAIRS.light).get("--border");
  const darkTextSecRef = new Map(SURFACE_ALIAS_PAIRS.dark).get("--text-secondary");
  assert.notEqual(
    lightBorderRef,
    darkTextSecRef,
    "light --border must use its own primitive rather than reusing dark --text-secondary",
  );

  const sample =
    ".a { color: red; } @media print { body { color: #ffffff; } } .after { color: #123456; }";
  const stripped = stripPrintBlocks(sample);
  assert.doesNotMatch(stripped, /#ffffff/u);
  assert.match(stripped, /\.after \{ color: #123456; \}/u);
});

test("W3C DTCG 3-tier token manifest exposes primitive, semantic, and component descriptors", () => {
  const manifest = buildDtcgTokenManifest();
  assert.ok("primitive" in manifest && "semantic" in manifest && "component" in manifest);
  const totalLeaves = countDtcgLeaves(manifest);
  assert.ok(totalLeaves >= 60, `Expected >= 60 DTCG leaf tokens, got ${totalLeaves}`);
});

function collectDeclaredCssTokens(): ReadonlySet<string> {
  const tokens = new Set<string>();
  for (const css of Object.values(STYLE_LAYERS)) {
    for (const m of css.matchAll(/(--[a-z0-9-]+)\s*:/gu)) {
      if (m[1]) tokens.add(m[1]);
    }
  }
  return tokens;
}

test("Strict token consumption boundary: zero --p-*, raw hex/rgba, magic z-index, fractional weights, or fixed bg attachment outside tokens", () => {
  const nonTokenLayers = [
    ["shell", STYLE_LAYERS.shell],
    ["monitorGrain", STYLE_LAYERS.monitorGrain],
    ["components", STYLE_LAYERS.components],
    ["entityInspector", STYLE_LAYERS.entityInspector],
    ["cards", STYLE_LAYERS.cards],
    ["tables", STYLE_LAYERS.tables],
    ["terminal", STYLE_LAYERS.terminal],
    ["overlays", STYLE_LAYERS.overlays],
    ["report", STYLE_LAYERS.report],
    ["overrides", STYLE_LAYERS.overrides],
  ] as const;

  const declaredTokens = collectDeclaredCssTokens();

  for (const [name, rawCss] of nonTokenLayers) {
    const css = name === "overrides" ? stripPrintBlocks(rawCss) : rawCss;
    assert.doesNotMatch(css, /--p-[a-z0-9-]+/u, `${name} must not consume --p-* primitives`);
    assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/u, `${name} must not embed raw hex colors`);
    assert.doesNotMatch(css, /\b(?:rgba?|hsla?)\s*\(/iu, `${name} must not embed raw rgb/rgba/hsl`);
    for (const match of css.matchAll(/var\(\s*(--[a-z0-9-]+)\s*[,)]/gu)) {
      const token = match[1] ?? "";
      assert.ok(declaredTokens.has(token), `${name} references undefined CSS token ${token}`);
    }
    for (const match of css.matchAll(/z-index\s*:\s*([^;}\n]+)/gu)) {
      const value = (match[1] ?? "").trim();
      assert.match(
        value,
        /^(?:-1|var\(--z-[a-z-]+\)|calc\(var\(--z-[a-z-]+\)\s*\+\s*1\))$/u,
        `${name} must use --z-* tokens instead of magic integer z-index (got ${value})`,
      );
    }
  }

  for (const [name, css] of [
    ["monitor", buildMonitorStylesheet()],
    ["standalone-report", buildStandaloneReportStylesheet()],
  ] as const) {
    assert.doesNotMatch(
      css,
      /font-weight\s*:\s*(?:520|560|620|630|640|650|660)\b/u,
      `${name} must not use fractional font weights`,
    );
    assert.doesNotMatch(
      css,
      /font-synthesis\s*:\s*none/u,
      `${name} must never set font-synthesis: none`,
    );
    assert.doesNotMatch(
      css,
      /background-attachment\s*:\s*fixed/u,
      `${name} must not use repaint-heavy background-attachment: fixed`,
    );
    assert.doesNotMatch(css, /:root\[data-type="/u, `${name} must remove dead data-type selectors`);
    assert.doesNotMatch(css, /--text-xl\b/u, `${name} must remove unused --text-xl token`);
    assert.doesNotMatch(css, /\u2014/u, `${name} must contain zero em-dashes`);
  }
});

test("Stylesheets enforce @layer overrides, P3 boost, forced-colors, standalone offline purity, and scoped report thead th", () => {
  const monitorCss = buildMonitorStylesheet();
  const reportCss = buildStandaloneReportStylesheet();

  for (const [name, css] of [
    ["monitor", monitorCss],
    ["standalone-report", reportCss],
  ] as const) {
    assert.match(
      css,
      /@layer tokens, base, shell, components, overlays, report, overrides;/u,
      name,
    );
    assert.match(css, /@media \(color-gamut: p3\)/u, name);
    assert.match(css, /@media \(prefers-contrast: more\)/u, name);
    assert.match(css, /--topbar-h:\s*3\.5rem/u, name);
    assert.match(css, /--rail-w:\s*13\.75rem/u, name);
    assert.match(css, /--tone-info:/u, name);
    assert.match(
      css,
      /\[hidden\]:not\(\[data-transitioning\]\)\s*\{\s*display: none !important;/u,
      name,
    );
    assert.match(css, /@media \(forced-colors: active\)[\s\S]*?\.btn-primary/u, name);
    assert.match(css, /@media \(forced-colors: active\)[\s\S]*?\[role="switch"\]/u, name);
    assert.match(css, /@media \(forced-colors: active\)[\s\S]*?\.badge\.badge-ok::before/u, name);
    assert.match(css, /@media \(prefers-reduced-motion: reduce\)/u, name);
    assert.match(css, /@media print/u, name);
    assert.match(
      css,
      /@supports \(color: oklch\([^)]+\)\)[\s\S]*?@media \(prefers-color-scheme: light\)\s*\{\s*:root\[data-theme="auto"\]\s*\{[^}]*--bg-glow:[^}]*--accent-soft:[^}]*--accent-ring:/u,
      `${name} oklch @supports must mirror auto light glow/accent tokens`,
    );
    assert.match(
      css,
      /@supports not \(color: oklch\([^)]+\)\)[\s\S]*?@media \(prefers-color-scheme: light\)\s*\{\s*:root\[data-theme="auto"\]\s*\{[^}]*--bg-glow:[^}]*--accent-soft:[^}]*--accent-ring:/u,
      `${name} non-oklch @supports must mirror auto light glow/accent tokens`,
    );
    assert.match(css, /@container workspace/u, name);
    assert.match(css, /@supports \(grid-template-rows: subgrid\)/u, name);
    assert.match(css, /@media \(max-width: 25rem\)/u, name);
    assert.match(css, /@media \(pointer: coarse\)/u, name);
    assert.doesNotMatch(css, /font-size:\s*0(?:px|rem|em)?(?=[;}\s])/u, name);
  }

  assert.match(monitorCss, /url\("\/noise\.svg"\)/u);
  assert.doesNotMatch(reportCss, /\/noise\.svg/u);
  assert.match(reportCss, /\.report-doc thead th\s*\{/u);
  assert.doesNotMatch(reportCss, /\.report-doc th\s*\{[^}]*text-transform:\s*uppercase/u);
  assert.match(
    monitorCss,
    /@layer overrides[\s\S]*?@media \(min-width: 60\.01rem\)[\s\S]*?\.menu-toggle/u,
  );
  assert.match(monitorCss, /\.scope-pill \.field-select[^{]*\{[^}]*border:\s*0/u);
  assert.match(monitorCss, /\.switch-input\[role="switch"\][^{]*\{[^}]*appearance:\s*none/u);
  assert.match(
    monitorCss,
    /\.switch-input:checked,\s*\[role="switch"\]:not\(input\)\[aria-checked="true"\]/u,
  );
  assert.match(monitorCss, /\.card \.viz-strip[^{]*\{[^}]*border:\s*0/u);
  assert.match(monitorCss, /\.dod-card-meta\s*\{/u);
  assert.match(monitorCss, /\.filter-actions\s*\{/u);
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

test("transcript drawer flex prevents row crushing, footer and rail-footer align cleanly", () => {
  const css = buildMonitorStylesheet();
  assert.match(css, /\.drawer-body\s*\{[^}]*display:\s*flex;\s*flex-direction:\s*column;/u);
  assert.match(css, /\.drawer-body\s*>\s*\*\s*\{\s*flex:\s*0\s+0\s+auto;/u);
  assert.match(css, /\.drawer-body\s+pre:not\(\.tx-line\)\s*\{[^}]*overflow-x:\s*auto;/u);
  assert.match(css, /\.tx-line\s*\{[^}]*overflow:\s*visible;/u);
  assert.match(css, /\.footer-links\s*\{[^}]*align-items:\s*center;/u);
  assert.match(css, /\.footer-icon-slot\s*\{[^}]*width:\s*1rem;/u);
  assert.match(css, /\.ac-term-stage\s*\{[^}]*min-height:\s*28rem;/u);
});

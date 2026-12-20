/**
 * Pure inline SVG and responsive HTML/CSS chart generators for dashboard sparklines,
 * ratio meters, stacked bars, and 7-stage lifecycle pipelines.
 * Zero external assets, zero scripts, strict CSP compliant, WCAG 2.1 AA accessible.
 */

import { formatDurationMs, type MetricTone, toFiniteNumber } from "./formatters.ts";
import type { StageMetricsSummary } from "./stage-taxonomy.ts";

const TONE_COLOR_VAR: Readonly<Record<MetricTone, string>> = Object.freeze({
  ok: "var(--tone-ok)",
  warn: "var(--tone-warn)",
  danger: "var(--tone-danger)",
  neutral: "var(--tone-neutral)",
});

function escapeAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function formatStat(value: number): string {
  if (Math.abs(value) >= 100) return String(Math.round(value));
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

export interface SparklineOptions {
  readonly width?: number;
  readonly height?: number;
  readonly tone?: MetricTone;
  readonly ariaLabel: string;
}

/**
 * Render an accessible inline SVG sparkline polyline with quantitative aria-label summary.
 */
export function renderSparklineSvg(values: readonly number[], options: SparklineOptions): string {
  const width = options.width ?? 160;
  const height = options.height ?? 32;
  const pad = 3;
  const toneColor = TONE_COLOR_VAR[options.tone ?? "neutral"];

  const clean = values.filter((v) => typeof v === "number" && Number.isFinite(v));
  if (clean.length < 2) {
    const midY = (height / 2).toFixed(1);
    const label = escapeAttr(`${options.ariaLabel}: insufficient data`);
    return `<svg class="sparkline" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${label}"><line x1="${pad}" y1="${midY}" x2="${width - pad}" y2="${midY}" stroke="var(--edge)" stroke-width="1.5" stroke-dasharray="3 3" /></svg>`;
  }

  const min = Math.min(...clean);
  const max = Math.max(...clean);
  const latest = clean.at(-1) ?? min;
  const span = max - min;
  const innerW = width - pad * 2;
  const innerH = height - pad * 2;
  const label = escapeAttr(
    `${options.ariaLabel}: ${clean.length} samples, min ${formatStat(min)}, max ${formatStat(max)}, latest ${formatStat(latest)}`,
  );

  const coords = clean.map((val, idx) => {
    const x = pad + (idx / (clean.length - 1)) * innerW;
    const norm = span === 0 ? 0.5 : (val - min) / span;
    const y = pad + innerH - norm * innerH;
    return { x: Number(x.toFixed(1)), y: Number(y.toFixed(1)) };
  });

  const pointsAttr = coords.map((p) => `${p.x},${p.y}`).join(" ");
  const first = coords[0];
  const last = coords[coords.length - 1];
  const baselineY = (height - pad).toFixed(1);
  const areaPoints =
    first && last ? `${first.x},${baselineY} ${pointsAttr} ${last.x},${baselineY}` : pointsAttr;

  return `<svg class="sparkline" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${label}"><polygon points="${areaPoints}" fill="${toneColor}" fill-opacity="0.14" /><polyline fill="none" stroke="${toneColor}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" points="${pointsAttr}" />${last ? `<circle cx="${last.x}" cy="${last.y}" r="2.5" fill="${toneColor}" />` : ""}</svg>`;
}

export interface MeterBarOptions {
  readonly width?: number;
  readonly height?: number;
  readonly tone?: MetricTone;
  readonly ariaLabel: string;
}

/**
 * Render an accessible inline SVG horizontal meter bar (`role="meter"`) for ratios in `[0, 1]`.
 */
export function renderMeterBarSvg(ratio: number | null, options: MeterBarOptions): string {
  const width = options.width ?? 160;
  const height = options.height ?? 10;
  const clamped = ratio === null ? 0 : clamp01(ratio);
  const percent = Math.round(clamped * 100);
  const fillW = Number((clamped * width).toFixed(1));
  const toneColor = TONE_COLOR_VAR[options.tone ?? "neutral"];
  const label = escapeAttr(options.ariaLabel);
  const valueText = escapeAttr(ratio === null ? "No data" : `${percent}%`);

  return `<svg class="meter-bar" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="meter" aria-label="${label}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}" aria-valuetext="${valueText}"><rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="4.5" fill="var(--surface-track)" stroke="var(--edge)" stroke-width="1" />${fillW > 0 ? `<rect x="0" y="0" width="${fillW}" height="${height}" rx="5" fill="${toneColor}" />` : ""}</svg>`;
}

export interface StackedBarSegment {
  readonly label: string;
  readonly value: number;
  readonly tone: MetricTone;
}

function segmentPatternId(tone: MetricTone, uid: string): string | null {
  if (tone === "warn") return `pat-warn-${uid}`;
  if (tone === "danger") return `pat-danger-${uid}`;
  return null;
}

function buildStackedPatternDefs(uid: string): string {
  return (
    `<defs>` +
    `<pattern id="pat-warn-${uid}" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">` +
    `<rect width="6" height="6" fill="var(--tone-warn)" />` +
    `<line x1="0" y1="0" x2="0" y2="6" stroke="var(--surface)" stroke-width="2" stroke-opacity="0.42" />` +
    `</pattern>` +
    `<pattern id="pat-danger-${uid}" width="6" height="6" patternUnits="userSpaceOnUse">` +
    `<rect width="6" height="6" fill="var(--tone-danger)" />` +
    `<path d="M0 0L6 6M6 0L0 6" stroke="var(--surface)" stroke-width="1.2" stroke-opacity="0.45" />` +
    `</pattern>` +
    `</defs>`
  );
}

/**
 * Render an accessible inline SVG stacked bar with quantitative aria-label and SVG pattern fills
 * so monochrome and color-vision-deficient viewers can distinguish adjacent segments without color.
 */
export function renderStackedBarSvg(
  segments: readonly StackedBarSegment[],
  options: {
    readonly width?: number;
    readonly height?: number;
    readonly ariaLabel: string;
  },
): string {
  const width = options.width ?? 160;
  const height = options.height ?? 10;
  const cleanSegments = segments.map((seg) => ({
    label: seg.label,
    tone: seg.tone,
    value: Math.max(0, toFiniteNumber(seg.value)),
  }));
  const total = cleanSegments.reduce((sum, s) => sum + s.value, 0);

  if (total <= 0) {
    const emptyLabel = escapeAttr(`${options.ariaLabel}: no data`);
    return `<svg class="meter-bar" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${emptyLabel}"><rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="4.5" fill="var(--surface-track)" stroke="var(--edge)" stroke-width="1" /></svg>`;
  }

  const uid = options.ariaLabel
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .slice(0, 24);
  const summary = cleanSegments.map((s) => `${s.label} ${s.value}`).join(", ");
  const label = escapeAttr(`${options.ariaLabel}: ${summary}`);

  let cursor = 0;
  const rects: string[] = [];
  for (const seg of cleanSegments) {
    if (seg.value === 0) continue;
    const segW = (seg.value / total) * width;
    const patId = segmentPatternId(seg.tone, uid);
    const fill = patId ? `url(#${patId})` : TONE_COLOR_VAR[seg.tone];
    rects.push(
      `<rect x="${cursor.toFixed(1)}" y="0" width="${segW.toFixed(1)}" height="${height}" fill="${fill}"><title>${escapeAttr(`${seg.label}: ${seg.value}`)}</title></rect>`,
    );
    cursor += segW;
  }

  return `<svg class="meter-bar" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${label}">${buildStackedPatternDefs(uid)}<rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="4.5" fill="var(--surface-track)" stroke="var(--edge)" stroke-width="1" />${rects.join("")}</svg>`;
}

/**
 * Render a responsive HTML/CSS horizontal stage bar list with human labels,
 * span counts, failure indicators, and p90 durations (zero shrunken SVG text).
 */
export function renderStagePipelineBars(stages: readonly StageMetricsSummary[]): string {
  const maxSpans = Math.max(1, ...stages.map((s) => Math.max(0, toFiniteNumber(s.spanCount))));
  const items = stages
    .map((stage) => {
      const spanCount = Math.max(0, toFiniteNumber(stage.spanCount));
      const pct = spanCount > 0 ? Math.max(4, Math.round((spanCount / maxSpans) * 100)) : 0;
      const p90 =
        stage.p90DurationMs === null
          ? "unmeasured"
          : `p90 ${formatDurationMs(stage.p90DurationMs)}`;
      const failText = stage.failureCount > 0 ? `${stage.failureCount} fail` : "ok";
      const spanWord = spanCount === 1 ? "span" : "spans";
      return (
        `<li class="stage-bar-row" data-stage="${escapeAttr(stage.id)}">` +
        `<div><strong>${escapeAttr(stage.label)}</strong><div class="muted">${escapeAttr(stage.fleetSignal)}</div></div>` +
        `<div class="stage-bar-track" role="meter" aria-label="${escapeAttr(stage.label)} volume" aria-valuemin="0" aria-valuemax="${maxSpans}" aria-valuenow="${spanCount}"><div class="stage-bar-fill ${escapeAttr(stage.tone)}" style="width:${pct}%"></div></div>` +
        `<div class="flex-row"><span><strong>${spanCount}</strong> ${spanWord}</span><span class="muted">${escapeAttr(p90)}</span><span class="badge badge-${escapeAttr(stage.tone)}">${escapeAttr(failText)}</span></div>` +
        `</li>`
      );
    })
    .join("");
  return `<ol class="stage-bars" aria-label="Automation spans by lifecycle stage">${items}</ol>`;
}

/**
 * Render an inline SVG horizontal activity bar chart covering all 7 active automation lifecycle stages.
 */
export function renderStagePipelineSvg(stages: readonly StageMetricsSummary[]): string {
  const rowHeight = 28;
  const topPad = 8;
  const labelW = 156;
  const barMaxW = 300;
  const countW = 92;
  const width = labelW + barMaxW + countW + 16;
  const height = topPad * 2 + stages.length * rowHeight;

  const maxSpans = Math.max(1, ...stages.map((s) => Math.max(0, toFiniteNumber(s.spanCount))));
  const summary = stages
    .map((s) => `${s.label} ${Math.max(0, toFiniteNumber(s.spanCount))}`)
    .join(", ");
  const ariaLabel = escapeAttr(`Automation spans by stage: ${summary}`);

  const rows = stages.map((stage, idx) => {
    const y = topPad + idx * rowHeight;
    const spanCount = Math.max(0, toFiniteNumber(stage.spanCount));
    const barW = spanCount > 0 ? Math.max(6, Math.round((spanCount / maxSpans) * barMaxW)) : 0;
    const color = TONE_COLOR_VAR[stage.tone];
    const stageLabel = escapeAttr(stage.label);
    const countLabel = escapeAttr(`${spanCount} ${spanCount === 1 ? "span" : "spans"}`);
    return `<g transform="translate(0, ${y})"><text x="${labelW - 10}" y="16" text-anchor="end" font-size="12" fill="var(--text-secondary)">${stageLabel}</text><rect x="${labelW}" y="4" width="${barMaxW}" height="14" rx="4" fill="var(--surface-track)" stroke="var(--edge)" stroke-width="1" />${barW > 0 ? `<rect x="${labelW}" y="4" width="${barW}" height="14" rx="4" fill="${color}" />` : ""}<text x="${labelW + barMaxW + 10}" y="16" font-size="12" fill="var(--text-primary)">${countLabel}</text></g>`;
  });

  return `<svg class="stage-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="${ariaLabel}">${rows.join("")}</svg>`;
}

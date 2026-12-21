/**
 * Pure inline SVG chart generators for dashboard sparklines, ratio meters,
 * stacked bars, and 7-stage lifecycle pipelines.
 * Zero external assets, zero inline styles, strict CSP compliant, WCAG 2.1 AA accessible.
 */

import { pluralize } from "./copy-vocabulary.ts";
import { escapeHtml } from "./escape.ts";
import { formatDurationMs, type MetricTone, toFiniteNumber } from "./formatters.ts";
import type { StageMetricsSummary } from "./stage-taxonomy.ts";

const TONE_COLOR_VAR: Readonly<Record<MetricTone, string>> = Object.freeze({
  ok: "var(--tone-ok)",
  warn: "var(--tone-warn)",
  danger: "var(--tone-danger)",
  info: "var(--tone-info)",
  neutral: "var(--tone-neutral)",
});

/**
 * Deterministic collision-free SVG element ID using FNV-1a 32-bit hashing.
 */
export function svgStableId(prefix: string, seed: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${prefix}-${(hash >>> 0).toString(36)}`;
}

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function formatStat(value: number): string {
  if (Math.abs(value) >= 100) return String(Math.round(value));
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

export function segmentFillForTone(tone: MetricTone, uid: string): string {
  if (tone === "warn") return `url(#pat-warn-${uid})`;
  if (tone === "danger") return `url(#pat-danger-${uid})`;
  if (tone === "info") return `url(#pat-info-${uid})`;
  return TONE_COLOR_VAR[tone];
}

export function buildTonePatternDefs(uid: string): string {
  return (
    `<pattern id="pat-warn-${uid}" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">` +
    `<rect width="6" height="6" fill="var(--tone-warn)" />` +
    `<line x1="0" y1="0" x2="0" y2="6" stroke="var(--surface)" stroke-width="2" stroke-opacity="0.42" />` +
    `</pattern>` +
    `<pattern id="pat-danger-${uid}" width="6" height="6" patternUnits="userSpaceOnUse">` +
    `<rect width="6" height="6" fill="var(--tone-danger)" />` +
    `<path d="M0 0L6 6M6 0L0 6" stroke="var(--surface)" stroke-width="1.2" stroke-opacity="0.45" />` +
    `</pattern>` +
    `<pattern id="pat-info-${uid}" width="6" height="6" patternUnits="userSpaceOnUse">` +
    `<rect width="6" height="6" fill="var(--tone-info)" />` +
    `<circle cx="3" cy="3" r="1.1" fill="var(--surface)" fill-opacity="0.48" />` +
    `</pattern>`
  );
}

export interface SparklineOptions {
  readonly width?: number;
  readonly height?: number;
  readonly tone?: MetricTone;
  readonly ariaLabel: string;
  readonly showMinMax?: boolean;
  readonly formatValue?: ((value: number) => string) | undefined;
}

interface SparklineScale {
  readonly minText: string;
  readonly maxText: string;
  readonly latestText: string;
  readonly plotMin: number;
  readonly plotSpan: number;
  readonly span: number;
}

function refineSparklineValue(
  value: number,
  max: number,
  rawMinText: string,
  fmt: (value: number) => string,
  hasCustomFormatter: boolean,
): string {
  if (rawMinText.endsWith("%")) {
    return `${(Math.abs(max) <= 1 ? value * 100 : value).toFixed(1)}%`;
  }
  return hasCustomFormatter ? fmt(value) : String(Number(value.toPrecision(3)));
}

function resolveSparklineScale(
  clean: readonly number[],
  fmt: (value: number) => string,
  hasCustomFormatter: boolean,
): SparklineScale {
  const min = Math.min(...clean);
  const max = Math.max(...clean);
  const latest = clean.at(-1) ?? min;
  const span = max - min;
  const rawMinText = fmt(min);
  const rawMaxText = fmt(max);
  if (span <= 0 || rawMinText !== rawMaxText) {
    return {
      minText: rawMinText,
      maxText: rawMaxText,
      latestText: fmt(latest),
      plotMin: min,
      plotSpan: span,
      span,
    };
  }
  const plotSpan = Math.max(span, Math.max(Math.abs(max), 0.01) * 0.25);
  return {
    minText: refineSparklineValue(min, max, rawMinText, fmt, hasCustomFormatter),
    maxText: refineSparklineValue(max, max, rawMinText, fmt, hasCustomFormatter),
    latestText: refineSparklineValue(latest, max, rawMinText, fmt, hasCustomFormatter),
    plotMin: (min + max) / 2 - plotSpan / 2,
    plotSpan,
    span,
  };
}

function renderSparklineMinMaxLabels(
  scale: SparklineScale,
  width: number,
  pad: number,
  totalHeight: number,
): string {
  if (scale.minText === scale.maxText) {
    const prefix = scale.span === 0 ? "" : "~";
    return `<text x="${width / 2}" y="${totalHeight - 2}" text-anchor="middle" font-size="9" fill="var(--text-muted)">${prefix}${escapeHtml(scale.minText)} steady</text>`;
  }
  return `<text x="${pad}" y="${totalHeight - 2}" font-size="9" fill="var(--text-muted)">min ${escapeHtml(scale.minText)}</text><text x="${width - pad}" y="${totalHeight - 2}" text-anchor="end" font-size="9" fill="var(--text-muted)">max ${escapeHtml(scale.maxText)}</text>`;
}

/**
 * Render an accessible inline SVG sparkline polyline with `non-scaling-stroke`,
 * optional min/max labels, and `data-points` JSON scrubber payload.
 */
export function renderSparklineSvg(values: readonly number[], options: SparklineOptions): string {
  const width = options.width ?? 160;
  const height = options.height ?? 32;
  const pad = 3;
  const toneColor = TONE_COLOR_VAR[options.tone ?? "neutral"];

  const clean = values.filter((v) => typeof v === "number" && Number.isFinite(v));
  if (clean.length < 2) {
    const midY = (height / 2).toFixed(1);
    const label = escapeHtml(`${options.ariaLabel}: insufficient data`);
    return `<svg class="sparkline" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${label}"><line x1="${pad}" y1="${midY}" x2="${width - pad}" y2="${midY}" stroke="var(--edge)" stroke-width="1.5" stroke-dasharray="3 3" vector-effect="non-scaling-stroke" /></svg>`;
  }

  const fmt = options.formatValue ?? formatStat;
  const scale = resolveSparklineScale(clean, fmt, options.formatValue !== undefined);
  const totalHeight = height + (options.showMinMax ? 12 : 0);
  const innerW = width - pad * 2;
  const innerH = height - pad * 2;
  const label = escapeHtml(
    `${options.ariaLabel}: ${clean.length} samples, min ${scale.minText}, max ${scale.maxText}, latest ${scale.latestText}`,
  );

  const coords = clean.map((val, idx) => {
    const x = pad + (idx / (clean.length - 1)) * innerW;
    const norm = scale.plotSpan === 0 ? 0.5 : (val - scale.plotMin) / scale.plotSpan;
    const y = pad + innerH - norm * innerH;
    return { x: Number(x.toFixed(1)), y: Number(y.toFixed(1)) };
  });

  const pointsAttr = coords.map((p) => `${p.x},${p.y}`).join(" ");
  const first = coords[0];
  const last = coords[coords.length - 1];
  const baselineY = (height - pad).toFixed(1);
  const areaPoints =
    first && last ? `${first.x},${baselineY} ${pointsAttr} ${last.x},${baselineY}` : pointsAttr;
  const pointsJson = escapeHtml(JSON.stringify(clean.map((n) => Number(n.toFixed(3)))));
  const minMaxLabels = options.showMinMax
    ? renderSparklineMinMaxLabels(scale, width, pad, totalHeight)
    : "";

  return `<svg class="sparkline" viewBox="0 0 ${width} ${totalHeight}" width="${width}" height="${totalHeight}" role="img" aria-label="${label}" data-points="${pointsJson}"><polygon points="${areaPoints}" fill="${toneColor}" fill-opacity="0.14" /><polyline fill="none" stroke="${toneColor}" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke" points="${pointsAttr}" />${last ? `<circle cx="${last.x}" cy="${last.y}" r="2.5" fill="${toneColor}" />` : ""}${minMaxLabels}</svg>`;
}

export interface MeterBarOptions {
  readonly width?: number;
  readonly height?: number;
  readonly tone?: MetricTone;
  readonly ariaLabel: string;
}

/**
 * Render an accessible inline SVG horizontal meter bar (`role="meter"`) for ratios in `[0, 1]`
 * with a deterministic `<clipPath>` so fills never bleed past rounded corners.
 */
export function renderMeterBarSvg(ratio: number | null, options: MeterBarOptions): string {
  const width = options.width ?? 160;
  const height = options.height ?? 10;
  const rx = Math.max(1, Number(((height - 1) / 2).toFixed(1)));
  const clamped = ratio === null ? 0 : clamp01(ratio);
  const percent = Math.round(clamped * 100);
  const fillW = Number((clamped * width).toFixed(1));
  const tone = options.tone ?? "neutral";
  const toneColor = TONE_COLOR_VAR[tone];
  const label = escapeHtml(options.ariaLabel);
  const valueText = escapeHtml(ratio === null ? "No data" : `${percent}%`);
  const clipId = svgStableId(
    "meter-clip",
    `${options.ariaLabel}|${width}x${height}|${ratio}|${tone}`,
  );

  const fillMarkup =
    fillW > 0
      ? `<g clip-path="url(#${clipId})"><rect x="0" y="0" width="${fillW}" height="${height}" fill="${toneColor}" /></g>`
      : "";

  return `<svg class="meter-bar" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="meter" aria-label="${label}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}" aria-valuetext="${valueText}"><defs><clipPath id="${clipId}"><rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="${rx}" /></clipPath></defs><rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="${rx}" fill="var(--surface-track)" />${fillMarkup}<rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="${rx}" fill="none" stroke="var(--edge)" stroke-width="1" /></svg>`;
}

export interface StackedBarSegment {
  readonly label: string;
  readonly value: number;
  readonly tone: MetricTone;
}

/**
 * Render an accessible inline SVG stacked bar with collision-free `<clipPath>` and SVG pattern fills
 * so monochrome and color-vision-deficient viewers distinguish segments without color.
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
  const rx = Math.max(1, Number(((height - 1) / 2).toFixed(1)));
  const cleanSegments = segments.map((seg) => ({
    label: seg.label,
    tone: seg.tone,
    value: Math.max(0, toFiniteNumber(seg.value)),
  }));
  const total = cleanSegments.reduce((sum, s) => sum + s.value, 0);

  if (total <= 0) {
    const emptyLabel = escapeHtml(`${options.ariaLabel}: no data`);
    return `<svg class="meter-bar" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${emptyLabel}"><rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="${rx}" fill="var(--surface-track)" stroke="var(--edge)" stroke-width="1" /></svg>`;
  }

  const seed = `${options.ariaLabel}|${width}x${height}|${cleanSegments.map((s) => `${s.label}:${s.value}:${s.tone}`).join(",")}`;
  const uid = svgStableId("sb", seed);
  const clipId = `clip-${uid}`;
  const summary = cleanSegments.map((s) => `${s.label} ${s.value}`).join(", ");
  const label = escapeHtml(`${options.ariaLabel}: ${summary}`);

  let cursor = 0;
  const rects: string[] = [];
  for (const seg of cleanSegments) {
    if (seg.value === 0) continue;
    const segW = (seg.value / total) * width;
    const fill = segmentFillForTone(seg.tone, uid);
    rects.push(
      `<rect x="${cursor.toFixed(1)}" y="0" width="${segW.toFixed(1)}" height="${height}" fill="${fill}"><title>${escapeHtml(`${seg.label}: ${seg.value}`)}</title></rect>`,
    );
    cursor += segW;
  }

  return `<svg class="meter-bar" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${label}"><defs><clipPath id="${clipId}"><rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="${rx}" /></clipPath>${buildTonePatternDefs(uid)}</defs><rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="${rx}" fill="var(--surface-track)" /><g clip-path="url(#${clipId})">${rects.join("")}</g><rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="${rx}" fill="none" stroke="var(--edge)" stroke-width="1" /></svg>`;
}

function resolveStageDisplayTone(stage: StageMetricsSummary, spanCount: number): MetricTone {
  if (stage.failureCount > 0) return stage.tone;
  return spanCount > 0 ? "ok" : "neutral";
}

function renderStageBarTrackSvg(
  stage: StageMetricsSummary,
  spanCount: number,
  maxSpans: number,
): string {
  const width = 160;
  const height = 10;
  const rx = 4.5;
  const ratio = maxSpans > 0 ? clamp01(spanCount / maxSpans) : 0;
  const isTinyFloor = spanCount > 0 && ratio < 0.01;
  const fillW = spanCount === 0 ? 0 : isTinyFloor ? 2 : Number((ratio * width).toFixed(1));
  const tone = resolveStageDisplayTone(stage, spanCount);
  const clipId = svgStableId("stage-clip", `${stage.id}|${spanCount}|${maxSpans}|${tone}`);
  const color = TONE_COLOR_VAR[tone];
  const valueText = isTinyFloor
    ? `${pluralize(spanCount, "span")} (<1% of peak)`
    : `${pluralize(spanCount, "span")} (${Math.round(ratio * 100)}% of peak)`;
  const fillEl =
    fillW > 0
      ? `<g clip-path="url(#${clipId})"><rect x="0" y="0" width="${fillW}" height="${height}" fill="${color}"${isTinyFloor ? ' fill-opacity="0.72"' : ""} /></g>`
      : "";

  return `<svg class="stage-bar-track" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="meter" aria-label="${escapeHtml(stage.label)} volume" aria-valuemin="0" aria-valuemax="${maxSpans}" aria-valuenow="${spanCount}" aria-valuetext="${escapeHtml(valueText)}"><defs><clipPath id="${clipId}"><rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="${rx}" /></clipPath></defs><rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="${rx}" fill="var(--surface-track)" />${fillEl}<rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="${rx}" fill="none" stroke="var(--edge)" stroke-width="1" /></svg>`;
}

/**
 * Render a responsive HTML + inline SVG horizontal stage bar list with human labels,
 * zero-baseline SVG tracks, span counts, failure badges, and p90 durations (zero inline styles).
 */
export function renderStagePipelineBars(stages: readonly StageMetricsSummary[]): string {
  const maxSpans = Math.max(1, ...stages.map((s) => Math.max(0, toFiniteNumber(s.spanCount))));
  const items = stages
    .map((stage) => {
      const spanCount = Math.max(0, toFiniteNumber(stage.spanCount));
      const p90 =
        stage.p90DurationMs === null
          ? "Unmeasured"
          : `p90 ${formatDurationMs(stage.p90DurationMs)}`;
      const badgeTone = resolveStageDisplayTone(stage, spanCount);
      const failText =
        stage.failureCount > 0
          ? `${stage.failureCount} failed`
          : spanCount > 0
            ? "Healthy"
            : "Idle";
      const spanWord = spanCount === 1 ? "span" : "spans";
      return (
        `<li class="stage-bar-row" data-stage="${escapeHtml(stage.id)}">` +
        `<div><strong>${escapeHtml(stage.label)}</strong><div class="muted">${escapeHtml(stage.fleetSignal)}</div></div>` +
        renderStageBarTrackSvg(stage, spanCount, maxSpans) +
        `<div class="flex-row"><span><strong>${spanCount}</strong> ${spanWord}</span><span class="muted">${escapeHtml(p90)}</span><span class="badge badge-${escapeHtml(badgeTone)}">${escapeHtml(failText)}</span></div>` +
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
  const ariaLabel = escapeHtml(`Automation spans by stage: ${summary}`);

  const rows = stages.map((stage, idx) => {
    const y = topPad + idx * rowHeight;
    const spanCount = Math.max(0, toFiniteNumber(stage.spanCount));
    const ratio = maxSpans > 0 ? clamp01(spanCount / maxSpans) : 0;
    const barW = spanCount > 0 ? Math.max(2, Number((ratio * barMaxW).toFixed(1))) : 0;
    const color = TONE_COLOR_VAR[stage.tone];
    const stageLabel = escapeHtml(stage.label);
    const countLabel = escapeHtml(pluralize(spanCount, "span"));
    const clipId = svgStableId("sp-clip", `${stage.id}|${spanCount}|${maxSpans}`);
    const fillMarkup =
      barW > 0
        ? `<g clip-path="url(#${clipId})"><rect x="${labelW}" y="4" width="${barW}" height="14" fill="${color}" /></g>`
        : "";
    return `<g transform="translate(0, ${y})"><defs><clipPath id="${clipId}"><rect x="${labelW}" y="4" width="${barMaxW}" height="14" rx="4" /></clipPath></defs><text x="${labelW - 10}" y="16" text-anchor="end" font-size="12" fill="var(--text-secondary)">${stageLabel}</text><rect x="${labelW}" y="4" width="${barMaxW}" height="14" rx="4" fill="var(--surface-track)" />${fillMarkup}<rect x="${labelW}" y="4" width="${barMaxW}" height="14" rx="4" fill="none" stroke="var(--edge)" stroke-width="1" /><text x="${labelW + barMaxW + 10}" y="16" font-size="12" fill="var(--text-primary)">${countLabel}</text></g>`;
  });

  return `<svg class="stage-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="${ariaLabel}">${rows.join("")}</svg>`;
}

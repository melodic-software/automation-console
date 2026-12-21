/**
 * Composable, zero-inline-style, color-blind-safe inline SVG micro-visualizations
 * for all 7 workspace hubs: bullet target meters, proportional comparative bars,
 * 7-day uptime strips, capacity/headroom gauges, and stacked distribution bars.
 */

import { pluralize } from "./copy-vocabulary.ts";
import { escapeHtml } from "./escape.ts";
import { type MetricTone, toFiniteNumber } from "./formatters.ts";
import {
  buildTonePatternDefs,
  clamp01,
  renderStackedBarSvg,
  segmentFillForTone,
  svgStableId,
} from "./svg-charts.ts";

export interface BulletMeterOptions {
  readonly value: number | null;
  readonly max: number;
  readonly target: number;
  readonly targetDirection?: "below" | "above";
  readonly tone?: MetricTone;
  readonly ariaLabel: string;
  readonly width?: number;
  readonly height?: number;
}

/**
 * Render an inline SVG bullet meter with an actual value bar, subtle target pass zone,
 * and crisp vertical threshold tick for Delivery targets and KPI scorecards.
 */
export function renderBulletMeterSvg(options: BulletMeterOptions): string {
  const width = options.width ?? 160;
  const height = options.height ?? 14;
  const barY = 3;
  const barH = Math.max(6, height - 6);
  const rx = Math.max(1, Number((barH / 2).toFixed(1)));
  const safeMax = Math.max(0.0001, toFiniteNumber(options.max, 1));
  const targetRatio = clamp01(toFiniteNumber(options.target) / safeMax);
  const targetX = Number(Math.max(2, Math.min(width - 2, targetRatio * width)).toFixed(1));
  const direction = options.targetDirection ?? "below";
  const tone = options.tone ?? "neutral";
  const hasValue = typeof options.value === "number" && Number.isFinite(options.value);
  const safeVal = hasValue ? Math.max(0, options.value) : 0;
  const valRatio = hasValue ? clamp01(safeVal / safeMax) : 0;
  const fillW = hasValue && safeVal > 0 ? Math.max(2, Number((valRatio * width).toFixed(1))) : 0;

  const uid = svgStableId(
    "bm",
    `${options.ariaLabel}|${safeVal}|${safeMax}|${options.target}|${direction}|${tone}|${width}x${height}`,
  );
  const clipId = `clip-${uid}`;
  const label = escapeHtml(options.ariaLabel);
  const valueText = escapeHtml(
    hasValue
      ? `${Math.round(valRatio * 100)}% of scale (target ${direction} threshold)`
      : "Pending",
  );
  const passZone =
    direction === "below"
      ? `<rect x="0" y="${barY}" width="${targetX}" height="${barH}" fill="var(--tone-ok)" fill-opacity="0.12" />`
      : `<rect x="${targetX}" y="${barY}" width="${Number((width - targetX).toFixed(1))}" height="${barH}" fill="var(--tone-ok)" fill-opacity="0.12" />`;
  const fillEl =
    fillW > 0
      ? `<rect x="0" y="${barY}" width="${fillW}" height="${barH}" fill="${segmentFillForTone(tone, uid)}" />`
      : hasValue
        ? ""
        : `<line x1="4" y1="${(height / 2).toFixed(1)}" x2="${width - 4}" y2="${(height / 2).toFixed(1)}" stroke="var(--edge)" stroke-width="1.25" stroke-dasharray="3 3" />`;
  const targetMarker =
    `<line x1="${targetX}" y1="0.5" x2="${targetX}" y2="${height - 0.5}" stroke="var(--text-primary)" stroke-width="1.75" stroke-linecap="round" />` +
    `<polygon points="${targetX},0.5 ${(targetX - 2.5).toFixed(1)},3 ${(targetX + 2.5).toFixed(1)},3" fill="var(--text-primary)" />`;

  return `<svg class="micro-viz bullet-meter" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="meter" aria-label="${label}" aria-valuemin="0" aria-valuemax="${Number(safeMax.toFixed(2))}" aria-valuenow="${Number(safeVal.toFixed(2))}" aria-valuetext="${valueText}"><defs><clipPath id="${clipId}"><rect x="0.5" y="${barY + 0.5}" width="${width - 1}" height="${barH - 1}" rx="${rx}" /></clipPath>${buildTonePatternDefs(uid)}</defs><rect x="0.5" y="${barY + 0.5}" width="${width - 1}" height="${barH - 1}" rx="${rx}" fill="var(--surface-track)" /><g clip-path="url(#${clipId})">${passZone}${fillEl}</g><rect x="0.5" y="${barY + 0.5}" width="${width - 1}" height="${barH - 1}" rx="${rx}" fill="none" stroke="var(--edge)" stroke-width="1" />${targetMarker}</svg>`;
}

export interface ProportionalBarOptions {
  readonly value: number;
  readonly max: number;
  readonly tone?: MetricTone;
  readonly ariaLabel: string;
  readonly width?: number;
  readonly height?: number;
  readonly label?: string;
}

/**
 * Render an honest zero-baseline horizontal comparative bar for Spend rows,
 * Slow checks, Diagnostics stage timing waterfalls, and Trace durations.
 */
export function renderProportionalBarSvg(options: ProportionalBarOptions): string {
  const width = options.width ?? 120;
  const height = options.height ?? 10;
  const rx = Math.max(1, Number(((height - 1) / 2).toFixed(1)));
  const safeVal = Math.max(0, toFiniteNumber(options.value));
  const safeMax = Math.max(0, toFiniteNumber(options.max));
  const ratio = safeMax > 0 ? clamp01(safeVal / safeMax) : 0;
  const isTinyFloor = safeVal > 0 && ratio < 0.01;
  const fillW = safeVal === 0 ? 0 : isTinyFloor ? 2 : Number((ratio * width).toFixed(1));
  const tone = options.tone ?? "info";
  const uid = svgStableId(
    "pb",
    `${options.ariaLabel}|${safeVal}|${safeMax}|${tone}|${width}x${height}`,
  );
  const clipId = `clip-${uid}`;
  const pct = Math.round(ratio * 100);
  const valueText = options.label ? options.label : isTinyFloor ? "<1%" : `${pct}%`;

  const fillEl =
    fillW > 0
      ? `<g clip-path="url(#${clipId})"><rect x="0" y="0" width="${fillW}" height="${height}" fill="${segmentFillForTone(tone, uid)}"${isTinyFloor ? ' fill-opacity="0.72"' : ""} /></g>`
      : "";

  const svg = `<svg class="micro-viz prop-bar" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="meter" aria-label="${escapeHtml(options.ariaLabel)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}" aria-valuetext="${escapeHtml(valueText)}"><defs><clipPath id="${clipId}"><rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="${rx}" /></clipPath>${buildTonePatternDefs(uid)}</defs><rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="${rx}" fill="var(--surface-track)" />${fillEl}<rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="${rx}" fill="none" stroke="var(--edge)" stroke-width="1" /></svg>`;

  if (options.label) {
    return `<span class="viz-inline">${svg}<span class="muted">${escapeHtml(options.label)}</span></span>`;
  }
  return svg;
}

export interface UptimeStripOptions {
  readonly greenPct: number | null;
  readonly redMinutes: number;
  readonly incidents: number;
  readonly ariaLabel: string;
  readonly width?: number;
  readonly height?: number;
}

function buildRedSlotIndices(slotCount: number, redSlots: number, incidents: number): Set<number> {
  const out = new Set<number>();
  if (redSlots <= 0) return out;
  const clusters = Math.max(1, Math.min(redSlots, Math.max(1, Math.round(incidents))));
  const baseSize = Math.floor(redSlots / clusters);
  let remainder = redSlots % clusters;
  const stride = slotCount / clusters;
  for (let c = 0; c < clusters; c += 1) {
    const size = baseSize + (remainder > 0 ? 1 : 0);
    if (remainder > 0) remainder -= 1;
    const start = Math.min(
      slotCount - size,
      Math.max(0, Math.round((c + 0.5) * stride - size / 2)),
    );
    for (let k = 0; k < size; k += 1) {
      out.add(Math.min(slotCount - 1, start + k));
    }
  }
  return out;
}

/**
 * Render a 7-day main-branch health interval strip with pattern + height shape cues
 * distinguishing green uptime intervals from red incident intervals.
 */
export function renderUptimeStripSvg(options: UptimeStripOptions): string {
  const width = options.width ?? 210;
  const height = options.height ?? 16;
  const slots = 14;
  const gap = 3;
  const slotW = Number(((width - gap * (slots - 1)) / slots).toFixed(1));
  const hasData = typeof options.greenPct === "number" && Number.isFinite(options.greenPct);
  const clampedGreen = hasData ? Math.max(0, Math.min(100, options.greenPct)) : 0;
  const safeRedMin = Math.max(0, Math.round(toFiniteNumber(options.redMinutes)));
  const safeIncidents = Math.max(0, Math.round(toFiniteNumber(options.incidents)));
  const redSlots =
    hasData && (safeRedMin > 0 || clampedGreen < 100)
      ? Math.max(1, Math.min(slots, Math.round(((100 - clampedGreen) / 100) * slots)))
      : 0;
  const redSet = buildRedSlotIndices(slots, redSlots, safeIncidents);
  const uid = svgStableId(
    "up",
    `${options.ariaLabel}|${options.greenPct}|${safeRedMin}|${safeIncidents}|${width}x${height}`,
  );
  const label = escapeHtml(
    hasData
      ? `${options.ariaLabel}: ${clampedGreen.toFixed(2)}% green, ${safeRedMin}m red, ${pluralize(safeIncidents, "incident")}`
      : `${options.ariaLabel}: no data`,
  );

  const rects: string[] = [];
  for (let i = 0; i < slots; i += 1) {
    const x = Number((i * (slotW + gap)).toFixed(1));
    if (!hasData) {
      rects.push(
        `<rect x="${x}" y="3" width="${slotW}" height="${height - 6}" rx="2" fill="var(--surface-track)" stroke="var(--edge)" stroke-width="1" />`,
      );
    } else if (redSet.has(i)) {
      rects.push(
        `<rect x="${x}" y="1" width="${slotW}" height="${height - 2}" rx="2" fill="url(#pat-danger-${uid})" stroke="var(--tone-danger)" stroke-width="1" />`,
      );
    } else {
      rects.push(
        `<rect x="${x}" y="3" width="${slotW}" height="${height - 6}" rx="2" fill="var(--tone-ok)" />`,
      );
    }
  }

  return `<svg class="micro-viz uptime-strip" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${label}"><defs>${buildTonePatternDefs(uid)}</defs>${rects.join("")}</svg>`;
}

export interface CapacityMeterOptions {
  readonly used: number;
  readonly limit: number;
  readonly warnRatio?: number;
  readonly tone?: MetricTone;
  readonly ariaLabel: string;
  readonly width?: number;
  readonly height?: number;
}

function resolveCapacityTone(
  limit: number,
  rawRatio: number,
  warnRatio: number,
  explicitTone: MetricTone | undefined,
): MetricTone {
  if (explicitTone) return explicitTone;
  if (limit <= 0) return "neutral";
  if (rawRatio > 1) return "danger";
  return rawRatio >= warnRatio ? "warn" : "ok";
}

/**
 * Render a capacity/headroom gauge (PR WIP or API rate-limit) with a threshold tick
 * and over-capacity right-cap marker.
 */
export function renderCapacityMeterSvg(options: CapacityMeterOptions): string {
  const width = options.width ?? 140;
  const height = options.height ?? 12;
  const rx = Math.max(1, Number(((height - 1) / 2).toFixed(1)));
  const used = Math.max(0, toFiniteNumber(options.used));
  const limit = Math.max(0, toFiniteNumber(options.limit));
  const warnRatio = clamp01(options.warnRatio ?? 0.75);
  const rawRatio = limit > 0 ? used / limit : 0;
  const overLimit = limit > 0 && used > limit;
  const tone = resolveCapacityTone(limit, rawRatio, warnRatio, options.tone);
  const uid = svgStableId(
    "cap",
    `${options.ariaLabel}|${used}|${limit}|${warnRatio}|${tone}|${width}x${height}`,
  );
  const clipId = `clip-${uid}`;
  const fillW =
    used > 0 && limit > 0 ? Math.max(2, Number((clamp01(rawRatio) * width).toFixed(1))) : 0;
  const warnX = Number(Math.max(2, Math.min(width - 2, warnRatio * width)).toFixed(1));
  const valueText = escapeHtml(
    limit > 0 ? `${used} of ${limit} (${Math.round(rawRatio * 100)}%)` : "No limit set",
  );
  const fillEl =
    fillW > 0
      ? `<g clip-path="url(#${clipId})"><rect x="0" y="0" width="${fillW}" height="${height}" fill="${segmentFillForTone(tone, uid)}" /></g>`
      : "";
  const overflowNotch = overLimit
    ? `<polygon points="${width - 1},${(height / 2).toFixed(1)} ${width - 5},2 ${width - 5},${height - 2}" fill="var(--surface)" />`
    : "";

  return `<svg class="micro-viz capacity-meter" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="meter" aria-label="${escapeHtml(options.ariaLabel)}" aria-valuemin="0" aria-valuemax="${Math.max(1, limit)}" aria-valuenow="${used}" aria-valuetext="${valueText}"><defs><clipPath id="${clipId}"><rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="${rx}" /></clipPath>${buildTonePatternDefs(uid)}</defs><rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="${rx}" fill="var(--surface-track)" />${fillEl}<line x1="${warnX}" y1="1" x2="${warnX}" y2="${height - 1}" stroke="var(--text-muted)" stroke-width="1.25" stroke-dasharray="2 1.5" />${overflowNotch}<rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="${rx}" fill="none" stroke="var(--edge)" stroke-width="1" /></svg>`;
}

interface DistributionSegment {
  readonly label: string;
  readonly value: number;
  readonly tone: MetricTone;
  readonly displayValue?: string;
}

export interface DistributionBarOptions {
  readonly segments: readonly DistributionSegment[];
  readonly ariaLabel: string;
  readonly showLegend?: boolean;
  readonly showZeroLegend?: boolean;
  readonly width?: number;
  readonly height?: number;
}

/**
 * Render a stacked distribution bar with optional direct-labeled semantic legend badges.
 */
export function renderDistributionBarSvg(options: DistributionBarOptions): string {
  const barSvg = renderStackedBarSvg(options.segments, {
    width: options.width ?? 180,
    height: options.height ?? 10,
    ariaLabel: options.ariaLabel,
  });
  if (!options.showLegend) return barSvg;

  const legendItems = options.segments
    .filter((seg) => options.showZeroLegend || toFiniteNumber(seg.value) > 0)
    .map((seg) => {
      const val = toFiniteNumber(seg.value);
      const valText = seg.displayValue ?? String(val);
      const badgeTone = val === 0 ? "neutral" : seg.tone;
      return `<span class="badge badge-${escapeHtml(badgeTone)}">${escapeHtml(seg.label)}: ${escapeHtml(valText)}</span>`;
    })
    .join("");
  const legendHtml = legendItems ? `<div class="badge-strip">${legendItems}</div>` : "";
  return `<div class="viz-strip">${barSvg}${legendHtml}</div>`;
}

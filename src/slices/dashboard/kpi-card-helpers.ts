/**
 * Pure formatting and tone helpers extracted from `kpi-cards.ts` to keep card builders concise.
 * Zero I/O.
 */

import { pluralize } from "./copy-vocabulary.ts";
import {
  formatCompactUsd,
  formatDurationMs,
  formatPercent,
  type KpiCardViewModel,
  type MetricTone,
  type NormalizedDashboardSnapshot,
  type SparklineUnit,
} from "./formatters.ts";

interface CardExtras {
  readonly tone: MetricTone;
  readonly ratio: number | null;
  readonly sparkline?: readonly number[];
  readonly sparklineUnit?: SparklineUnit;
  readonly stackedSegments?: KpiCardViewModel["stackedSegments"];
}

export function card(
  id: string,
  label: string,
  primaryValue: string,
  detail: string,
  ex: CardExtras,
): KpiCardViewModel {
  return Object.freeze({
    id,
    label,
    primaryValue,
    detail,
    tone: ex.tone,
    ratio: ex.ratio,
    sparkline: Object.freeze(ex.sparkline ?? []),
    ...(ex.sparklineUnit ? { sparklineUnit: ex.sparklineUnit } : {}),
    ...(ex.stackedSegments ? { stackedSegments: ex.stackedSegments } : {}),
  });
}

function resolveWipTone(
  hasData: boolean,
  satRate: number,
  ratio: number,
  atLimit: number,
): MetricTone {
  if (!hasData) return "neutral";
  if (satRate > 0.5 || ratio >= 0.9) return "danger";
  return atLimit > 0 || ratio >= 0.75 ? "warn" : "ok";
}

function formatWipSatNote(
  atLimit: number,
  samples: number,
  avgUtil: number,
  satRate: number,
): string {
  if (atLimit > 0) return `${pluralize(atLimit, "repo")} at/over limit`;
  if (samples > 0) return `avg ${formatPercent(avgUtil)} · ${formatPercent(satRate)} saturated`;
  return "includes drafts";
}

export function resolveWipCardMetrics(snapshot: NormalizedDashboardSnapshot): {
  readonly hasData: boolean;
  readonly ratio: number;
  readonly detail: string;
  readonly tone: MetricTone;
} {
  const sat = snapshot.bottlenecks.kpiRollup.concurrencySaturation;
  const repos = snapshot.status.repositories;
  const active = repos.reduce((sum, r) => sum + r.activeWipSlots, 0);
  const max = repos.reduce((sum, r) => sum + r.maxConcurrent, 0);
  const atLimit = repos.filter(
    (r) => r.maxConcurrent > 0 && r.activeWipSlots >= r.maxConcurrent,
  ).length;
  const ratio = max > 0 ? Math.min(1, active / max) : sat.samples > 0 ? sat.avgUtilization : 0;
  const hasData = sat.samples > 0 || max > 0;
  const satNote = formatWipSatNote(atLimit, sat.samples, sat.avgUtilization, sat.saturationRate);
  const detail = hasData ? `${active}/${max} slots · ${satNote}` : "No repositories tracked yet";
  const tone = resolveWipTone(hasData, sat.saturationRate, ratio, atLimit);
  return { hasData, ratio, detail, tone };
}

export function formatTokenCostSegment(
  totalCostUsd: number,
  metered: number,
  oauth: number,
): string {
  const tag = metered === 0 && oauth > 0 ? " API-equiv" : "";
  return `${formatCompactUsd(totalCostUsd)}${tag} (Metered ${formatCompactUsd(metered)} · OAuth ${formatCompactUsd(oauth)})`;
}

export function resolveQueueToneAndRatio(
  q: NonNullable<NormalizedDashboardSnapshot["bottlenecks"]["runnerQueueWait"]>,
): { readonly hasData: boolean; readonly tone: MetricTone; readonly ratio: number | null } {
  const hasData = q.sampleCount > 0;
  if (!hasData) return { hasData: false, tone: "neutral", ratio: null };
  const tone: MetricTone = q.sustained ? "danger" : q.breachCount > 0 ? "warn" : "ok";
  const ratio =
    q.thresholdMs > 0 && q.p95Ms !== null
      ? Math.min(1, q.p95Ms / q.thresholdMs)
      : Math.min(1, q.breachCount / q.sampleCount);
  return { hasData: true, tone, ratio };
}

export function formatQueueHopDetail(
  q: NonNullable<NormalizedDashboardSnapshot["bottlenecks"]["runnerQueueWait"]>,
): string {
  if ((q.hopSampleCount ?? 0) <= 0) return "";
  return ` · hop p50 ${formatDurationMs(q.p50HopWaitMs ?? null)} / p95 ${formatDurationMs(q.p95HopWaitMs ?? null)}`;
}

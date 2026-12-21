/**
 * Pure spend-breakdown projection and waste/loop bottleneck diagnostics for `slices/bottlenecks`.
 * Zero I/O.
 */

import type { ComputedKpiRollup } from "../../shared/kpi-types.ts";
import { DOD_MAIN_RED_MAX_MS } from "../../shared/thresholds.ts";
import type {
  BottleneckFinding,
  PerfBudgetOffender,
  RepoMainRedBreakdown,
  RepoSnapshotInput,
  SpendBreakdownSummary,
} from "../../shared/types.ts";

const WASTE_HIGH_COUNT_THRESHOLD = 3;
const WASTE_HIGH_COST_USD = 5;
const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 86_400_000;
const MAIN_RED_DOD_LIMIT_MS = DOD_MAIN_RED_MAX_MS;

function formatRedDuration(ms: number): string {
  if (ms >= 2 * MS_PER_DAY) return `${(ms / MS_PER_DAY).toFixed(1)}d`;
  if (ms >= 2 * MS_PER_HOUR) return `${(ms / MS_PER_HOUR).toFixed(1)}h`;
  return `${(ms / MS_PER_MINUTE).toFixed(1)}m`;
}

function formatMainRedLiveNote(mainRedByRepo: readonly RepoMainRedBreakdown[]): string {
  if (!mainRedByRepo.some((r) => typeof r.currentlyRed === "boolean")) return "";
  const activeRedCount = mainRedByRepo.filter((r) => Boolean(r.currentlyRed)).length;
  return activeRedCount > 0
    ? ` [${activeRedCount} currently red]`
    : " [all currently green; rolling off]";
}

function buildMainRedFinding(
  mainRedDurationMs: number,
  mainRedByRepo: readonly RepoMainRedBreakdown[],
): BottleneckFinding {
  const repoScope =
    mainRedByRepo.length === 1 ? (mainRedByRepo[0]?.repository ?? "fleet") : "fleet";
  const repoDetail = mainRedByRepo
    .slice(0, 3)
    .map(
      (r) =>
        `${r.repository} ${formatRedDuration(r.durationMs)} (${r.intervals.length}${r.currentlyRed ? ", RED NOW" : ""})`,
    )
    .join(", ");
  const extraRepos = mainRedByRepo.length > 3 ? `, +${mainRedByRepo.length - 3} more` : "";
  const liveNote = formatMainRedLiveNote(mainRedByRepo);
  return Object.freeze({
    id: "kpi-main-red",
    category: "merge-queue" as const,
    severity: "medium" as const,
    repository: repoScope,
    metric: "mainRedDurationMs",
    threshold: MAIN_RED_DOD_LIMIT_MS,
    summary: `Main branch red ${formatRedDuration(mainRedDurationMs)}/7d: ${repoDetail}${extraRepos}${liveNote}`,
    metricValue: mainRedDurationMs,
  });
}

function buildDemotionFinding(snap: RepoSnapshotInput): BottleneckFinding | null {
  const demotions = snap.unattendedMergeDemotions ?? [];
  if (demotions.length === 0) return null;
  const repoKey = `${snap.owner}/${snap.repo}`;
  const refs = demotions
    .slice(0, 4)
    .map((d) => `#${d.number} [${d.signal}]`)
    .join(", ");
  const extra = demotions.length > 4 ? `, +${demotions.length - 4} more` : "";
  return Object.freeze({
    id: `unattended-merge-demoted-${repoKey}`,
    category: "merge-queue" as const,
    severity: "medium" as const,
    repository: repoKey,
    metric: "unattendedMergeDemotions.length",
    summary: `Unattended merge demoted (${demotions.length} active record(s): ${refs}${extra})`,
    metricValue: demotions.length,
  });
}

export function buildMainRedAndDemotionFindings(
  mainRedDurationMs: number | null,
  mainRedByRepo: readonly RepoMainRedBreakdown[],
  repoSnapshots: readonly RepoSnapshotInput[],
  knownMainRedDurationMs?: number | null,
): readonly BottleneckFinding[] {
  const findings: BottleneckFinding[] = [];
  const computedKnownRed =
    mainRedByRepo.length > 0 ? mainRedByRepo.reduce((sum, r) => sum + r.durationMs, 0) : null;
  const effectiveRedMs = mainRedDurationMs ?? knownMainRedDurationMs ?? computedKnownRed;
  if (
    effectiveRedMs !== null &&
    effectiveRedMs >= MAIN_RED_DOD_LIMIT_MS &&
    mainRedByRepo.length > 0
  ) {
    findings.push(buildMainRedFinding(effectiveRedMs, mainRedByRepo));
  }
  for (const snap of repoSnapshots) {
    const finding = buildDemotionFinding(snap);
    if (finding) findings.push(finding);
  }
  return Object.freeze(findings);
}

/**
 * Project canonical spend breakdown fields from a computed KPI rollup.
 */
export function buildSpendBreakdownSummary(kpiRollup: ComputedKpiRollup): SpendBreakdownSummary {
  return Object.freeze({
    totalCostUsd: kpiRollup.tokenUsage.totalCostUsd,
    meteredCostUsd: kpiRollup.tokenUsage.meteredCostUsd,
    subscriptionIncludedCostUsd: kpiRollup.tokenUsage.subscriptionIncludedCostUsd,
    totalInputTokens: kpiRollup.tokenUsage.totalInputTokens,
    totalOutputTokens: kpiRollup.tokenUsage.totalOutputTokens,
    totalCacheReadTokens: kpiRollup.tokenUsage.totalCacheReadTokens,
    totalCacheCreationTokens: kpiRollup.tokenUsage.totalCacheCreationTokens,
    totalReasoningTokens: kpiRollup.tokenUsage.totalReasoningTokens,
    spendByCategory: kpiRollup.spendByCategory,
    spendByLane: kpiRollup.spendByLane,
    spendByCredential: kpiRollup.spendByCredential,
    spendByModel: kpiRollup.spendByModel,
    ...(kpiRollup.runnerBilling === undefined ? {} : { runnerBilling: kpiRollup.runnerBilling }),
  });
}

const REPO_SLUG_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u;

const MAX_TURNS_STOP_REASONS = new Set(["error_max_turns", "max_turns", "max-turns"]);

function readTrimmedField(ev: Record<string, unknown>, key: string): string {
  const val = ev[key];
  return typeof val === "string" ? val.trim() : "";
}

function isMaxTurnsEvent(ev: Record<string, unknown>): boolean {
  const fc = (readTrimmedField(ev, "failureClass") || readTrimmedField(ev, "class")).toLowerCase();
  if (fc === "max-turns") return true;
  const sr = (
    readTrimmedField(ev, "stopReason") || readTrimmedField(ev, "stop_reason")
  ).toLowerCase();
  return MAX_TURNS_STOP_REASONS.has(sr);
}

function resolveOffenderUrl(ev: Record<string, unknown>, repository: string): string | undefined {
  const rawUrl = readTrimmedField(ev, "url");
  if (rawUrl) return rawUrl;
  const runId =
    typeof ev.runId === "number" && Number.isFinite(ev.runId) && ev.runId > 0
      ? String(Math.trunc(ev.runId))
      : typeof ev.runId === "string" && /^\d+$/u.test(ev.runId.trim())
        ? ev.runId.trim()
        : null;
  return runId && REPO_SLUG_PATTERN.test(repository)
    ? `https://github.com/${repository}/actions/runs/${runId}`
    : undefined;
}

function toMaxTurnsOffender(ev: Record<string, unknown>): PerfBudgetOffender | null {
  if (!ev || typeof ev !== "object" || !isMaxTurnsEvent(ev)) return null;
  const repository = readTrimmedField(ev, "repository") || "unknown";
  const job = readTrimmedField(ev, "lane") || "unknown";
  const durationMs =
    typeof ev.durationMs === "number" && Number.isFinite(ev.durationMs) && ev.durationMs >= 0
      ? ev.durationMs
      : 0;
  const url = resolveOffenderUrl(ev, repository);
  const recordedAt = readTrimmedField(ev, "recordedAt") || undefined;
  return Object.freeze({
    job,
    repository,
    durationMs,
    ...(url ? { url } : {}),
    ...(recordedAt ? { recordedAt } : {}),
  });
}

function extractMaxTurnsOffenders(
  events: readonly Record<string, unknown>[],
): readonly PerfBudgetOffender[] {
  const offenders: PerfBudgetOffender[] = [];
  for (const ev of events) {
    const offender = toMaxTurnsOffender(ev);
    if (offender) offenders.push(offender);
  }
  offenders.sort(
    (a, b) =>
      b.durationMs - a.durationMs ||
      a.repository.localeCompare(b.repository) ||
      a.job.localeCompare(b.job),
  );
  return Object.freeze(offenders.slice(0, 10));
}

function buildMaxTurnsFinding(
  kpiRollup: ComputedKpiRollup,
  events: readonly Record<string, unknown>[],
): BottleneckFinding {
  const waste = kpiRollup.wasteSummary;
  const repoEntries = Object.entries(waste.maxTurnsByRepo ?? {}).sort(
    (a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]),
  );
  const repoScope = repoEntries.length === 1 ? (repoEntries[0]?.[0] ?? "fleet") : "fleet";
  const topRepos = repoEntries
    .slice(0, 3)
    .map(([repo, stats]) => `${repo} (${stats.count})`)
    .join(", ");
  const topLanes = kpiRollup.spendByLane
    .filter((lane) => lane.maxTurnsCount > 0)
    .slice(0, 3)
    .map((lane) => `${lane.lane} (${lane.maxTurnsCount})`)
    .join(", ");
  const topOffenders = extractMaxTurnsOffenders(events);
  const severity: BottleneckFinding["severity"] =
    waste.maxTurnsCount >= WASTE_HIGH_COUNT_THRESHOLD ||
    waste.maxTurnsCostUsd >= WASTE_HIGH_COST_USD
      ? "high"
      : "medium";
  const repoSuffix = topRepos ? `; repos: ${topRepos}` : "";
  const laneSuffix = topLanes ? `; lanes: ${topLanes}` : "";
  return Object.freeze({
    id: "kpi-max-turns",
    category: "tokens" as const,
    severity,
    ...(repoEntries.length > 0 ? { repository: repoScope } : {}),
    metric: "wasteSummary.maxTurnsCount",
    ...(topOffenders.length > 0 ? { topOffenders } : {}),
    summary: `${waste.maxTurnsCount} run(s) hit max-turns ($${waste.maxTurnsCostUsd.toFixed(2)} wasted${repoSuffix}${laneSuffix})`,
    metricValue: waste.maxTurnsCount,
  });
}

function buildFallbackHandoffFinding(kpiRollup: ComputedKpiRollup): BottleneckFinding {
  const waste = kpiRollup.wasteSummary;
  const topReasons = Object.entries(waste.handoffReasons)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 3)
    .map(([reason, count]) => `${reason} (${count})`)
    .join(", ");
  const reasonSuffix = topReasons ? `; reasons: ${topReasons}` : "";
  const severity: BottleneckFinding["severity"] =
    waste.fallbackHandoffCount >= WASTE_HIGH_COUNT_THRESHOLD ||
    waste.fallbackCostUsd >= WASTE_HIGH_COST_USD
      ? "high"
      : "medium";
  return Object.freeze({
    id: "kpi-fallback-handoffs",
    category: "tokens" as const,
    severity,
    metric: "wasteSummary.fallbackHandoffCount",
    summary: `${waste.fallbackHandoffCount} fallback handoff(s) ($${waste.fallbackCostUsd.toFixed(2)} fallback spend${reasonSuffix})`,
    metricValue: waste.fallbackHandoffCount,
  });
}

/**
 * Emit bottleneck diagnostics when non-zero `max-turns` loops or fallback handoff
 * leaks are detected in the KPI rollup waste summary.
 */
export function buildWasteBottlenecks(
  kpiRollup: ComputedKpiRollup,
  events: readonly Record<string, unknown>[] = [],
): readonly BottleneckFinding[] {
  const findings: BottleneckFinding[] = [];
  if (kpiRollup.wasteSummary.maxTurnsCount > 0) {
    findings.push(buildMaxTurnsFinding(kpiRollup, events));
  }
  if (kpiRollup.wasteSummary.fallbackHandoffCount > 0) {
    findings.push(buildFallbackHandoffFinding(kpiRollup));
  }
  return Object.freeze(findings);
}

function readRepoConcurrencySample(
  ev: Record<string, unknown>,
): { readonly repo: string; readonly saturated: boolean } | null {
  if (ev.kind !== "concurrency-sample") return null;
  const repo = readTrimmedField(ev, "repository") || readTrimmedField(ev, "repo");
  if (!repo) return null;
  const active = typeof ev.activeSlots === "number" && ev.activeSlots >= 0 ? ev.activeSlots : 0;
  const maxC = Math.max(
    1,
    typeof ev.maxConcurrent === "number" && ev.maxConcurrent > 0 ? ev.maxConcurrent : 1,
  );
  return { repo, saturated: active >= maxC };
}

export function findSaturatedRepos(events: readonly Record<string, unknown>[]): {
  readonly repos: readonly string[];
  readonly peakRate: number;
} {
  const byRepo = new Map<string, { samples: number; saturated: number }>();
  for (const ev of events) {
    const sample = readRepoConcurrencySample(ev);
    if (!sample) continue;
    const bucket = byRepo.get(sample.repo) ?? { samples: 0, saturated: 0 };
    bucket.samples += 1;
    if (sample.saturated) bucket.saturated += 1;
    byRepo.set(sample.repo, bucket);
  }
  const repos: string[] = [];
  let peakRate = 0;
  for (const [repo, b] of byRepo) {
    const rate = b.samples > 0 ? b.saturated / b.samples : 0;
    if (rate > 0.5) {
      repos.push(repo);
      if (rate > peakRate) peakRate = rate;
    }
  }
  repos.sort((a, b) => a.localeCompare(b));
  return { repos, peakRate };
}

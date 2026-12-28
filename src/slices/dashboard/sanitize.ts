import { compactObject } from "../../shared/guards.ts";
import type { ComputedKpiRollup, KpiRollup } from "../../shared/kpi-types.ts";
import { sanitizeReviewChecks } from "../../shared/review-checks.ts";
import type {
  BottleneckFinding,
  BottlenecksReport,
  FleetStatusReport,
  PerfBudgetOffender,
  RepoFleetStatus,
  TraceQueryReport,
} from "../../shared/types.ts";
import { asRecord, collectRecords, optTrimmed, toStr, toStrArray } from "./coerce.ts";
import { toFiniteNumber, toNullableFiniteNumber } from "./formatters.ts";
import {
  sanitizeEvidence,
  sanitizeMainRedByRepo,
  sanitizePrTimestamps,
  sanitizeRunnerQueueWait,
  sanitizeUnattendedMergeDemotions,
} from "./sanitize-conventions.ts";
import { sanitizeDevExRollupFields } from "./sanitize-devex.ts";
import { sanitizePrSignals, sanitizeWorkStatusIssues } from "./sanitize-needs-you.ts";
import {
  sanitizeBudgetState,
  sanitizeHarnessProblemsReport,
  sanitizeWorktreeReport,
} from "./sanitize-reports.ts";
import { buildSanitizedSpendBreakdown, sanitizeSpendBreakdowns } from "./sanitize-spend.ts";

export { sanitizeBudgetState, sanitizeWorktreeReport };

function toFiniteNumberArray(value: unknown): readonly number[] {
  if (!Array.isArray(value)) return Object.freeze([]);
  return Object.freeze(
    value.filter((v): v is number => typeof v === "number" && Number.isFinite(v)),
  );
}

function sanitizeAutonomousMerge(
  auto: Record<string, unknown>,
): ComputedKpiRollup["autonomousMerge"] {
  const totalMerges = toFiniteNumber(auto.totalMerges);
  const autonomousMerges = toFiniteNumber(auto.autonomousMerges);
  const humanAssistedMerges = toFiniteNumber(
    auto.humanAssistedMerges,
    Math.max(0, totalMerges - autonomousMerges),
  );
  const autonomousMergeShare = toFiniteNumber(auto.autonomousMergeShare);
  const laneEligibleMerges = toFiniteNumber(auto.laneEligibleMerges, totalMerges);
  const laneEligibleAutonomousMerges = toFiniteNumber(
    auto.laneEligibleAutonomousMerges,
    autonomousMerges,
  );
  const laneEligibleManualMerges = toFiniteNumber(
    auto.laneEligibleManualMerges,
    Math.max(0, laneEligibleMerges - laneEligibleAutonomousMerges),
  );
  const humanAuthoredMerges = toFiniteNumber(
    auto.humanAuthoredMerges,
    Math.max(0, totalMerges - laneEligibleMerges),
  );
  const laneEligibleAutonomousMergeShare = toFiniteNumber(
    auto.laneEligibleAutonomousMergeShare,
    autonomousMergeShare,
  );
  return Object.freeze({
    totalMerges,
    autonomousMerges,
    humanAssistedMerges,
    autonomousMergeShare,
    laneEligibleMerges,
    laneEligibleAutonomousMerges,
    laneEligibleManualMerges,
    humanAuthoredMerges,
    laneEligibleAutonomousMergeShare,
  });
}

export function sanitizeKpiRollup(raw: KpiRollup, fallbackObservedAt: string): ComputedKpiRollup {
  const r = asRecord(raw);
  const lead = asRecord(r.e2eLeadTime);
  const skip = asRecord(r.workflowSkipRepeat);
  const churn = asRecord(r.prCiHoldChurn);
  const mq = asRecord(r.mergeQueue);
  const conc = asRecord(r.concurrencySaturation);
  const tok = asRecord(r.tokenUsage);
  const perf = asRecord(r.perfBudget);
  const devexFields = sanitizeDevExRollupFields(r);
  const spendBreakdowns = sanitizeSpendBreakdowns(r);

  return Object.freeze({
    schemaVersion: 1 as const,
    generatedAt: toStr(r.generatedAt, fallbackObservedAt) || fallbackObservedAt,
    e2eLeadTime: Object.freeze({
      count: toFiniteNumber(lead.count),
      p50Ms: toNullableFiniteNumber(lead.p50Ms),
      p90Ms: toNullableFiniteNumber(lead.p90Ms),
      minMs: toNullableFiniteNumber(lead.minMs),
      maxMs: toNullableFiniteNumber(lead.maxMs),
    }),
    workflowSkipRepeat: Object.freeze({
      totalRuns: toFiniteNumber(skip.totalRuns),
      skippedRuns: toFiniteNumber(skip.skippedRuns),
      skipRate: toFiniteNumber(skip.skipRate),
      repeatRuns: toFiniteNumber(skip.repeatRuns),
      repeatRate: toFiniteNumber(skip.repeatRate),
    }),
    prCiHoldChurn: Object.freeze({
      totalPrs: toFiniteNumber(churn.totalPrs),
      ciHoldEvents: toFiniteNumber(churn.ciHoldEvents),
      rechecksAfterHold: toFiniteNumber(churn.rechecksAfterHold),
      churnRate: toFiniteNumber(churn.churnRate),
    }),
    mergeQueue: Object.freeze({
      enqueuedCount: toFiniteNumber(mq.enqueuedCount),
      evictedCount: toFiniteNumber(mq.evictedCount),
      evictionRate: toFiniteNumber(mq.evictionRate),
      residencyP50Ms: toNullableFiniteNumber(mq.residencyP50Ms),
      residencyP90Ms: toNullableFiniteNumber(mq.residencyP90Ms),
    }),
    concurrencySaturation: Object.freeze({
      samples: toFiniteNumber(conc.samples),
      maxActiveSlots: toFiniteNumber(conc.maxActiveSlots),
      maxConcurrent: toFiniteNumber(conc.maxConcurrent),
      avgUtilization: toFiniteNumber(conc.avgUtilization),
      saturatedCount: toFiniteNumber(conc.saturatedCount),
      saturationRate: toFiniteNumber(conc.saturationRate),
    }),
    tokenUsage: Object.freeze({
      totalInputTokens: toFiniteNumber(tok.totalInputTokens),
      totalOutputTokens: toFiniteNumber(tok.totalOutputTokens),
      totalCacheReadTokens: toFiniteNumber(tok.totalCacheReadTokens),
      totalCacheCreationTokens: toFiniteNumber(tok.totalCacheCreationTokens),
      totalReasoningTokens: toFiniteNumber(tok.totalReasoningTokens),
      peakLegTokens: toFiniteNumber(tok.peakLegTokens),
      peakRunTokens: toFiniteNumber(tok.peakRunTokens),
      totalCostUsd: Math.max(0, toFiniteNumber(tok.totalCostUsd)),
      meteredCostUsd: Math.max(
        0,
        toFiniteNumber(tok.meteredCostUsd, Math.max(0, toFiniteNumber(tok.totalCostUsd))),
      ),
      subscriptionIncludedCostUsd: Math.max(0, toFiniteNumber(tok.subscriptionIncludedCostUsd)),
    }),
    autonomousMerge: sanitizeAutonomousMerge(asRecord(r.autonomousMerge)),
    ...devexFields,
    perfBudget: Object.freeze({
      checksCount: toFiniteNumber(perf.checksCount),
      budgetBreaches: toFiniteNumber(perf.budgetBreaches),
      maxDurationMs: toNullableFiniteNumber(perf.maxDurationMs),
      p95DurationMs: toNullableFiniteNumber(perf.p95DurationMs),
      budgetMs: toFiniteNumber(perf.budgetMs, 300_000),
    }),
    ...spendBreakdowns,
  });
}

function sanitizeVerdict(raw: unknown): RepoFleetStatus["verdicts"][number] {
  const verdict = asRecord(raw);
  const lists =
    verdict.status === "BLOCKED"
      ? { tier: toStr(verdict.tier, "unknown"), reasons: toStrArray(verdict.reasons) }
      : verdict.status === "READY"
        ? {}
        : { pendingChecks: toStrArray(verdict.pendingChecks) };
  return { ...verdict, ...lists } as RepoFleetStatus["verdicts"][number];
}

function sanitizeDraftPrNumbers(raw: unknown): Pick<RepoFleetStatus, "draftPrNumbers"> {
  return Array.isArray(raw) ? { draftPrNumbers: toFiniteNumberArray(raw) } : {};
}

export function sanitizeFleetStatus(
  raw: FleetStatusReport,
  fallbackObservedAt: string,
): FleetStatusReport {
  const r = asRecord(raw);
  const sum = asRecord(r.summary);
  const rawRepos = Array.isArray(r.repositories) ? r.repositories : [];

  const repositories: readonly RepoFleetStatus[] = Object.freeze(
    rawRepos.map((entry) => {
      const repo = asRecord(entry);
      const demotions = sanitizeUnattendedMergeDemotions(repo.unattendedMergeDemotions);
      const prTimestamps = sanitizePrTimestamps(repo.prTimestamps);
      const prSignals = sanitizePrSignals(repo.prSignals);
      const workStatusIssues = sanitizeWorkStatusIssues(repo.workStatusIssues);
      const oldestPrAgeMs = toNullableFiniteNumber(repo.oldestPrAgeMs);
      const stalePrCount = toFiniteNumber(repo.stalePrCount);
      return Object.freeze({
        repository: toStr(repo.repository, "unknown"),
        observedAt: toStr(repo.observedAt, fallbackObservedAt),
        ...sanitizeEvidence(repo),
        ...sanitizeReviewChecks(repo.reviewCheckCounts),
        prCount: toFiniteNumber(repo.prCount),
        readyCount: toFiniteNumber(repo.readyCount),
        waitingCount: toFiniteNumber(repo.waitingCount),
        blockedCount: toFiniteNumber(repo.blockedCount),
        frontierPr: toNullableFiniteNumber(repo.frontierPr),
        ciRegressions: toFiniteNumberArray(repo.ciRegressions),
        ownerGatePendingPrs: toFiniteNumberArray(repo.ownerGatePendingPrs),
        ...sanitizeDraftPrNumbers(repo.draftPrNumbers),
        openReadyIssues: toFiniteNumber(repo.openReadyIssues),
        activeWipSlots: toFiniteNumber(repo.activeWipSlots),
        maxConcurrent: toFiniteNumber(repo.maxConcurrent),
        ...(oldestPrAgeMs === null ? {} : { oldestPrAgeMs }),
        ...(stalePrCount > 0 ? { stalePrCount } : {}),
        ...(demotions ? { unattendedMergeDemotions: demotions } : {}),
        ...(prTimestamps ? { prTimestamps } : {}),
        ...(prSignals ? { prSignals } : {}),
        ...(workStatusIssues ? { workStatusIssues } : {}),
        verdicts: Array.isArray(repo.verdicts) ? repo.verdicts.map(sanitizeVerdict) : [],
      });
    }),
  );

  return Object.freeze({
    schemaVersion: 1 as const,
    observedAt: toStr(r.observedAt, fallbackObservedAt) || fallbackObservedAt,
    summary: Object.freeze({
      repoCount: toFiniteNumber(sum.repoCount, repositories.length),
      totalPrs: toFiniteNumber(sum.totalPrs),
      readyPrs: toFiniteNumber(sum.readyPrs),
      waitingPrs: toFiniteNumber(sum.waitingPrs),
      blockedPrs: toFiniteNumber(sum.blockedPrs),
      ciRegressions: toFiniteNumber(sum.ciRegressions),
      ownerGatePendingPrs: toFiniteNumber(sum.ownerGatePendingPrs),
    }),
    repositories,
  });
}

const VALID_SEVERITIES = new Set<BottleneckFinding["severity"]>(["high", "medium", "low"]);

function toOptionalPositive(value: unknown): number | undefined {
  const num = toNullableFiniteNumber(value);
  return num !== null && num > 0 ? num : undefined;
}

function toOptionalNonNegative(value: unknown): number | undefined {
  const num = toNullableFiniteNumber(value);
  return num !== null && num >= 0 ? num : undefined;
}

function sanitizeSinglePerfOffender(rec: Record<string, unknown>): PerfBudgetOffender | null {
  const durationMs = toOptionalNonNegative(rec.durationMs);
  if (durationMs === undefined) return null;
  const budgetMs = toOptionalPositive(rec.budgetMs);
  const url = optTrimmed(rec.url);
  const recordKind: PerfBudgetOffender["recordKind"] =
    rec.recordKind === "job" || rec.recordKind === "run" ? rec.recordKind : undefined;
  const queueWaitMs = toOptionalNonNegative(rec.queueWaitMs);
  const interJobHopWaitMs = toOptionalNonNegative(rec.interJobHopWaitMs);
  const recordedAt = optTrimmed(rec.recordedAt);
  return Object.freeze({
    job: toStr(rec.job, "unknown-check") || "unknown-check",
    repository: toStr(rec.repository, "unknown") || "unknown",
    durationMs,
    ...compactObject({
      budgetMs,
      url,
      recordKind,
      queueWaitMs,
      interJobHopWaitMs,
      recordedAt,
    }),
  });
}

function sanitizePerfOffenders(raw: unknown): readonly PerfBudgetOffender[] | undefined {
  return Array.isArray(raw) ? collectRecords(raw, sanitizeSinglePerfOffender) : undefined;
}

export function sanitizeBottlenecksReport(
  raw: BottlenecksReport,
  fallbackObservedAt: string,
): BottlenecksReport {
  const r = asRecord(raw);
  const rawItems = Array.isArray(r.bottlenecks) ? r.bottlenecks : [];
  const bottlenecks = Object.freeze(
    rawItems.map((entry) => {
      const item = asRecord(entry);
      const sev = VALID_SEVERITIES.has(item.severity as BottleneckFinding["severity"])
        ? (item.severity as BottleneckFinding["severity"])
        : "low";
      return Object.freeze({
        id: toStr(item.id, "finding"),
        category: toStr(item.category, "pr-blocker") as BottleneckFinding["category"],
        severity: sev,
        summary: toStr(item.summary),
        metricValue: toFiniteNumber(item.metricValue),
        ...compactObject({
          repository: typeof item.repository === "string" ? item.repository : undefined,
          metric: typeof item.metric === "string" ? item.metric : undefined,
          threshold: toNullableFiniteNumber(item.threshold) ?? undefined,
          topOffenders: sanitizePerfOffenders(item.topOffenders),
        }),
      });
    }),
  );

  const mainRedDurationMs = toNullableFiniteNumber(r.mainRedDurationMs);
  const mainRedByRepo = sanitizeMainRedByRepo(r.mainRedByRepo);
  const incompleteRepos = toStrArray(
    Array.isArray(r.mainRedIncompleteRepos) ? r.mainRedIncompleteRepos : r.incompleteRepos,
  );
  const runnerQueueWait = sanitizeRunnerQueueWait(r.runnerQueueWait);
  const harnessProblems = sanitizeHarnessProblemsReport(r.harnessProblems);
  const kpiRollup = sanitizeKpiRollup(r.kpiRollup as KpiRollup, fallbackObservedAt);

  return Object.freeze({
    schemaVersion: 1 as const,
    observedAt: toStr(r.observedAt, fallbackObservedAt) || fallbackObservedAt,
    kpiRollup,
    bottlenecks,
    ...(mainRedDurationMs !== null && mainRedDurationMs >= 0
      ? { mainRedDurationMs }
      : r.mainRedDurationMs === null
        ? { mainRedDurationMs: null }
        : {}),
    ...(Array.isArray(r.mainRedByRepo) ? { mainRedByRepo } : {}),
    ...(incompleteRepos.length > 0
      ? { mainRedIncompleteRepos: incompleteRepos, incompleteRepos }
      : {}),
    ...compactObject({ runnerQueueWait, harnessProblems }),
    spendBreakdown: buildSanitizedSpendBreakdown(kpiRollup),
    wasteSummary: kpiRollup.wasteSummary,
  });
}

function sanitizeTraceSpan(spEntry: unknown) {
  const sp = asRecord(spEntry);
  return Object.freeze({
    spanId: toStr(sp.spanId),
    parentSpanId: typeof sp.parentSpanId === "string" ? sp.parentSpanId : null,
    name: toStr(sp.name, "span"),
    stage: toStr(sp.stage),
    lane: toStr(sp.lane),
    status: toStr(sp.status, "unknown"),
    durationMs: toNullableFiniteNumber(sp.durationMs),
    recordedAt: toStr(sp.recordedAt),
    ...compactObject({
      repository: optTrimmed(sp.repository),
      runId: optTrimmed(sp.runId),
      entityKind: typeof sp.entityKind === "string" ? sp.entityKind : undefined,
      entityId: typeof sp.entityId === "string" ? sp.entityId : undefined,
    }),
  });
}

export function sanitizeTraceReport(
  raw: TraceQueryReport,
  fallbackObservedAt: string,
): TraceQueryReport {
  const r = asRecord(raw);
  const rawTraces = Array.isArray(r.traces) ? r.traces : [];
  const traces = Object.freeze(
    rawTraces.map((entry) => {
      const tr = asRecord(entry);
      const rawSpans = Array.isArray(tr.spans) ? tr.spans : [];
      const spans = Object.freeze(rawSpans.map(sanitizeTraceSpan));
      const orphanCount = toNullableFiniteNumber(tr.orphanedParentCount);
      return Object.freeze({
        traceId: toStr(tr.traceId),
        entityKind: typeof tr.entityKind === "string" ? tr.entityKind : null,
        entityId: typeof tr.entityId === "string" ? tr.entityId : null,
        spanCount: toFiniteNumber(tr.spanCount, spans.length),
        ...(orphanCount !== null && orphanCount > 0 ? { orphanedParentCount: orphanCount } : {}),
        spans,
      });
    }),
  );

  const diag = asRecord(r.diagnostics);
  const hasDiag =
    r.diagnostics !== undefined && r.diagnostics !== null && typeof r.diagnostics === "object";
  return Object.freeze({
    schemaVersion: 1 as const,
    observedAt: toStr(r.observedAt, fallbackObservedAt) || fallbackObservedAt,
    ...(hasDiag
      ? {
          diagnostics: Object.freeze({
            selfParentedCount: toFiniteNumber(diag.selfParentedCount),
            orphanedParentCount: toFiniteNumber(diag.orphanedParentCount),
          }),
        }
      : {}),
    traces,
  });
}

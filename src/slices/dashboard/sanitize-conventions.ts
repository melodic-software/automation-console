import { trimTrailingSlashes } from "../../shared/guards.ts";
import { deriveOuterLoopAdoption } from "../../shared/kpi-types.ts";
import type {
  CollectionStatus,
  CollectorErrorEntry,
  CollectorMetadata,
  DiscoveredLabel,
  DiscoveredWorkflow,
  MainRedInterval,
  PrTimestampInput,
  RepoConventionSummary,
  RepoMainRedBreakdown,
  RunnerQueueWaitSummary,
  UnattendedMergeDemotion,
} from "../../shared/types.ts";
import {
  asRecord,
  collectRecords,
  isExplicitTrue,
  optTrimmed,
  toStr,
  toStrArray,
} from "./coerce.ts";
import { toFiniteNumber, toNullableFiniteNumber } from "./formatters.ts";
import { sanitizeOuterLoopFlags } from "./sanitize-devex.ts";

function sanitizeDiscoveredWorkflow(w: Record<string, unknown>): DiscoveredWorkflow | null {
  const fileName = toStr(w.fileName).trim();
  const stem = toStr(w.stem).trim();
  if (!fileName || !stem) return null;
  return {
    path: toStr(w.path).trim() || `.github/workflows/${fileName}`,
    fileName,
    stem,
    name: toStr(w.name, stem),
    state: toStr(w.state, "active"),
  };
}

function sanitizeDiscoveredLabel(l: Record<string, unknown>): DiscoveredLabel | null {
  const name = toStr(l.name).trim();
  if (!name) return null;
  const description = toStr(l.description).trim();
  return { name, ...(description ? { description } : {}) };
}

function optHttpUrl(value: unknown): string | undefined {
  const url = optTrimmed(value);
  return url && /^https?:\/\//iu.test(url) ? url : undefined;
}

function optNullableTrimmed(value: unknown): string | null | undefined {
  if (value === null) return null;
  return optTrimmed(value);
}

function optStrArray(value: unknown): readonly string[] | undefined {
  return Array.isArray(value) ? toStrArray(value) : undefined;
}

function sanitizeSingleRepoConvention(entry: unknown): RepoConventionSummary {
  const r = asRecord(entry);
  const explicitEnabledStages = optStrArray(r.explicitEnabledStages);
  const explicitDisabledStages = optStrArray(r.explicitDisabledStages);
  const declaredCapabilities = optStrArray(r.declaredCapabilities);
  const discoveredWorkflows = Array.isArray(r.discoveredWorkflows)
    ? collectRecords(r.discoveredWorkflows, sanitizeDiscoveredWorkflow)
    : undefined;
  const discoveredLabels = Array.isArray(r.discoveredLabels)
    ? collectRecords(r.discoveredLabels, sanitizeDiscoveredLabel)
    : undefined;
  const workStatusField = optTrimmed(r.workStatusField);
  const investigationBranchPrefix = optTrimmed(r.investigationBranchPrefix);
  const enabledStages = toStrArray(r.enabledStages);
  const disabledStages = toStrArray(r.disabledStages);
  const hasPolicyFile = isExplicitTrue(r.hasPolicyFile);
  const outerLoop = deriveOuterLoopAdoption({
    enabledStages,
    disabledStages,
    explicitEnabledStages,
    declaredCapabilities,
    ...(discoveredWorkflows ? { discoveredWorkflows } : {}),
    hasPolicyFile,
    existing: sanitizeOuterLoopFlags(r.outerLoop),
  });
  return Object.freeze({
    repository: toStr(r.repository, "unknown"),
    hasAutomationConfig: isExplicitTrue(r.hasAutomationConfig),
    configValid: isExplicitTrue(r.configValid),
    configError: optTrimmed(r.configError) ?? null,
    enabledStages,
    disabledStages,
    ...(explicitEnabledStages ? { explicitEnabledStages } : {}),
    ...(explicitDisabledStages ? { explicitDisabledStages } : {}),
    ...(declaredCapabilities ? { declaredCapabilities } : {}),
    ...(workStatusField ? { workStatusField } : {}),
    ...(investigationBranchPrefix ? { investigationBranchPrefix } : {}),
    ...(discoveredWorkflows ? { discoveredWorkflows } : {}),
    ...(discoveredLabels ? { discoveredLabels } : {}),
    ...(hasPolicyFile ? { hasPolicyFile: true } : {}),
    outerLoop,
    conwipEnabled: isExplicitTrue(r.conwipEnabled),
    conwipLowWater: toNullableFiniteNumber(r.conwipLowWater),
    conwipHighWater: toNullableFiniteNumber(r.conwipHighWater),
    defaultAdapter: toStr(r.defaultAdapter, "none") || "none",
    configuredReviewers: toStrArray(r.configuredReviewers),
    executionMode: toStr(r.executionMode, "none") || "none",
  });
}

export function sanitizeRepoConventions(
  raw: readonly RepoConventionSummary[],
): readonly RepoConventionSummary[] {
  if (!Array.isArray(raw)) return Object.freeze([]);
  return Object.freeze(raw.map(sanitizeSingleRepoConvention));
}

const VALID_DISCOVERY_MODES = new Set([
  "org",
  "user",
  "enterprise",
  "multi",
  "configured",
  "offline",
]);

function sanitizeCollection(raw: unknown): CollectionStatus | null {
  const r = asRecord(raw);
  const pollIntervalMs = toNullableFiniteNumber(r.pollIntervalMs);
  if (pollIntervalMs === null) return null;
  const effective = toNullableFiniteNumber(r.effectivePollIntervalMs);
  const base = {
    pollIntervalMs,
    ...(effective !== null && effective > 0 ? { effectivePollIntervalMs: effective } : {}),
    budgetReserve: toFiniteNumber(r.budgetReserve),
    source: r.source === "app" ? ("app" as const) : ("config" as const),
    message: toStr(r.message),
    ...(typeof r.updatedAt === "string" ? { updatedAt: r.updatedAt } : {}),
  };
  if (r.state === "paused") {
    return Object.freeze({ ...base, state: "paused" as const, enabled: false as const });
  }
  if (r.state === "budget-reserve") {
    return Object.freeze({
      ...base,
      state: "budget-reserve" as const,
      enabled: true as const,
      ...(typeof r.resumeAt === "string" ? { resumeAt: r.resumeAt } : {}),
    });
  }
  if (r.state === "active") {
    return Object.freeze({ ...base, state: "active" as const, enabled: true as const });
  }
  return null;
}

function sanitizeCollectorExtras(r: Record<string, unknown>): Partial<CollectorMetadata> {
  const pollIntervalMs = toNullableFiniteNumber(r.pollIntervalMs);
  const cycleCount = toNullableFiniteNumber(r.cycleCount);
  const org = optTrimmed(r.org);
  const webBaseUrl = trimTrailingSlashes(optHttpUrl(r.webBaseUrl) ?? "");
  const tokenSource = optTrimmed(r.tokenSource);
  return {
    ...(typeof r.startedAt === "string" ? { startedAt: r.startedAt } : {}),
    ...(typeof r.latestEventAt === "string" ? { latestEventAt: r.latestEventAt } : {}),
    ...(typeof r.completedAt === "string" ? { completedAt: r.completedAt } : {}),
    ...(typeof r.lastCycleAt === "string" ? { lastCycleAt: r.lastCycleAt } : {}),
    ...(typeof r.lastSuccessAt === "string" ? { lastSuccessAt: r.lastSuccessAt } : {}),
    ...(typeof r.since === "string" ? { since: r.since } : {}),
    ...(typeof r.cacheEntries === "number" ? { cacheEntries: toFiniteNumber(r.cacheEntries) } : {}),
    ...(org ? { org } : {}),
    ...(webBaseUrl ? { webBaseUrl } : {}),
    ...(pollIntervalMs !== null && pollIntervalMs > 0 ? { pollIntervalMs } : {}),
    ...(tokenSource ? { tokenSource } : {}),
    ...(cycleCount === null ? {} : { cycleCount }),
  };
}

function sanitizeEventSource(value: unknown): Pick<CollectorMetadata, "eventSource"> {
  const { state, lastEventAt, reconnectCount, lastError } = asRecord(value);
  if (
    state !== "disabled" &&
    state !== "connecting" &&
    state !== "connected" &&
    state !== "reconnecting" &&
    state !== "error"
  )
    return {};
  if (
    typeof reconnectCount !== "number" ||
    !Number.isSafeInteger(reconnectCount) ||
    reconnectCount < 0
  )
    return {};
  return {
    eventSource: {
      state,
      reconnectCount,
      lastEventAt: optTrimmed(lastEventAt) ?? null,
      lastError: optTrimmed(lastError) ?? null,
    },
  };
}

export function sanitizeCollectorMetadata(raw: CollectorMetadata): CollectorMetadata {
  const r = asRecord(raw);
  const mode = VALID_DISCOVERY_MODES.has(String(r.discoveryMode))
    ? (r.discoveryMode as CollectorMetadata["discoveryMode"])
    : "configured";
  const errors = collectRecords(
    r.errors,
    (e): CollectorErrorEntry => ({
      repository: toStr(e.repository, "*"),
      message: toStr(e.message, "unknown error"),
      ...(isExplicitTrue(e.fatal) ? { fatal: true } : {}),
    }),
  );
  const collection = sanitizeCollection(r.collection);
  return Object.freeze({
    discoveryMode: mode,
    ...sanitizeEventSource(r.eventSource),
    ...(collection ? { collection } : {}),
    ...sanitizeCollectorExtras(r),
    ...(Array.isArray(r.historyLimits)
      ? {
          historyLimits: r.historyLimits.map((entry) => {
            const e = asRecord(entry);
            return { repository: toStr(e.repository), message: toStr(e.message) };
          }),
        }
      : {}),
    ...(r.durationsMs
      ? {
          durationsMs: Object.fromEntries(
            Object.entries(asRecord(r.durationsMs)).map(([k, v]) => [k, toFiniteNumber(v)]),
          ),
        }
      : {}),
    errors,
  });
}

function sanitizeMainRedInterval(rec: Record<string, unknown>): MainRedInterval | null {
  const startAt = toStr(rec.startAt).trim();
  const endAt = toStr(rec.endAt).trim();
  const spanMs = toNullableFiniteNumber(rec.durationMs);
  if (!startAt || !endAt || spanMs === null || spanMs < 0) return null;
  return { startAt, endAt, durationMs: Math.round(spanMs) };
}

function sanitizeSingleMainRedRepo(rec: Record<string, unknown>): RepoMainRedBreakdown | null {
  const repository = toStr(rec.repository).trim();
  const durationMs = toNullableFiniteNumber(rec.durationMs);
  if (!repository || durationMs === null || durationMs < 0) return null;
  const currentlyRed = typeof rec.currentlyRed === "boolean" ? rec.currentlyRed : undefined;
  const rollsOffAt = optNullableTrimmed(rec.rollsOffAt);
  const nextRollOffAt = optNullableTrimmed(rec.nextRollOffAt);
  return {
    repository,
    durationMs: Math.round(durationMs),
    intervals: collectRecords(rec.intervals, sanitizeMainRedInterval),
    ...(currentlyRed === undefined ? {} : { currentlyRed }),
    ...(rollsOffAt === undefined ? {} : { rollsOffAt }),
    ...(nextRollOffAt === undefined ? {} : { nextRollOffAt }),
  };
}

export function sanitizeMainRedByRepo(raw: unknown): readonly RepoMainRedBreakdown[] {
  return collectRecords(
    raw,
    sanitizeSingleMainRedRepo,
    (a, b) => b.durationMs - a.durationMs || a.repository.localeCompare(b.repository),
  );
}

export function sanitizeRunnerQueueWait(raw: unknown): RunnerQueueWaitSummary | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const rec = asRecord(raw);
  const sampleCount = toNullableFiniteNumber(rec.sampleCount);
  if (sampleCount === null || sampleCount < 0) return undefined;
  const hopSampleCount = toNullableFiniteNumber(rec.hopSampleCount);
  return Object.freeze({
    sampleCount: Math.round(sampleCount),
    breachCount: Math.max(0, Math.round(toFiniteNumber(rec.breachCount))),
    p50Ms: toNullableFiniteNumber(rec.p50Ms),
    p95Ms: toNullableFiniteNumber(rec.p95Ms),
    maxMs: toNullableFiniteNumber(rec.maxMs),
    thresholdMs: toFiniteNumber(rec.thresholdMs, 300_000),
    sustained: isExplicitTrue(rec.sustained),
    ...(hopSampleCount !== null && hopSampleCount >= 0
      ? {
          hopSampleCount: Math.round(hopSampleCount),
          p50HopWaitMs: toNullableFiniteNumber(rec.p50HopWaitMs),
          p95HopWaitMs: toNullableFiniteNumber(rec.p95HopWaitMs),
          maxHopWaitMs: toNullableFiniteNumber(rec.maxHopWaitMs),
        }
      : {}),
  });
}

function sanitizeSingleDemotion(rec: Record<string, unknown>): UnattendedMergeDemotion | null {
  const num = toNullableFiniteNumber(rec.number);
  if (num === null || num <= 0) return null;
  const url = optHttpUrl(rec.url);
  const createdAt = optTrimmed(rec.createdAt);
  return {
    number: Math.trunc(num),
    signal: toStr(rec.signal, "unknown").trim() || "unknown",
    sha: toStr(rec.sha).trim(),
    title: toStr(rec.title, `Demotion #${Math.trunc(num)}`),
    ...(url ? { url } : {}),
    ...(createdAt ? { createdAt } : {}),
  };
}

export function sanitizeUnattendedMergeDemotions(
  raw: unknown,
): readonly UnattendedMergeDemotion[] | undefined {
  const out = collectRecords(raw, sanitizeSingleDemotion);
  return out.length > 0 ? out : undefined;
}

function sanitizePrTimestampEntry(rec: Record<string, unknown>): PrTimestampInput | null {
  const num = toNullableFiniteNumber(rec.number);
  if (num === null || num <= 0) return null;
  const createdAt = optTrimmed(rec.createdAt);
  const updatedAt = optTrimmed(rec.updatedAt);
  const title = optTrimmed(rec.title);
  const url = optHttpUrl(rec.url);
  return {
    number: Math.trunc(num),
    ...(createdAt ? { createdAt } : {}),
    ...(updatedAt ? { updatedAt } : {}),
    ...(title ? { title } : {}),
    ...(url ? { url } : {}),
  };
}

export function sanitizePrTimestamps(raw: unknown): readonly PrTimestampInput[] | undefined {
  const out = collectRecords(raw, sanitizePrTimestampEntry);
  return out.length > 0 ? out : undefined;
}

export function sanitizeEvidence(repo: Record<string, unknown>) {
  return {
    ...(isExplicitTrue(repo.stale) ? { stale: true } : {}),
    ...(isExplicitTrue(repo.defaultLimit) ? { defaultLimit: true } : {}),
    ...(typeof repo.lastSuccessAt === "string" ? { lastSuccessAt: repo.lastSuccessAt } : {}),
    ...(Array.isArray(repo.gaps)
      ? {
          gaps: repo.gaps.map((entry) => {
            const g = asRecord(entry);
            return {
              source: toStr(g.source),
              reason: toStr(g.reason),
              ...(typeof g.pr === "number" && Number.isSafeInteger(g.pr) ? { pr: g.pr } : {}),
            };
          }),
        }
      : {}),
  };
}

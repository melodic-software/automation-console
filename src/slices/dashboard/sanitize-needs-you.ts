import { type HandoffCheckpoint, normalizeWorkStatus } from "../../shared/dossier-lifecycle.ts";
import { compactObject, isPlainObject } from "../../shared/guards.ts";
import type {
  HostSystemdSnapshot,
  HostSystemdUnitStatus,
  LocalCapacitySnapshot,
} from "../../shared/host-health-types.ts";
import { extractRawItemLabels } from "../../shared/needs-you-extractors.ts";
import {
  extractHumanGateLabels,
  type PrSignalMetadata,
  type WorkStatusIssueSignal,
} from "../../shared/needs-you-signals.ts";
import {
  collectRecords,
  isExplicitTrue,
  nonNegNum,
  optNonNegNum,
  optTrimmed,
  toStr,
  toStrArray,
} from "./coerce.ts";
import { toNullableFiniteNumber } from "./formatters.ts";

function optPositiveInt(value: unknown): number | undefined {
  const num = toNullableFiniteNumber(value);
  return num !== null && num > 0 ? Math.trunc(num) : undefined;
}

function optNonNegInt(value: unknown): number | null {
  const num = optNonNegNum(value);
  return num === null ? null : Math.trunc(num);
}

function resolveHumanGateLabels(
  rec: Record<string, unknown>,
  labels: PrSignalMetadata["labels"],
): readonly string[] {
  return Array.isArray(rec.humanGateLabels)
    ? toStrArray(rec.humanGateLabels)
    : extractHumanGateLabels(labels);
}

function sanitizeCheckpoint(raw: unknown): HandoffCheckpoint | undefined {
  if (!isPlainObject(raw)) return undefined;
  const kind = optTrimmed(raw.kind);
  if (!kind) return undefined;
  return Object.freeze({
    version: "v1" as const,
    kind,
    ...compactObject({
      checkpointId: optTrimmed(raw.checkpointId),
      phase: optTrimmed(raw.phase),
      reason: optTrimmed(raw.reason),
      requestedAction: optTrimmed(raw.requestedAction),
      branch: optTrimmed(raw.branch),
      linkedPrNumber: optPositiveInt(raw.linkedPrNumber),
      updatedAt: optTrimmed(raw.updatedAt),
    }),
  });
}

function sanitizePrSignalEntry(rec: Record<string, unknown>): PrSignalMetadata | null {
  const num = toNullableFiniteNumber(rec.number);
  if (num === null || num <= 0) return null;
  const labels = extractRawItemLabels(rec.labels);
  const humanGateLabels = resolveHumanGateLabels(rec, labels);
  const reviewRequestedLogins = toStrArray(rec.reviewRequestedLogins);
  const reviewRequestedTeams = toStrArray(rec.reviewRequestedTeams);
  return Object.freeze({
    number: Math.trunc(num),
    labels,
    humanGateLabels,
    reviewRequestedLogins,
    reviewRequestedTeams,
    hasDirectReviewRequest:
      isExplicitTrue(rec.hasDirectReviewRequest) ||
      reviewRequestedLogins.length > 0 ||
      reviewRequestedTeams.length > 0,
  });
}

function sanitizeTrustedIssueBodyFields(
  rec: Record<string, unknown>,
  allowBodySignals: boolean,
): Pick<WorkStatusIssueSignal, "dossierBranch" | "handoffCheckpoint" | "linkedPrNumber"> {
  if (!allowBodySignals) return {};
  return compactObject({
    dossierBranch: optTrimmed(rec.dossierBranch),
    handoffCheckpoint: sanitizeCheckpoint(rec.handoffCheckpoint),
    linkedPrNumber: optPositiveInt(rec.linkedPrNumber),
  });
}

function sanitizeWorkStatusIssueEntry(rec: Record<string, unknown>): WorkStatusIssueSignal | null {
  const num = toNullableFiniteNumber(rec.number);
  if (num === null || num <= 0) return null;
  const number = Math.trunc(num);
  const labels = extractRawItemLabels(rec.labels);
  const humanGateLabels = resolveHumanGateLabels(rec, labels);
  const rawWorkStatus = optTrimmed(rec.rawWorkStatus);
  const workStatus = normalizeWorkStatus(
    typeof rec.workStatus === "string" ? rec.workStatus : rawWorkStatus,
  );
  const authorTrusted = typeof rec.authorTrusted === "boolean" ? rec.authorTrusted : undefined;
  const bodyFields = sanitizeTrustedIssueBodyFields(rec, authorTrusted ?? true);
  const rawUrl = optTrimmed(rec.url);
  const url = rawUrl && /^https?:\/\//iu.test(rawUrl) ? rawUrl : undefined;

  return Object.freeze({
    number,
    title: toStr(rec.title, `Issue #${number}`),
    labels,
    humanGateLabels,
    workStatus,
    ...compactObject({ authorTrusted, rawWorkStatus }),
    ...bodyFields,
    ...compactObject({ url, updatedAt: optTrimmed(rec.updatedAt) }),
  });
}

/** Sanitize untrusted PR label and direct review-request signal records for dashboard rendering. */
export function sanitizePrSignals(raw: unknown): readonly PrSignalMetadata[] | undefined {
  const out = collectRecords(raw, sanitizePrSignalEntry);
  return out.length > 0 ? out : undefined;
}

/** Sanitize untrusted Work status issue signal records for dashboard rendering. */
export function sanitizeWorkStatusIssues(
  raw: unknown,
): readonly WorkStatusIssueSignal[] | undefined {
  const out = collectRecords(raw, sanitizeWorkStatusIssueEntry);
  return out.length > 0 ? out : undefined;
}

const VALID_CAPACITY_SOURCES = new Set<LocalCapacitySnapshot["source"]>([
  "linux-proc",
  "os-fallback",
  "injected",
]);

function sanitizeLocalCapacity(
  raw: unknown,
  fallbackObservedAt: string,
): LocalCapacitySnapshot | null {
  if (!isPlainObject(raw)) return null;
  const cpuCount = Math.max(1, Math.trunc(nonNegNum(raw.cpuCount)));
  const source = VALID_CAPACITY_SOURCES.has(raw.source as LocalCapacitySnapshot["source"])
    ? (raw.source as LocalCapacitySnapshot["source"])
    : "os-fallback";
  return Object.freeze({
    observedAt: optTrimmed(raw.observedAt) ?? fallbackObservedAt,
    cpuCount,
    loadAvg1m: nonNegNum(raw.loadAvg1m),
    cpuUtilizationRatio: Math.min(1, nonNegNum(raw.cpuUtilizationRatio)),
    memTotalBytes: Math.trunc(nonNegNum(raw.memTotalBytes)),
    memAvailableBytes: Math.trunc(nonNegNum(raw.memAvailableBytes)),
    memAvailableRatio: Math.min(1, nonNegNum(raw.memAvailableRatio)),
    worktreesPath: optTrimmed(raw.worktreesPath) ?? "",
    worktreesFreeBytes: optNonNegInt(raw.worktreesFreeBytes),
    tmpFreeBytes: optNonNegInt(raw.tmpFreeBytes),
    activeLocalAgents: Math.trunc(nonNegNum(raw.activeLocalAgents)),
    source,
  });
}

function sanitizeSystemdUnit(rec: Record<string, unknown>): HostSystemdUnitStatus | null {
  const unit = optTrimmed(rec.unit);
  if (!unit) return null;
  return Object.freeze({
    unit,
    kind: rec.kind === "timer" ? ("timer" as const) : ("service" as const),
    loadState: toStr(rec.loadState, "unknown"),
    activeState: toStr(rec.activeState, "unknown"),
    subState: toStr(rec.subState, "unknown"),
    unitFileState: toStr(rec.unitFileState, "unknown"),
    healthy: isExplicitTrue(rec.healthy),
    ...compactObject({
      activeSince: optTrimmed(rec.activeSince),
      nextElapse: optTrimmed(rec.nextElapse),
      result: optTrimmed(rec.result),
    }),
  });
}

function sanitizeHostSystemd(raw: unknown, fallbackObservedAt: string): HostSystemdSnapshot | null {
  if (!isPlainObject(raw)) return null;
  const reason = optTrimmed(raw.reason);
  return Object.freeze({
    available: isExplicitTrue(raw.available),
    observedAt: optTrimmed(raw.observedAt) ?? fallbackObservedAt,
    units: collectRecords(raw.units, sanitizeSystemdUnit),
    ...(reason ? { reason } : {}),
  });
}

/** Sanitize optional local host capacity and systemd health snapshots for dashboard views and /api/state. */
export function sanitizeHostObservability(
  rawLocalCapacity: unknown,
  rawHostSystemd: unknown,
  fallbackObservedAt: string,
): {
  readonly localCapacity?: LocalCapacitySnapshot;
  readonly hostSystemd?: HostSystemdSnapshot;
} {
  const localCapacity = sanitizeLocalCapacity(rawLocalCapacity, fallbackObservedAt);
  const hostSystemd = sanitizeHostSystemd(rawHostSystemd, fallbackObservedAt);
  return {
    ...(localCapacity ? { localCapacity } : {}),
    ...(hostSystemd ? { hostSystemd } : {}),
  };
}

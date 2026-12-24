import { type HandoffCheckpoint, normalizeWorkStatus } from "../../shared/dossier-lifecycle.ts";
import { isPlainObject } from "../../shared/guards.ts";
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
  asRecord,
  collectRecords,
  isExplicitTrue,
  nonNegNum,
  optTrimmed,
  toStr,
  toStrArray,
} from "./coerce.ts";
import { toNullableFiniteNumber } from "./formatters.ts";

function sanitizeCheckpoint(raw: unknown): HandoffCheckpoint | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const rec = asRecord(raw);
  const kind = optTrimmed(rec.kind);
  if (!kind) return undefined;
  const checkpointId = optTrimmed(rec.checkpointId);
  const phase = optTrimmed(rec.phase);
  const reason = optTrimmed(rec.reason);
  const requestedAction = optTrimmed(rec.requestedAction);
  const branch = optTrimmed(rec.branch);
  const updatedAt = optTrimmed(rec.updatedAt);
  const linkedPrRaw = toNullableFiniteNumber(rec.linkedPrNumber);
  const linkedPrNumber =
    linkedPrRaw !== null && linkedPrRaw > 0 ? Math.trunc(linkedPrRaw) : undefined;
  return Object.freeze({
    version: "v1" as const,
    kind,
    ...(checkpointId ? { checkpointId } : {}),
    ...(phase ? { phase } : {}),
    ...(reason ? { reason } : {}),
    ...(requestedAction ? { requestedAction } : {}),
    ...(branch ? { branch } : {}),
    ...(linkedPrNumber === undefined ? {} : { linkedPrNumber }),
    ...(updatedAt ? { updatedAt } : {}),
  });
}

function sanitizePrSignalEntry(rec: Record<string, unknown>): PrSignalMetadata | null {
  const num = toNullableFiniteNumber(rec.number);
  if (num === null || num <= 0) return null;
  const labels = extractRawItemLabels(rec.labels);
  const humanGateLabels = Array.isArray(rec.humanGateLabels)
    ? toStrArray(rec.humanGateLabels)
    : extractHumanGateLabels(labels);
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
  const dossierBranch = optTrimmed(rec.dossierBranch);
  const handoffCheckpoint = sanitizeCheckpoint(rec.handoffCheckpoint);
  const linkedPrRaw = toNullableFiniteNumber(rec.linkedPrNumber);
  const linkedPrNumber =
    linkedPrRaw !== null && linkedPrRaw > 0 ? Math.trunc(linkedPrRaw) : undefined;
  return {
    ...(dossierBranch ? { dossierBranch } : {}),
    ...(handoffCheckpoint ? { handoffCheckpoint } : {}),
    ...(linkedPrNumber === undefined ? {} : { linkedPrNumber }),
  };
}

function sanitizeWorkStatusIssueEntry(rec: Record<string, unknown>): WorkStatusIssueSignal | null {
  const num = toNullableFiniteNumber(rec.number);
  if (num === null || num <= 0) return null;
  const number = Math.trunc(num);
  const labels = extractRawItemLabels(rec.labels);
  const humanGateLabels = Array.isArray(rec.humanGateLabels)
    ? toStrArray(rec.humanGateLabels)
    : extractHumanGateLabels(labels);
  const rawWorkStatus = optTrimmed(rec.rawWorkStatus);
  const workStatus = normalizeWorkStatus(
    typeof rec.workStatus === "string" ? rec.workStatus : rawWorkStatus,
  );
  const authorTrusted = typeof rec.authorTrusted === "boolean" ? rec.authorTrusted : undefined;
  const bodyFields = sanitizeTrustedIssueBodyFields(rec, authorTrusted ?? true);
  const rawUrl = optTrimmed(rec.url);
  const url = rawUrl && /^https?:\/\//iu.test(rawUrl) ? rawUrl : undefined;
  const updatedAt = optTrimmed(rec.updatedAt);

  return Object.freeze({
    number,
    title: toStr(rec.title, `Issue #${number}`),
    labels,
    humanGateLabels,
    workStatus,
    ...(authorTrusted === undefined ? {} : { authorTrusted }),
    ...(rawWorkStatus ? { rawWorkStatus } : {}),
    ...bodyFields,
    ...(url ? { url } : {}),
    ...(updatedAt ? { updatedAt } : {}),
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
  const worktreesFreeRaw = toNullableFiniteNumber(raw.worktreesFreeBytes);
  const tmpFreeRaw = toNullableFiniteNumber(raw.tmpFreeBytes);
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
    worktreesFreeBytes:
      worktreesFreeRaw !== null && worktreesFreeRaw >= 0 ? Math.trunc(worktreesFreeRaw) : null,
    tmpFreeBytes: tmpFreeRaw !== null && tmpFreeRaw >= 0 ? Math.trunc(tmpFreeRaw) : null,
    activeLocalAgents: Math.trunc(nonNegNum(raw.activeLocalAgents)),
    source,
  });
}

function sanitizeSystemdUnit(rec: Record<string, unknown>): HostSystemdUnitStatus | null {
  const unit = optTrimmed(rec.unit);
  if (!unit) return null;
  const activeSince = optTrimmed(rec.activeSince);
  const nextElapse = optTrimmed(rec.nextElapse);
  const result = optTrimmed(rec.result);
  return Object.freeze({
    unit,
    kind: rec.kind === "timer" ? ("timer" as const) : ("service" as const),
    loadState: toStr(rec.loadState, "unknown"),
    activeState: toStr(rec.activeState, "unknown"),
    subState: toStr(rec.subState, "unknown"),
    unitFileState: toStr(rec.unitFileState, "unknown"),
    healthy: isExplicitTrue(rec.healthy),
    ...(activeSince ? { activeSince } : {}),
    ...(nextElapse ? { nextElapse } : {}),
    ...(result ? { result } : {}),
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

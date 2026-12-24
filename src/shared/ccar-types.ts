import { isPlainObject } from "./guards.ts";

interface CcarActiveLane {
  readonly machineId: string;
  readonly machineLabel: string;
  readonly side: string;
  readonly online: boolean;
  readonly account: string;
}

interface CcarPeerSummary {
  readonly machineId: string;
  readonly label: string;
  readonly online: boolean;
  readonly paused: boolean;
  readonly syncLagSeconds: number | null;
  readonly lastSeenAt: string | null;
  readonly versionDrift: boolean;
}

interface CcarAlertSummary {
  readonly account: string;
  readonly level: string;
  readonly percent: number | null;
  readonly threshold: number | null;
  readonly window: string;
  readonly bestSpare: string | null;
}

interface CcarBurnNowSummary {
  readonly email: string;
  readonly weeklyPercent: number | null;
  readonly headroomPercent: number | null;
  readonly weeklyResetsAt: string | null;
}

interface CcarStaleSummary {
  readonly email: string;
  readonly stalenessSeconds: number;
  readonly failureReason: string | null;
}

interface CcarRefreshErrorSummary {
  readonly email: string;
  readonly reason: string;
  readonly message: string | null;
  readonly recoveryHint: string | null;
}

export interface CcarHealthSnapshot {
  readonly available: boolean;
  readonly endpointUrl: string;
  readonly observedAt: string;
  readonly fromCache?: boolean | undefined;
  readonly error?: string | undefined;
  readonly machineId?: string | undefined;
  readonly machineLabel?: string | undefined;
  readonly localSide?: string | undefined;
  readonly version?: string | undefined;
  readonly activeLanes: readonly CcarActiveLane[];
  readonly peers: readonly CcarPeerSummary[];
  readonly alerts: readonly CcarAlertSummary[];
  readonly burnNow: readonly CcarBurnNowSummary[];
  readonly stale: readonly CcarStaleSummary[];
  readonly refreshErrors: readonly CcarRefreshErrorSummary[];
  readonly diagnosticsErrorCount: number;
  readonly notices: readonly string[];
  readonly nextCiPick: string | null;
  readonly refreshInProgress: boolean;
  readonly refreshLockedUntil: string | null;
}

function readStr(value: unknown, fallback = ""): string {
  return (typeof value === "string" && value.trim()) || fallback;
}

function readNullableStr(value: unknown): string | null {
  const s = readStr(value);
  return s === "" ? null : s;
}

function readNullableNum(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function readCount(value: unknown): number {
  const count = readNullableNum(value);
  return count !== null && count >= 0 ? Math.round(count) : 0;
}

function readBool(value: unknown): boolean {
  return typeof value === "boolean" && value;
}

function parseRows<T extends object>(
  raw: unknown,
  parseRow: (item: Record<string, unknown>) => T | null,
): readonly T[] {
  if (!Array.isArray(raw)) return Object.freeze([]);
  const rows: T[] = [];
  for (const item of raw) {
    const row = isPlainObject(item) ? parseRow(item) : null;
    if (row) rows.push(Object.freeze(row));
  }
  return Object.freeze(rows);
}

function parseActiveLane(item: Record<string, unknown>): CcarActiveLane | null {
  const account = readStr(item.account);
  if (account === "") return null;
  return {
    machineId: readStr(item.machineId, "local"),
    machineLabel: readStr(item.machineLabel, "This machine"),
    side: readStr(item.side, "local"),
    online: readBool(item.online),
    account,
  };
}

function parsePeer(item: Record<string, unknown>): CcarPeerSummary | null {
  const machineId = readStr(item.machineId);
  if (machineId === "") return null;
  return {
    machineId,
    label: readStr(item.label, machineId),
    online: readBool(item.online),
    paused: readBool(item.paused),
    syncLagSeconds: readNullableNum(item.syncLagSeconds),
    lastSeenAt: readNullableStr(item.lastSeenAt),
    versionDrift: readBool(item.versionDrift),
  };
}

function parseAlert(item: Record<string, unknown>): CcarAlertSummary | null {
  const account = readStr(item.account);
  if (account === "") return null;
  return {
    account,
    level: readStr(item.level, "warn"),
    percent: readNullableNum(item.percent),
    threshold: readNullableNum(item.threshold),
    window: readStr(item.window),
    bestSpare: readNullableStr(item.bestSpare),
  };
}

function parseBurnNow(item: Record<string, unknown>): CcarBurnNowSummary | null {
  const email = readStr(item.email);
  if (email === "") return null;
  return {
    email,
    weeklyPercent: readNullableNum(item.weeklyPercent),
    headroomPercent: readNullableNum(item.headroomPercent),
    weeklyResetsAt: readNullableStr(item.weeklyResetsAt),
  };
}

function parseStale(item: Record<string, unknown>): CcarStaleSummary | null {
  const email = readStr(item.email);
  if (email === "") return null;
  return {
    email,
    stalenessSeconds: readCount(item.stalenessSeconds),
    failureReason: readNullableStr(item.failureReason),
  };
}

function parseRefreshError(item: Record<string, unknown>): CcarRefreshErrorSummary | null {
  const email = readStr(item.email);
  const reason = readStr(item.reason);
  if (email === "" && reason === "") return null;
  return {
    email: email || "unknown",
    reason: reason || "unknown",
    message: readNullableStr(item.message),
    recoveryHint: readNullableStr(item.recoveryHint),
  };
}

export function createUnavailableCcarSnapshot(params: {
  readonly endpointUrl: string;
  readonly observedAt: string;
  readonly error: string;
}): CcarHealthSnapshot {
  return Object.freeze({
    available: false,
    endpointUrl: params.endpointUrl,
    observedAt: params.observedAt,
    error: params.error,
    activeLanes: Object.freeze([]),
    peers: Object.freeze([]),
    alerts: Object.freeze([]),
    burnNow: Object.freeze([]),
    stale: Object.freeze([]),
    refreshErrors: Object.freeze([]),
    diagnosticsErrorCount: 0,
    notices: Object.freeze([]),
    nextCiPick: null,
    refreshInProgress: false,
    refreshLockedUntil: null,
  });
}

export function normalizeCcarStatusPayload(params: {
  readonly raw: unknown;
  readonly endpointUrl: string;
  readonly observedAt: string;
  readonly fromCache?: boolean | undefined;
}): CcarHealthSnapshot {
  if (!isPlainObject(params.raw)) {
    return createUnavailableCcarSnapshot({
      endpointUrl: params.endpointUrl,
      observedAt: params.observedAt,
      error: "Invalid JSON payload from ccar /api/status",
    });
  }
  const obj = params.raw;
  const errorsObj = isPlainObject(obj.errors) ? obj.errors : {};
  const refreshObj = isPlainObject(obj.refresh) ? obj.refresh : {};
  const rawNotices = Array.isArray(obj.notices) ? obj.notices : [];
  const notices = Object.freeze(
    rawNotices.filter((n): n is string => typeof n === "string" && n.trim() !== ""),
  );
  const machineId = readStr(obj.machineId);
  const machineLabel = readStr(obj.machineLabel);
  const localSide = readStr(obj.localSide);
  const version = readStr(obj.version);

  return Object.freeze({
    available: true,
    endpointUrl: params.endpointUrl,
    observedAt: params.observedAt,
    ...(params.fromCache === undefined ? {} : { fromCache: params.fromCache }),
    ...(machineId ? { machineId } : {}),
    ...(machineLabel ? { machineLabel } : {}),
    ...(localSide ? { localSide } : {}),
    ...(version ? { version } : {}),
    activeLanes: parseRows(obj.activeLanes, parseActiveLane),
    peers: parseRows(obj.peers, parsePeer),
    alerts: parseRows(obj.alerts, parseAlert),
    burnNow: parseRows(obj.burnNow, parseBurnNow),
    stale: parseRows(obj.stale, parseStale),
    refreshErrors: parseRows(errorsObj.refresh, parseRefreshError),
    diagnosticsErrorCount: readCount(errorsObj.diagnosticsCount),
    notices,
    nextCiPick: readNullableStr(obj.nextCiPick),
    refreshInProgress: readBool(refreshObj.inProgress),
    refreshLockedUntil: readNullableStr(refreshObj.lockedUntil),
  });
}

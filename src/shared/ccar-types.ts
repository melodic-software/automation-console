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

function readBool(value: unknown): boolean {
  return typeof value === "boolean" && value;
}

function parseActiveLanes(raw: unknown): readonly CcarActiveLane[] {
  if (!Array.isArray(raw)) return Object.freeze([]);
  const out: CcarActiveLane[] = [];
  for (const item of raw) {
    if (!isPlainObject(item)) continue;
    const account = readStr(item.account);
    if (account === "") continue;
    out.push(
      Object.freeze({
        machineId: readStr(item.machineId, "local"),
        machineLabel: readStr(item.machineLabel, "This machine"),
        side: readStr(item.side, "local"),
        online: readBool(item.online),
        account,
      }),
    );
  }
  return Object.freeze(out);
}

function parsePeers(raw: unknown): readonly CcarPeerSummary[] {
  if (!Array.isArray(raw)) return Object.freeze([]);
  const out: CcarPeerSummary[] = [];
  for (const item of raw) {
    if (!isPlainObject(item)) continue;
    const machineId = readStr(item.machineId);
    if (machineId === "") continue;
    out.push(
      Object.freeze({
        machineId,
        label: readStr(item.label, machineId),
        online: readBool(item.online),
        paused: readBool(item.paused),
        syncLagSeconds: readNullableNum(item.syncLagSeconds),
        lastSeenAt: readNullableStr(item.lastSeenAt),
        versionDrift: readBool(item.versionDrift),
      }),
    );
  }
  return Object.freeze(out);
}

function parseAlerts(raw: unknown): readonly CcarAlertSummary[] {
  if (!Array.isArray(raw)) return Object.freeze([]);
  const out: CcarAlertSummary[] = [];
  for (const item of raw) {
    if (!isPlainObject(item)) continue;
    const account = readStr(item.account);
    if (account === "") continue;
    out.push(
      Object.freeze({
        account,
        level: readStr(item.level, "warn"),
        percent: readNullableNum(item.percent),
        threshold: readNullableNum(item.threshold),
        window: readStr(item.window),
        bestSpare: readNullableStr(item.bestSpare),
      }),
    );
  }
  return Object.freeze(out);
}

function parseBurnNow(raw: unknown): readonly CcarBurnNowSummary[] {
  if (!Array.isArray(raw)) return Object.freeze([]);
  const out: CcarBurnNowSummary[] = [];
  for (const item of raw) {
    if (!isPlainObject(item)) continue;
    const email = readStr(item.email);
    if (email === "") continue;
    out.push(
      Object.freeze({
        email,
        weeklyPercent: readNullableNum(item.weeklyPercent),
        headroomPercent: readNullableNum(item.headroomPercent),
        weeklyResetsAt: readNullableStr(item.weeklyResetsAt),
      }),
    );
  }
  return Object.freeze(out);
}

function parseStale(raw: unknown): readonly CcarStaleSummary[] {
  if (!Array.isArray(raw)) return Object.freeze([]);
  const out: CcarStaleSummary[] = [];
  for (const item of raw) {
    if (!isPlainObject(item)) continue;
    const email = readStr(item.email);
    if (email === "") continue;
    const age = readNullableNum(item.stalenessSeconds);
    out.push(
      Object.freeze({
        email,
        stalenessSeconds: age !== null && age >= 0 ? Math.round(age) : 0,
        failureReason: readNullableStr(item.failureReason),
      }),
    );
  }
  return Object.freeze(out);
}

function parseRefreshErrors(raw: unknown): readonly CcarRefreshErrorSummary[] {
  if (!Array.isArray(raw)) return Object.freeze([]);
  const out: CcarRefreshErrorSummary[] = [];
  for (const item of raw) {
    if (!isPlainObject(item)) continue;
    const email = readStr(item.email);
    const reason = readStr(item.reason);
    if (email === "" && reason === "") continue;
    out.push(
      Object.freeze({
        email: email || "unknown",
        reason: reason || "unknown",
        message: readNullableStr(item.message),
        recoveryHint: readNullableStr(item.recoveryHint),
      }),
    );
  }
  return Object.freeze(out);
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
  const diagCount = readNullableNum(errorsObj.diagnosticsCount);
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
    activeLanes: parseActiveLanes(obj.activeLanes),
    peers: parsePeers(obj.peers),
    alerts: parseAlerts(obj.alerts),
    burnNow: parseBurnNow(obj.burnNow),
    stale: parseStale(obj.stale),
    refreshErrors: parseRefreshErrors(errorsObj.refresh),
    diagnosticsErrorCount: diagCount !== null && diagCount >= 0 ? Math.round(diagCount) : 0,
    notices,
    nextCiPick: readNullableStr(obj.nextCiPick),
    refreshInProgress: readBool(refreshObj.inProgress),
    refreshLockedUntil: readNullableStr(refreshObj.lockedUntil),
  });
}

import { existsSync, readFileSync, rmSync } from "node:fs";
import process from "node:process";

import { compactObject } from "../../shared/guards.ts";
import type {
  CollectionSettingsUpdate,
  CollectionStatus,
  RateLimitBudgetState,
} from "../../shared/types.ts";
import { writeFileAtomically } from "./atomic-file.ts";
import {
  type BudgetReserveBreach,
  describeReserveBreach,
  type PoolBudget,
} from "./rate-limit-tracker.ts";

const DEFAULT_POLL_INTERVAL_MS = 60_000;
const MIN_APP_POLL_INTERVAL_MS = 30_000;
const MAX_APP_POLL_INTERVAL_MS = 3_600_000;
const MIN_RECONCILE_INTERVAL_MS = 900_000;

export interface CollectionSettings {
  readonly enabled: boolean;
  readonly pollIntervalMs: number;
}

export type { CollectionSettingsUpdate };

interface PersistedSettings extends Partial<CollectionSettings> {
  readonly updatedAt?: string;
}

export interface CollectionControlOptions {
  readonly enabled: boolean | undefined;
  readonly pollIntervalMs: number | undefined;
  readonly reconcileIntervalMs?: number | undefined;
  readonly onReconcileTick?: (() => void) | undefined;
  readonly budgetReserve: number;
  readonly settingsFilePath: string | null;
  readonly getReserveBreach: () => BudgetReserveBreach | null;
  readonly runCycle: () => Promise<unknown>;
  readonly onError: (error: unknown) => void;
  readonly log: ((line: string) => void) | undefined;
  readonly nowMs: () => number;
}

function loadPersisted(filePath: string | null): PersistedSettings | null {
  if (filePath === null || !existsSync(filePath)) return null;
  try {
    const raw = JSON.parse(readFileSync(filePath, "utf8")) as Record<string, unknown>;
    const interval = raw?.pollIntervalMs;
    return Object.freeze({
      ...(typeof raw?.enabled === "boolean" ? { enabled: raw.enabled } : {}),
      ...(typeof interval === "number" && isAppPollIntervalMs(interval)
        ? { pollIntervalMs: interval }
        : {}),
      ...(typeof raw?.updatedAt === "string" ? { updatedAt: raw.updatedAt } : {}),
    });
  } catch {
    return null;
  }
}

function writePersisted(filePath: string, value: PersistedSettings | null): string | null {
  try {
    if (value === null) {
      rmSync(filePath, { force: true });
      return null;
    }
    writeFileAtomically(
      filePath,
      `${filePath}.${process.pid}.tmp`,
      `${JSON.stringify({ schemaVersion: 1, ...value })}\n`,
    );
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

function isAppPollIntervalMs(value: number): boolean {
  return (
    Number.isInteger(value / 1000) &&
    value >= MIN_APP_POLL_INTERVAL_MS &&
    value <= MAX_APP_POLL_INTERVAL_MS
  );
}

function applySettingsChange(
  current: PersistedSettings | null,
  change: CollectionSettingsUpdate,
  nowMs: () => number,
): PersistedSettings | null {
  if (change.kind === "reset") return null;
  if (change.pollIntervalMs !== undefined && !isAppPollIntervalMs(change.pollIntervalMs)) {
    throw new RangeError(
      `poll interval must be whole seconds from ${MIN_APP_POLL_INTERVAL_MS / 1000} to ${MAX_APP_POLL_INTERVAL_MS / 1000}`,
    );
  }
  return Object.freeze({
    ...compactObject({
      enabled: change.enabled ?? current?.enabled,
      pollIntervalMs: change.pollIntervalMs ?? current?.pollIntervalMs,
    }),
    updatedAt: new Date(nowMs()).toISOString(),
  });
}

export function formatLogLine(
  event: string,
  fields: Readonly<Record<string, string | number | boolean | null>>,
): string {
  const pairs = Object.entries(fields).map(
    ([key, value]) => `${key}=${value === null ? "-" : String(value)}`,
  );
  return `automation-console: ${event} v1 ${pairs.join(" ")}`;
}

type RequestCounts = Pick<RateLimitBudgetState, "requestsSent" | "notModifiedHits">;

export interface CycleLogInput {
  readonly cycle: number;
  readonly errors: number;
  readonly durationMs: number | null;
  readonly pollIntervalMs: number;
  readonly before: RequestCounts;
  readonly after: RequestCounts;
  readonly pools: readonly PoolBudget[];
}

export function formatCycleLog(input: CycleLogInput): string {
  const fields: Record<string, string | number | null> = {
    cycle: input.cycle,
    outcome: input.errors > 0 ? "partial" : "ok",
    requests: input.after.requestsSent - input.before.requestsSent,
    not_modified: input.after.notModifiedHits - input.before.notModifiedHits,
  };
  for (const pool of input.pools) {
    fields[`${pool.pool}_remaining`] = pool.remaining;
    fields[`${pool.pool}_limit`] = pool.limit;
    fields[`${pool.pool}_reset`] = pool.resetAtIso;
  }
  fields.errors = input.errors;
  fields.duration_ms = input.durationMs;
  fields.interval_s = Math.round(input.pollIntervalMs / 1000);
  return formatLogLine("cycle", fields);
}

export function createCollectionControl(options: CollectionControlOptions) {
  const configured: CollectionSettings = Object.freeze({
    enabled: options.enabled ?? true,
    pollIntervalMs: Math.max(1000, options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS),
  });
  let override = loadPersisted(options.settingsFilePath);
  let timer: ReturnType<typeof setTimeout> | null = null;
  let intervalStartedAtMs = 0;
  let started = false;
  let eventSourceActive = false;
  let inFlight = false;
  let pendingWake = false;

  function settings(): CollectionSettings {
    return {
      enabled: override?.enabled ?? configured.enabled,
      pollIntervalMs: override?.pollIntervalMs ?? configured.pollIntervalMs,
    };
  }

  function effectivePollIntervalMs(): number {
    const basePoll = settings().pollIntervalMs;
    if (!eventSourceActive) return basePoll;
    return Math.max(
      1000,
      options.reconcileIntervalMs ?? Math.max(basePoll * 3, MIN_RECONCILE_INTERVAL_MS),
    );
  }

  function setEventSourceActive(active: boolean): void {
    if (eventSourceActive === active) return;
    eventSourceActive = active;
    if (!started || intervalStartedAtMs === 0) return;
    schedule(Math.max(0, options.nowMs() - intervalStartedAtMs));
  }

  function activeCollectionMessage(seconds: number): string {
    return eventSourceActive
      ? `Event-driven mode (reconciling every ${seconds} s).`
      : `Collecting every ${seconds} s.`;
  }

  function buildStatusBase(pollIntervalMs: number, effectiveInterval: number) {
    return {
      pollIntervalMs,
      ...(eventSourceActive ? { effectivePollIntervalMs: effectiveInterval } : {}),
      budgetReserve: Math.max(0, Math.trunc(options.budgetReserve) || 0),
      source: override ? ("app" as const) : ("config" as const),
      ...(override?.updatedAt ? { updatedAt: override.updatedAt } : {}),
    };
  }

  function describe(): CollectionStatus {
    const { enabled, pollIntervalMs } = settings();
    const effectiveInterval = effectivePollIntervalMs();
    const base = buildStatusBase(pollIntervalMs, effectiveInterval);
    if (!enabled) {
      return Object.freeze({
        ...base,
        state: "paused" as const,
        enabled: false as const,
        message:
          "Collection is switched off. The data shown is not updating until collection is switched back on.",
      });
    }
    const breach = options.getReserveBreach();
    if (breach) {
      return Object.freeze({
        ...base,
        state: "budget-reserve" as const,
        enabled: true as const,
        message: describeReserveBreach(breach),
        ...(breach.resetAtIso ? { resumeAt: breach.resetAtIso } : {}),
      });
    }
    const seconds = Math.round(effectiveInterval / 1000);
    return Object.freeze({
      ...base,
      state: "active" as const,
      enabled: true as const,
      message: activeCollectionMessage(seconds),
    });
  }

  function flushPendingWake(): void {
    if (!pendingWake || !started || !settings().enabled) return;
    pendingWake = false;
    queueMicrotask(() => {
      if (started) void tick(true);
    });
  }

  async function tick(queueIfBusy = false): Promise<void> {
    if (!started || !settings().enabled) return;
    if (inFlight) {
      if (queueIfBusy) pendingWake = true;
      return;
    }
    const breach = options.getReserveBreach();
    if (breach) {
      options.log?.(
        formatLogLine("cycle", {
          outcome: "skipped",
          reason: "budget-reserve",
          pool: breach.pool,
          remaining: breach.remaining,
          limit: breach.limit,
          reserve: breach.reserve,
          reset: breach.resetAtIso,
        }),
      );
      return;
    }
    inFlight = true;
    try {
      await options.runCycle();
    } catch (error) {
      options.onError(error);
    } finally {
      inFlight = false;
      flushPendingWake();
    }
  }

  function schedule(elapsedMs = 0): void {
    if (timer) clearTimeout(timer);
    timer = null;
    const current = settings();
    if (!started || !current.enabled) return;
    intervalStartedAtMs = options.nowMs() - elapsedMs;
    const remainingMs = Math.max(0, effectivePollIntervalMs() - elapsedMs);
    timer = setTimeout(() => {
      schedule();
      if (eventSourceActive) options.onReconcileTick?.();
      void tick(eventSourceActive);
    }, remainingMs);
    timer.unref();
  }

  async function start(): Promise<void> {
    started = true;
    intervalStartedAtMs = options.nowMs();
    await tick(false);
    if (started) schedule();
  }

  function stop(): void {
    started = false;
    pendingWake = false;
    schedule();
  }

  function update(change: CollectionSettingsUpdate): CollectionStatus {
    const before = settings();
    override = applySettingsChange(override, change, options.nowMs);
    const writeError =
      options.settingsFilePath === null ? null : writePersisted(options.settingsFilePath, override);
    const after = settings();
    options.log?.(
      formatLogLine("settings", {
        enabled: after.enabled,
        interval_s: Math.round(after.pollIntervalMs / 1000),
        source: override ? "app" : "config",
        persisted: options.settingsFilePath !== null && writeError === null,
      }),
    );
    schedule();
    if (started && after.enabled && !before.enabled) void tick(true);
    return describe();
  }

  return Object.freeze({
    settings,
    describe,
    start,
    stop,
    isStarted: () => started,
    setEventSourceActive,
    update,
    wake: () => {
      void tick(true);
    },
  });
}

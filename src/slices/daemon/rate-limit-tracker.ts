import type { RateLimitBudgetState } from "../../shared/types.ts";

export type QuotaPoolName = "rest" | "graphql";

interface QuotaPoolState {
  remaining: number | null;
  limit: number | null;
  resetAtMs: number | null;
  peakUtilizationRatio: number;
  hasData: boolean;
}

interface PoolSnapshot {
  readonly remaining: number | null;
  readonly limit: number | null;
  readonly resetAtIso: string | null;
  readonly peakUtilizationRatio: number;
  readonly active: boolean;
}

function createEmptyPool(): QuotaPoolState {
  return {
    remaining: null,
    limit: null,
    resetAtMs: null,
    peakUtilizationRatio: 0,
    hasData: false,
  };
}

export function resolveQuotaPool(
  routeLabel: string,
  url: string,
  hdrs: Readonly<Record<string, string>>,
): QuotaPoolName {
  const resource = hdrs["x-ratelimit-resource"]?.trim().toLowerCase();
  if (
    resource === "graphql" ||
    routeLabel === "graphql" ||
    routeLabel === "/graphql" ||
    url.endsWith("/graphql")
  ) {
    return "graphql";
  }
  return "rest";
}

function parseDigits(raw: string | undefined): number | null {
  return raw !== undefined && /^\d+$/u.test(raw) ? Number(raw) : null;
}

function snapshotPool(pool: QuotaPoolState, nowMs: number): PoolSnapshot | null {
  if (!pool.hasData) return null;
  const expired = pool.resetAtMs !== null && nowMs >= pool.resetAtMs;
  if (expired) {
    return {
      remaining: pool.limit ?? pool.remaining,
      limit: pool.limit,
      resetAtIso: null,
      peakUtilizationRatio: 0,
      active: false,
    };
  }
  return {
    remaining: pool.remaining,
    limit: pool.limit,
    resetAtIso: pool.resetAtMs === null ? null : new Date(pool.resetAtMs).toISOString(),
    peakUtilizationRatio: pool.peakUtilizationRatio,
    active: true,
  };
}

export interface PoolBudget {
  readonly pool: QuotaPoolName;
  readonly remaining: number | null;
  readonly limit: number | null;
  readonly resetAtIso: string | null;
}

export interface BudgetReserveBreach extends PoolBudget {
  readonly remaining: number;
  readonly reserve: number;
}

export interface RateLimitTracker {
  readonly update: (
    poolName: QuotaPoolName,
    hdrs: Readonly<Record<string, string>>,
    nowMs: number,
  ) => void;
  readonly getBudgetState: (
    nowMs: number,
    requestsSent: number,
    notModifiedHits: number,
  ) => RateLimitBudgetState;
  readonly getPoolBudget: (poolName: QuotaPoolName, nowMs: number) => PoolBudget;
  readonly findReserveBreach: (
    poolName: QuotaPoolName,
    nowMs: number,
    reserve: number,
  ) => BudgetReserveBreach | null;
}

export function describeReserveBreach(breach: BudgetReserveBreach): string {
  const resume = breach.resetAtIso ? ` Collection resumes after ${breach.resetAtIso}.` : "";
  return `GitHub API budget reserve: ${breach.remaining} of ${breach.limit ?? "unknown"} ${breach.pool} requests left, below the reserve of ${breach.reserve}.${resume}`;
}

function resetPeakForNewWindow(
  pool: QuotaPoolState,
  nextResetAtMs: number | null,
  nowMs: number,
): void {
  if (pool.resetAtMs === null) return;
  if (nextResetAtMs === null) {
    if (nowMs < pool.resetAtMs) return;
    pool.resetAtMs = null;
  } else if (nextResetAtMs <= pool.resetAtMs) {
    return;
  }
  pool.peakUtilizationRatio = 0;
}

function raisePeakUtilization(pool: QuotaPoolState): void {
  if (pool.limit === null || pool.limit <= 0 || pool.remaining === null) return;
  const clampedRemaining = Math.max(0, Math.min(pool.limit, pool.remaining));
  const ratio = Math.round(((pool.limit - clampedRemaining) / pool.limit) * 10_000) / 10_000;
  pool.peakUtilizationRatio = Math.max(pool.peakUtilizationRatio, ratio);
}

function chooseTighterPool(
  rest: PoolSnapshot | null,
  graphql: PoolSnapshot | null,
): PoolSnapshot | null {
  if (rest === null || graphql === null) return rest ?? graphql;
  if (rest.active !== graphql.active) return rest.active ? rest : graphql;
  return graphql.peakUtilizationRatio > rest.peakUtilizationRatio ? graphql : rest;
}

export function createRateLimitTracker(): RateLimitTracker {
  const pools: Record<QuotaPoolName, QuotaPoolState> = {
    rest: createEmptyPool(),
    graphql: createEmptyPool(),
  };

  function update(
    poolName: QuotaPoolName,
    hdrs: Readonly<Record<string, string>>,
    nowMs: number,
  ): void {
    const pool = pools[poolName];
    const nextRem = parseDigits(hdrs["x-ratelimit-remaining"]);
    const nextLim = parseDigits(hdrs["x-ratelimit-limit"]);
    const nextResetSec = parseDigits(hdrs["x-ratelimit-reset"]);
    const nextResetAtMs = nextResetSec === null ? null : nextResetSec * 1000;

    if (nextRem === null && nextLim === null && nextResetAtMs === null) {
      return;
    }

    resetPeakForNewWindow(pool, nextResetAtMs, nowMs);
    pool.remaining = nextRem ?? pool.remaining;
    pool.limit = nextLim ?? pool.limit;
    pool.resetAtMs = nextResetAtMs ?? pool.resetAtMs;
    pool.hasData = true;
    raisePeakUtilization(pool);
  }

  function getBudgetState(
    nowMs: number,
    requestsSent: number,
    notModifiedHits: number,
  ): RateLimitBudgetState {
    const chosen = chooseTighterPool(
      snapshotPool(pools.rest, nowMs),
      snapshotPool(pools.graphql, nowMs),
    );
    return Object.freeze({
      requestsSent,
      notModifiedHits,
      remaining: chosen?.remaining ?? null,
      limit: chosen?.limit ?? null,
      resetAtIso: chosen?.resetAtIso ?? null,
      peakUtilizationRatio: chosen?.peakUtilizationRatio ?? 0,
    });
  }

  function getPoolBudget(poolName: QuotaPoolName, nowMs: number): PoolBudget {
    const snap = snapshotPool(pools[poolName], nowMs);
    return Object.freeze({
      pool: poolName,
      remaining: snap?.active ? snap.remaining : null,
      limit: snap?.limit ?? null,
      resetAtIso: snap?.active ? snap.resetAtIso : null,
    });
  }

  function findReserveBreach(
    poolName: QuotaPoolName,
    nowMs: number,
    reserve: number,
  ): BudgetReserveBreach | null {
    const budget = getPoolBudget(poolName, nowMs);
    if (budget.remaining === null || reserve <= 0) return null;
    const floor = budget.limit === null ? reserve : Math.min(reserve, Math.floor(budget.limit / 2));
    return budget.remaining < floor
      ? Object.freeze({
          ...budget,
          remaining: budget.remaining,
          reserve: floor,
        })
      : null;
  }

  return Object.freeze({
    update,
    getBudgetState,
    getPoolBudget,
    findReserveBreach,
  });
}

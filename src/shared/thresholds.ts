/**
 * Centralized pure thresholds and closed signal constants shared across
 * DoD scorecards, bottleneck analysis, KPI cards, and validation checks.
 * Zero Node builtins, zero I/O.
 */

export const DEFAULT_MAX_CONCURRENT = 3;
export const RUNNER_QUEUE_WAIT_THRESHOLD_MS = 300_000;

export const DOD_E2E_P50_TARGET_MS = 45 * 60_000;
export const DOD_E2E_P90_TARGET_MS = 3 * 3_600_000;
export const DOD_PR_CI_FAIL_MAX = 0.15;
export const DOD_MQ_EVICTION_MAX = 0.05;
export const DOD_MAIN_RED_MAX_MS = 15 * 60_000;
export const DOD_TOKEN_PEAK_MAX = 0.5;
export const DOD_AUTONOMOUS_MERGE_MIN = 0.98;

export const LEAD_TIME_WARN_MS = 4 * 3_600_000;
export const LEAD_TIME_HIGH_MS = 24 * 3_600_000;

export const PR_AGE_LOW_MS = 4 * 3_600_000;
export const PR_AGE_WARN_MS = 24 * 3_600_000;
export const PR_AGE_HIGH_MS = 72 * 3_600_000;

export const ALLOWED_DEMOTION_SIGNALS: ReadonlySet<string> = new Set([
  "canary",
  "read-back",
  "revert",
  "schedule",
  "dispatch",
  "ci",
  "post-merge",
  "silent-revert",
]);

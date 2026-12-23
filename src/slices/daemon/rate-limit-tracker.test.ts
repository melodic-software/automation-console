import assert from "node:assert/strict";
import test from "node:test";

import { createRateLimitTracker } from "./rate-limit-tracker.ts";

const RESET_SEC = 1_000;
const RESET_MS = RESET_SEC * 1_000;

function headers(remaining: string, reset?: string): Record<string, string> {
  return {
    "x-ratelimit-limit": "100",
    "x-ratelimit-remaining": remaining,
    ...(reset === undefined ? {} : { "x-ratelimit-reset": reset }),
  };
}

test("peak utilization resets only when the quota window rolls over", () => {
  const cases = [
    { reset: undefined, nowMs: RESET_MS - 1, peak: 0.9, resetAtMs: RESET_MS },
    { reset: undefined, nowMs: RESET_MS, peak: 0.1, resetAtMs: null },
    { reset: "invalid", nowMs: RESET_MS, peak: 0.1, resetAtMs: null },
    { reset: "2000", nowMs: RESET_MS - 1, peak: 0.1, resetAtMs: 2_000_000 },
    { reset: "2000", nowMs: RESET_MS, peak: 0.1, resetAtMs: 2_000_000 },
    { reset: "1000", nowMs: RESET_MS - 1, peak: 0.9, resetAtMs: RESET_MS },
    { reset: "999", nowMs: 0, peak: 0.9, resetAtMs: 999_000 },
  ];
  const actual = cases.map(({ reset, nowMs }) => {
    const tracker = createRateLimitTracker();
    tracker.update("rest", headers("10", String(RESET_SEC)), 0);
    tracker.update("rest", headers("90", reset), nowMs);
    const state = tracker.getBudgetState(nowMs, 0, 0);
    return [state.peakUtilizationRatio, state.resetAtIso, state.remaining];
  });
  assert.deepEqual(
    actual,
    cases.map((c) => [
      c.peak,
      c.resetAtMs === null ? null : new Date(c.resetAtMs).toISOString(),
      90,
    ]),
  );
});

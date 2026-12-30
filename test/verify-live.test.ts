import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

import {
  DEFAULT_MAX_LATENCY_MS,
  DEFAULT_VERIFY_URL,
  formatVerifySummary,
  parseVerifyArgs,
  validateBottlenecksJson,
  validateHealthJson,
  validateHtmlEndpoint,
  validateStateJson,
  verifyLiveMonitor,
} from "../scripts/verify-live.ts";
import { analyzeBottlenecks } from "../src/slices/bottlenecks/index.ts";
import { computeFleetStatus } from "../src/slices/status/index.ts";
import { queryTraces } from "../src/slices/trace/index.ts";
import { startDashboardServer } from "../src/slices/web-ui/index.ts";

const CLEAN_HTML =
  '<!doctype html><html lang="en"><body><section data-section="dod-scorecard"><span class="pill">Pending: 0</span></section><section data-section="spend-waste"></section></body></html>';

const CLEAN_REPORT =
  '<!doctype html><html lang="en"><body><h1>Report</h1><section data-section="devex-outer-loop"></section></body></html>';
const CLEAN_CSS = ":root { --bg: #0f172a; } body { color: #f8fafc; }";
const CLEAN_JS = 'import { boot } from "./app/boot.js"; boot();';

const EMPTY_SPEND_CATEGORY = {
  costUsd: 0,
  runs: 0,
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
};

const SAMPLE_SPEND_FIELDS = {
  tokenUsage: {
    totalInputTokens: 1000,
    totalOutputTokens: 200,
    totalCacheReadTokens: 500,
    totalCacheCreationTokens: 150,
    peakLegTokens: 1200,
    peakRunTokens: 1200,
    totalCostUsd: 0.05,
  },
  spendByCategory: {
    automation: {
      costUsd: 0.05,
      runs: 1,
      inputTokens: 1000,
      outputTokens: 200,
      cacheReadTokens: 500,
      cacheCreationTokens: 150,
    },
    evals: EMPTY_SPEND_CATEGORY,
    maintenance: EMPTY_SPEND_CATEGORY,
  },
  spendByLane: [],
  spendByCredential: {},
  spendByModel: {},
  wasteSummary: {
    maxTurnsCount: 0,
    maxTurnsCostUsd: 0,
    fallbackHandoffCount: 0,
    fallbackCostUsd: 0,
    failedRunCostUsd: 0,
    handoffReasons: {},
  },
  devexLatency: {
    pushToApprovalMs: { count: 1, p50Ms: 60_000, p90Ms: 60_000 },
    approvalToMergeMs: { count: 1, p50Ms: 60_000, p90Ms: 60_000 },
    mergeToReleaseMs: { count: 0, p50Ms: null, p90Ms: null },
    pendingReleaseCount: 1,
  },
  reviewRounds: {
    prCount: 1,
    reviewRoundsP50: 2,
    reviewRoundsP95: 2,
    maxReviewRounds: 2,
    byRepo: [],
  },
  evalBaselines: {
    recall: 0.86,
    precision: 0.91,
    baselinePass: true,
    casesEvaluated: 56,
    lastRunAt: "2026-12-09T11:30:00Z",
    runCount: 1,
    failingSuites: 0,
    suites: [],
  },
};

const SAMPLE_SPEND_BREAKDOWN = {
  totalCostUsd: 0.05,
  totalInputTokens: 1000,
  totalOutputTokens: 200,
  totalCacheReadTokens: 500,
  totalCacheCreationTokens: 150,
  spendByCategory: SAMPLE_SPEND_FIELDS.spendByCategory,
  spendByLane: [],
  spendByCredential: {},
  spendByModel: {},
};

const VALID_HEALTH = JSON.stringify({
  schemaVersion: 1,
  ok: true,
  initializing: false,
  cycleCount: 1,
  observedAt: "2026-12-09T12:00:00Z",
});

const INITIALIZING_HEALTH = JSON.stringify({
  schemaVersion: 1,
  ok: true,
  initializing: true,
  cycleCount: 0,
  observedAt: "2026-12-09T12:00:00Z",
});

const VALID_STATE = JSON.stringify({
  schemaVersion: 1,
  observedAt: "2026-12-09T12:00:00Z",
  stages: [{ id: "intake" }],
  kpiCards: [{ id: "e2e-lead-time" }],
  dodScorecard: {
    programRef: "control-hub#39",
    totalCount: 6,
    passedCount: 6,
    failedCount: 0,
    pendingCount: 0,
    overallStatus: "pass",
    items: [],
  },
  spendBreakdown: SAMPLE_SPEND_BREAKDOWN,
  wasteSummary: SAMPLE_SPEND_FIELDS.wasteSummary,
  outerLoopAdoption: {
    totalRepos: 1,
    incrementalCount: 1,
    unblockCount: 1,
    redMainRecoveryCount: 1,
    telemetryScheduleCount: 1,
    policyFileCount: 1,
    byRepo: [],
  },
  snapshot: {
    status: { schemaVersion: 1, summary: { repoCount: 1 }, repositories: [] },
    bottlenecks: { schemaVersion: 1, kpiRollup: SAMPLE_SPEND_FIELDS, bottlenecks: [] },
    mainRedDurationMs: 0,
    mainRedByRepo: [],
  },
});

const VALID_BOTTLENECKS = JSON.stringify({
  schemaVersion: 1,
  observedAt: "2026-12-09T12:00:00Z",
  kpiRollup: {
    e2eLeadTime: { count: 1 },
    mergeQueue: { enqueuedCount: 1 },
    autonomousMerge: { totalMerges: 1, laneEligibleAutonomousMergeShare: 1 },
    perfBudget: { checksCount: 1, budgetBreaches: 0 },
    ...SAMPLE_SPEND_FIELDS,
  },
  spendBreakdown: SAMPLE_SPEND_BREAKDOWN,
  wasteSummary: SAMPLE_SPEND_FIELDS.wasteSummary,
  bottlenecks: [],
  mainRedDurationMs: 0,
  mainRedByRepo: [],
});

const VALID_STATUS = JSON.stringify({
  schemaVersion: 1,
  observedAt: "2026-12-09T12:00:00Z",
  summary: { repoCount: 1 },
  repositories: [],
});

const VALID_RUNS = JSON.stringify({ schemaVersion: 1, runs: [] });

const VALID_TRACES = JSON.stringify({
  schemaVersion: 1,
  observedAt: "2026-12-09T12:00:00Z",
  traces: [],
});

const VALID_WORKTREES = JSON.stringify({
  schemaVersion: 1,
  observedAt: "2026-12-09T12:00:00Z",
  available: false,
  readOnly: true,
  totalWorktrees: 0,
  entries: [],
});

const VALID_FRAGMENT = JSON.stringify({
  schemaVersion: 1,
  hub: "overview",
  hubLabel: "Overview",
  html: '<main id="workspace-main">ok</main>',
});

const CLEAN_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"></svg>';

const VALID_SESSION = JSON.stringify({
  schemaVersion: 1,
  csrfToken: "tok_test_123",
  allowedRepositories: [],
});

const CANONICAL_ROUTES = [
  "/healthz",
  "/",
  "/trends.html",
  "/report",
  "/styles.css",
  "/report.css",
  "/favicon.svg",
  "/app.js",
  "/api/state",
  "/api/bottlenecks",
  "/api/status",
  "/api/traces",
  "/api/worktrees",
  "/api/fragment",
  "/api/runs",
  "/api/session",
  "/api/events",
];

function isInvalidHostProbe(init?: RequestInit): boolean {
  return new Headers(init?.headers).get("host") === "evil.example.test";
}

function respondRoute(
  pathname: string,
  healthPayload = VALID_HEALTH,
  init?: RequestInit,
): Response {
  if (pathname === "/healthz" && isInvalidHostProbe(init)) {
    return new Response(JSON.stringify({ error: "Invalid Host header" }), { status: 421 });
  }
  if (pathname === "/api/events" && (init?.method ?? "GET").toUpperCase() === "HEAD") {
    return new Response("", {
      status: 200,
      headers: { "content-type": "text/event-stream; charset=utf-8" },
    });
  }
  const table: Record<string, string> = {
    "/healthz": healthPayload,
    "/": CLEAN_HTML,
    "/trends.html": CLEAN_HTML,
    "/report": CLEAN_REPORT,
    "/styles.css": CLEAN_CSS,
    "/report.css": CLEAN_CSS,
    "/favicon.svg": CLEAN_SVG,
    "/app.js": CLEAN_JS,
    "/api/state": VALID_STATE,
    "/api/bottlenecks": VALID_BOTTLENECKS,
    "/api/status": VALID_STATUS,
    "/api/traces": VALID_TRACES,
    "/api/worktrees": VALID_WORKTREES,
    "/api/runs": VALID_RUNS,
    "/api/session": VALID_SESSION,
    "/api/fragment": VALID_FRAGMENT,
  };
  const headers: Record<string, string> =
    pathname === "/"
      ? {
          "content-security-policy": "default-src 'none'; style-src 'self'",
          "x-frame-options": "DENY",
          "x-content-type-options": "nosniff",
        }
      : {};
  return new Response(table[pathname] ?? "", { status: pathname in table ? 200 : 404, headers });
}

type VerifyProbe = Parameters<typeof validateHealthJson>[0];

function probe(body: string, overrides: Partial<VerifyProbe> = {}): VerifyProbe {
  return { status: 200, body, latencyMs: 15, maxLatencyMs: 1000, ...overrides };
}

function healthFetch(onHealth: (call: number) => Response | undefined) {
  let calls = 0;
  const fetchImpl = async (target: string | URL | Request, init?: RequestInit) => {
    const { pathname } = new URL(String(target));
    if (pathname === "/healthz" && !isInvalidHostProbe(init)) {
      calls += 1;
      const response = onHealth(calls);
      if (response) return response;
    }
    return respondRoute(pathname, VALID_HEALTH, init);
  };
  return { fetchImpl, healthCalls: () => calls };
}

test("parseVerifyArgs parses defaults, --wait-ready-ms, and rejects invalid flags", () => {
  const defaults = parseVerifyArgs([]);
  assert.equal(defaults.url, DEFAULT_VERIFY_URL);
  assert.equal(defaults.maxLatencyMs, DEFAULT_MAX_LATENCY_MS);
  assert.equal(defaults.waitReadyMs, 0);
  assert.equal(defaults.json, false);

  const custom = parseVerifyArgs([
    "--url",
    "http://127.0.0.1:9999/ignored-path",
    "--max-latency-ms=1200",
    "--wait-ready-ms",
    "3000",
    "--json",
  ]);
  assert.equal(custom.url, "http://127.0.0.1:9999");
  assert.equal(custom.maxLatencyMs, 1200);
  assert.equal(custom.waitReadyMs, 3000);
  assert.equal(custom.json, true);

  assert.throws(() => parseVerifyArgs(["--url", "not-a-url"]), RangeError);
  assert.throws(() => parseVerifyArgs(["--url", "ftp://127.0.0.1"]), RangeError);
  assert.throws(() => parseVerifyArgs(["--max-latency-ms", "0"]), RangeError);
  assert.throws(() => parseVerifyArgs(["--wait-ready-ms", "-1"]), RangeError);
  assert.throws(() => parseVerifyArgs(["--unknown"]), RangeError);
});

test("validateHealthJson flags initializing server with actionable message", () => {
  const ready = validateHealthJson(probe(VALID_HEALTH));
  assert.equal(ready.ok, true);

  const init = validateHealthJson(probe(INITIALIZING_HEALTH));
  assert.equal(init.ok, false);
  assert.ok(init.errors.some((e) => e.includes("--wait-ready-ms")));
});

test("validateHtmlEndpoint enforces HTTP 200, bounded latency, Pending: 0, and zero NaN/undefined/em-dash", () => {
  const ok = validateHtmlEndpoint("/", probe(CLEAN_HTML));
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.errors, []);

  const bad = validateHtmlEndpoint(
    "/",
    probe(
      '<!doctype html><section data-section="dod-scorecard">Pending: 2 NaN undefined \u2014</section>',
      { status: 503, latencyMs: 1500 },
    ),
  );
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => e.includes("HTTP 200")));
  assert.ok(bad.errors.some((e) => e.includes("latency")));
  assert.ok(bad.errors.some((e) => e.includes("Pending: 0")));
  assert.ok(bad.errors.some((e) => e.includes("NaN")));
  assert.ok(bad.errors.some((e) => e.includes("undefined")));
  assert.ok(bad.errors.some((e) => e.includes("em-dash")));
  assert.ok(bad.errors.some((e) => e.includes("spend-waste")));
});

test("validateStateJson and validateBottlenecksJson enforce contracts and list pending KPI ids", () => {
  assert.equal(validateStateJson(probe(VALID_STATE)).ok, true);

  const pendingState = validateStateJson(
    probe(
      JSON.stringify({
        ...(JSON.parse(VALID_STATE) as Record<string, unknown>),
        dodScorecard: {
          totalCount: 6,
          pendingCount: 1,
          items: [
            { id: "merge-queue-health", status: "pending", detail: "no merge_group runs yet" },
          ],
        },
      }),
    ),
  );
  assert.equal(pendingState.ok, false);
  assert.ok(
    pendingState.errors.some(
      (e) =>
        e.includes("dodScorecard.pendingCount 0") &&
        e.includes("merge-queue-health") &&
        e.includes("no merge_group runs yet"),
    ),
  );

  const invalidJson = validateStateJson(probe("zq81-private-body"));
  assert.equal(invalidJson.ok, false);
  const [notJson = ""] = invalidJson.errors;
  assert.match(notJson, /^the reply is not valid JSON\. Fix: .+ Not a fix: /u);
  assert.doesNotMatch(notJson, /zq81/u);

  for (const nonObjectBody of ["null", "[]", "42"]) {
    const stateNonObj = validateStateJson(probe(nonObjectBody));
    assert.equal(stateNonObj.ok, false);
    assert.ok(stateNonObj.errors.some((e) => e.includes("root payload must be a JSON object")));

    const bottlenecksNonObj = validateBottlenecksJson(probe(nonObjectBody));
    assert.equal(bottlenecksNonObj.ok, false);
    assert.ok(
      bottlenecksNonObj.errors.some((e) => e.includes("root payload must be a JSON object")),
    );
  }

  assert.equal(validateBottlenecksJson(probe(VALID_BOTTLENECKS)).ok, true);

  const badBottlenecks = validateBottlenecksJson(
    probe(
      JSON.stringify({
        schemaVersion: 1,
        observedAt: "2026-12-09T12:00:00Z",
        kpiRollup: { e2eLeadTime: {}, mergeQueue: {}, autonomousMerge: {}, perfBudget: {} },
        bottlenecks: [],
      }),
    ),
  );
  assert.equal(badBottlenecks.ok, false);
  assert.ok(badBottlenecks.errors.some((e) => e.includes("mainRedByRepo")));
  assert.ok(badBottlenecks.errors.some((e) => e.includes("laneEligibleAutonomousMergeShare")));
  assert.ok(badBottlenecks.errors.some((e) => e.includes("spendByCategory")));
  assert.ok(badBottlenecks.errors.some((e) => e.includes("wasteSummary")));

  const nanState = validateStateJson(
    probe(
      JSON.stringify({
        ...(JSON.parse(VALID_STATE) as Record<string, unknown>),
        stages: [{ id: "intake", label: "Issue intake", fleetSignal: "NaN ready issues" }],
        kpiCards: [
          { id: "e2e-lead-time", primaryValue: "NaN%", detail: "undefined ms" },
          { id: "tokens", primaryValue: "NaN/1k", detail: "ok" },
        ],
        spendBreakdown: { ...SAMPLE_SPEND_BREAKDOWN, totalCostUsd: Number.NaN },
      }),
    ),
  );
  assert.equal(nanState.ok, false);
  assert.ok(nanState.errors.some((e) => e.includes("found NaN in /api/state stages.fleetSignal")));
  assert.equal(
    nanState.errors.filter((e) => e.includes("found NaN in /api/state kpiCards.primaryValue"))
      .length,
    2,
  );
  assert.ok(
    nanState.errors.some((e) => e.includes("found undefined in /api/state kpiCards.detail")),
  );
  assert.ok(
    nanState.errors.some((e) =>
      e.includes("expected finite number for /api/state spendBreakdown.totalCostUsd"),
    ),
  );

  const validStateIdentifiers = validateStateJson(
    probe(
      JSON.stringify({
        ...(JSON.parse(VALID_STATE) as Record<string, unknown>),
        kpiCards: [
          {
            id: "review-rounds",
            label: "Review rounds",
            primaryValue: "2",
            detail: "top acme/undefined-behavior p95 2, suite NaN-handling",
          },
        ],
      }),
    ),
  );
  assert.equal(validStateIdentifiers.ok, true);

  const nanBottlenecks = validateBottlenecksJson(
    probe(
      JSON.stringify({
        ...(JSON.parse(VALID_BOTTLENECKS) as Record<string, unknown>),
        spendBreakdown: { ...SAMPLE_SPEND_BREAKDOWN, totalCostUsd: Number.NaN },
      }),
    ),
  );
  assert.equal(nanBottlenecks.ok, false);
  assert.ok(
    nanBottlenecks.errors.some((e) =>
      e.includes("expected finite number for /api/bottlenecks spendBreakdown.totalCostUsd"),
    ),
  );

  const validIdentifiers = validateBottlenecksJson(
    probe(
      JSON.stringify({
        ...(JSON.parse(VALID_BOTTLENECKS) as Record<string, unknown>),
        kpiRollup: {
          ...(JSON.parse(VALID_BOTTLENECKS) as { kpiRollup: Record<string, unknown> }).kpiRollup,
          reviewRounds: {
            ...SAMPLE_SPEND_FIELDS.reviewRounds,
            byRepo: [{ repository: "acme/undefined-behavior", prCount: 1 }],
          },
          evalBaselines: {
            ...SAMPLE_SPEND_FIELDS.evalBaselines,
            suites: [{ name: "NaN-handling", pass: true }],
          },
        },
      }),
    ),
  );
  assert.equal(validIdentifiers.ok, true);
});

test("verifyLiveMonitor probes all 18 canonical routes and security checks, waits for readiness, and formats PASS/FAIL", async () => {
  const requested: string[] = [];
  const health = healthFetch((call) =>
    call === 1 ? respondRoute("/healthz", INITIALIZING_HEALTH) : undefined,
  );
  let clock = 1000;
  const passReport = await verifyLiveMonitor({
    url: "http://127.0.0.1:8775",
    maxLatencyMs: 500,
    waitReadyMs: 500,
    nowMs: () => {
      clock += 20;
      return clock;
    },
    sleep: async () => {
      clock += 50;
    },
    fetchImpl: async (target, init) => {
      const u = new URL(String(target));
      if (!isInvalidHostProbe(init)) requested.push(u.pathname);
      return health.fetchImpl(target, init);
    },
  });

  assert.equal(health.healthCalls(), 2);
  assert.deepEqual(requested, ["/healthz", ...CANONICAL_ROUTES]);
  assert.equal(passReport.ok, true);
  assert.equal(passReport.summary.passed, 18);
  assert.equal(passReport.summary.failed, 0);

  const textSummary = formatVerifySummary(passReport);
  assert.match(textSummary, /Live Verification: PASS \(18\/18 checks\)/u);
  assert.match(textSummary, /\[PASS\] \/api\/session/u);
  assert.match(textSummary, /\[PASS\] security:invalid-host/u);
  assert.doesNotMatch(textSummary, /\u2014/u);

  const omittedHeaders = validateHtmlEndpoint("/", probe(CLEAN_HTML));
  assert.equal(omittedHeaders.ok, true);

  const missingSecHeaders = validateHtmlEndpoint("/", probe(CLEAN_HTML, { headers: {} }));
  assert.equal(missingSecHeaders.ok, false);
  assert.ok(missingSecHeaders.errors.some((e) => e.includes("Content-Security-Policy")));
  assert.ok(missingSecHeaders.errors.some((e) => e.includes("X-Frame-Options")));
  assert.ok(missingSecHeaders.errors.some((e) => e.includes("X-Content-Type-Options")));

  const badHostReport = await verifyLiveMonitor({
    url: "http://127.0.0.1:8775",
    maxLatencyMs: 500,
    fetchImpl: async (target, init) => {
      const u = new URL(String(target));
      return respondRoute(u.pathname, VALID_HEALTH, { ...init, headers: {} });
    },
  });
  assert.equal(badHostReport.ok, false);
  const hostCheck = badHostReport.checks.find((c) => c.route === "security:invalid-host");
  assert.equal(hostCheck?.ok, false);
  assert.ok(hostCheck?.errors.some((e) => e.includes("421")));

  const failReport = await verifyLiveMonitor({
    url: "http://127.0.0.1:8775",
    maxLatencyMs: 500,
    fetchImpl: async () => {
      throw new Error("ECONNREFUSED");
    },
  });
  assert.equal(failReport.ok, false);
  assert.equal(failReport.summary.failed, 18);
  const failSummary = formatVerifySummary(failReport);
  assert.match(failSummary, /Live Verification: FAIL \(0\/18 checks\)/u);
  assert.match(failSummary, /ECONNREFUSED/u);
});

test("verifyLiveMonitor reports each JSON route contract error in order for empty payloads", async () => {
  const report = await verifyLiveMonitor({
    url: "http://127.0.0.1:8775",
    fetchImpl: async () => new Response(JSON.stringify({ schemaVersion: 1 })),
  });
  const errorsByRoute = Object.fromEntries(report.checks.map((c) => [c.route, c.errors]));
  const noTimestamp = "missing observedAt timestamp";
  assert.deepEqual(errorsByRoute["/healthz"], [noTimestamp, "expected healthz ok=true"]);
  assert.deepEqual(errorsByRoute["/api/status"], [
    noTimestamp,
    "missing summary object",
    "repositories must be an array",
  ]);
  assert.deepEqual(errorsByRoute["/api/traces"], [noTimestamp, "traces must be an array"]);
  assert.deepEqual(errorsByRoute["/api/worktrees"], [noTimestamp, "entries must be an array"]);
  assert.deepEqual(errorsByRoute["/api/runs"], ["runs must be an array"]);
  assert.deepEqual(errorsByRoute["/api/fragment"], [
    "missing rendered <main> html fragment",
    "missing hub string",
    "missing hubLabel string",
  ]);
  assert.deepEqual(errorsByRoute["/api/session"], [
    "missing csrfToken string",
    "allowedRepositories must be an array",
  ]);
  assert.deepEqual(errorsByRoute["/api/bottlenecks"], [
    noTimestamp,
    "bottlenecks must be an array",
    "mainRedByRepo must be an array",
    "missing kpiRollup object",
    "missing spendBreakdown object",
    "missing wasteSummary object",
  ]);
});

test("verifyLiveMonitor retries transient /healthz request errors until ready within waitReadyMs", async () => {
  const health = healthFetch((call) => {
    if (call <= 2) throw new Error("connect ECONNREFUSED 127.0.0.1:8775");
    return call === 3 ? respondRoute("/healthz", INITIALIZING_HEALTH) : undefined;
  });
  let clock = 1000;
  const sleeps: number[] = [];
  const report = await verifyLiveMonitor({
    url: "http://127.0.0.1:8775",
    maxLatencyMs: 500,
    waitReadyMs: 500,
    nowMs: () => {
      clock += 10;
      return clock;
    },
    sleep: async (ms) => {
      sleeps.push(ms);
      clock += ms;
    },
    fetchImpl: health.fetchImpl,
  });

  assert.equal(health.healthCalls(), 4);
  assert.equal(sleeps.length, 3);
  assert.equal(report.ok, true);
  assert.equal(report.summary.passed, 18);
  assert.equal(report.summary.failed, 0);
});

test("verifyLiveMonitor fails /healthz once waitReadyMs expires on persistent request errors", async () => {
  const health = healthFetch(() => {
    throw new Error("connect ECONNREFUSED 127.0.0.1:8775");
  });
  let clock = 1000;
  const sleeps: number[] = [];
  const report = await verifyLiveMonitor({
    url: "http://127.0.0.1:8775",
    maxLatencyMs: 500,
    waitReadyMs: 65,
    nowMs: () => clock,
    sleep: async (ms) => {
      sleeps.push(ms);
      clock += ms;
    },
    fetchImpl: health.fetchImpl,
  });

  assert.equal(health.healthCalls(), 4);
  assert.deepEqual(sleeps, [25, 25, 15]);
  const healthCheck = report.checks.find((c) => c.route === "/healthz");
  assert.equal(healthCheck?.ok, false);
  assert.equal(healthCheck?.status, 0);
  assert.ok(healthCheck?.errors.some((e) => e.includes("ECONNREFUSED")));
});

test("verifyLiveMonitor fails immediately without sleeping on request error when waitReadyMs is 0", async () => {
  const health = healthFetch(() => {
    throw new Error("connect ECONNREFUSED 127.0.0.1:8775");
  });
  let sleepCalls = 0;
  const report = await verifyLiveMonitor({
    url: "http://127.0.0.1:8775",
    maxLatencyMs: 500,
    waitReadyMs: 0,
    nowMs: () => 1000,
    sleep: async () => {
      sleepCalls += 1;
    },
    fetchImpl: health.fetchImpl,
  });

  assert.equal(health.healthCalls(), 1);
  assert.equal(sleepCalls, 0);
  const healthCheck = report.checks.find((c) => c.route === "/healthz");
  assert.equal(healthCheck?.ok, false);
  assert.equal(healthCheck?.status, 0);
  assert.ok(healthCheck?.errors.some((e) => e.includes("ECONNREFUSED")));
});

test("verifyLiveMonitor fails immediately without sleeping on non-initializing HTTP 500 even when waitReadyMs > 0", async () => {
  const health = healthFetch(() => new Response("internal error", { status: 500 }));
  let sleepCalls = 0;
  const report = await verifyLiveMonitor({
    url: "http://127.0.0.1:8775",
    maxLatencyMs: 500,
    waitReadyMs: 500,
    nowMs: () => 1000,
    sleep: async () => {
      sleepCalls += 1;
    },
    fetchImpl: health.fetchImpl,
  });

  assert.equal(health.healthCalls(), 1);
  assert.equal(sleepCalls, 0);
  const healthCheck = report.checks.find((c) => c.route === "/healthz");
  assert.equal(healthCheck?.ok, false);
  assert.equal(healthCheck?.status, 500);
});

test("verifyLiveMonitor retries cleanly with fractional performance.now() timestamps inside remaining waitReadyMs window", async () => {
  const health = healthFetch((call) => {
    if (call === 1) throw new Error("connect ECONNREFUSED 127.0.0.1:8775");
    return call === 2 ? respondRoute("/healthz", INITIALIZING_HEALTH) : undefined;
  });
  let clock = 1000.37;
  const sleeps: number[] = [];
  const report = await verifyLiveMonitor({
    url: "http://127.0.0.1:8775",
    maxLatencyMs: 5000,
    waitReadyMs: 3500,
    nowMs: () => {
      clock += 0.13;
      return clock;
    },
    sleep: async (ms) => {
      sleeps.push(ms);
      clock += ms + 0.43;
    },
    fetchImpl: health.fetchImpl,
  });

  assert.equal(health.healthCalls(), 3);
  assert.equal(sleeps.length, 2);
  assert.equal(report.ok, true);
  assert.equal(report.summary.passed, 18);
});

test("verifyLiveMonitor bounds per-attempt /healthz timeout to waitReadyMs on hanging sockets", async () => {
  const hangingSockets = new Set<import("node:net").Socket>();
  const server = http.createServer((req, res) => {
    if (req.url === "/healthz") {
      if (req.socket) hangingSockets.add(req.socket);
      return;
    }
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("ok");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const startedAt = performance.now();
  try {
    const report = await verifyLiveMonitor({
      url: `http://127.0.0.1:${port}`,
      maxLatencyMs: 5000,
      waitReadyMs: 150,
      probeInvalidHost: async () => ({ status: 421, latencyMs: 1 }),
    });
    const elapsedMs = performance.now() - startedAt;
    const healthCheck = report.checks.find((c) => c.route === "/healthz");
    assert.equal(healthCheck?.ok, false);
    assert.equal(healthCheck?.status, 0);
    assert.ok(healthCheck?.errors.some((e) => /timeout|abort/iu.test(e)));
    assert.ok(
      elapsedMs < 1500,
      `expected hanging /healthz to abort near waitReadyMs (150ms), took ${Math.round(elapsedMs)}ms`,
    );
  } finally {
    for (const sock of hangingSockets) sock.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("verifyLiveMonitor exercises real node:http invalid-Host 421 guard against live server", async () => {
  const observedAt = "2026-12-21T10:00:00Z";
  const server = await startDashboardServer({
    getSnapshot: () => ({
      status: computeFleetStatus(
        [{ owner: "acme", repo: "web", observedAt, openReadyIssues: 0, prs: [] }],
        { observedAt },
      ),
      bottlenecks: analyzeBottlenecks({
        observedAt,
        events: [
          { kind: "e2e-lead-time", leadTimeMs: 1_000_000 },
          { kind: "pr-ci-hold", held: false, holdCount: 0, recheckCount: 0 },
          { kind: "merge-queue", evicted: false, residencyMs: 60_000 },
          { kind: "pr-merge", autonomous: true, reverted: false },
        ],
      }),
      traces: queryTraces([], { observedAt }),
      mainRedDurationMs: 0,
      budget: {
        requestsSent: 1,
        notModifiedHits: 0,
        remaining: 4900,
        limit: 5000,
        resetAtIso: "2026-12-21T11:00:00Z",
        peakUtilizationRatio: 0.02,
      },
    }),
  });
  try {
    const report = await verifyLiveMonitor({ url: server.url, maxLatencyMs: 5000 });
    const hostCheck = report.checks.find((c) => c.route === "security:invalid-host");
    assert.equal(hostCheck?.ok, true);
    assert.equal(hostCheck?.status, 421);
  } finally {
    await server.close();
  }
});

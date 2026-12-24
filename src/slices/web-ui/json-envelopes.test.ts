import assert from "node:assert/strict";
import { test } from "node:test";

import { analyzeBottlenecks } from "../bottlenecks/index.ts";
import { createMonitorDaemon } from "../daemon/index.ts";
import { computeFleetStatus } from "../status/index.ts";
import { queryTraces } from "../trace/index.ts";
import { startDashboardServer } from "./index.ts";
import { scrubSecrets } from "./secret-scrub.ts";

test("all agent JSON endpoints return uniform schemaVersion: 1 envelopes including null worktrees", async () => {
  const observedAt = "2026-12-21T10:00:00Z";
  const server = await startDashboardServer({
    getSnapshot: () => ({
      status: computeFleetStatus(
        [{ owner: "acme", repo: "web", observedAt, openReadyIssues: 1, prs: [] }],
        { observedAt },
      ),
      bottlenecks: analyzeBottlenecks({ observedAt }),
      traces: queryTraces([], { observedAt }),
    }),
  });
  try {
    for (const route of [
      "/healthz",
      "/api/state",
      "/api/bottlenecks",
      "/api/status",
      "/api/traces",
      "/api/worktrees",
      "/api/runs",
      "/api/session",
      "/api/fragment",
    ]) {
      const res = await fetch(`${server.url}${route}`);
      assert.equal(res.status, 200, `${route} expected 200`);
      const body = (await res.json()) as { readonly schemaVersion?: unknown };
      assert.equal(body.schemaVersion, 1, `${route} missing schemaVersion: 1`);
    }

    const wt = (await (await fetch(`${server.url}/api/worktrees`)).json()) as {
      readonly schemaVersion: number;
      readonly available: boolean;
      readonly readOnly: boolean;
      readonly entries: readonly unknown[];
    };
    assert.equal(wt.schemaVersion, 1);
    assert.equal(wt.available, false);
    assert.equal(wt.readOnly, true);
    assert.deepEqual(wt.entries, []);
  } finally {
    await server.close();
  }
});

test("/healthz exposes truthful 5-pillar tri-state health report and sets ok: false when a critical pillar is failing", async () => {
  const observedAt = "2026-12-22T12:00:00Z";
  let mode: "healthy" | "degraded" | "failing" = "healthy";
  const server = await startDashboardServer({
    getSnapshot: () => {
      const baseStatus = computeFleetStatus(
        [{ owner: "acme", repo: "web", observedAt, openReadyIssues: 1, prs: [] }],
        { observedAt },
      );
      if (mode === "healthy") {
        return {
          status: baseStatus,
          bottlenecks: analyzeBottlenecks({ observedAt }),
          traces: queryTraces([], { observedAt }),
          budget: {
            requestsSent: 10,
            notModifiedHits: 4,
            remaining: 4500,
            limit: 5000,
            resetAtIso: "2026-12-22T13:00:00Z",
            peakUtilizationRatio: 0.1,
          },
          worktrees: {
            schemaVersion: 1 as const,
            observedAt,
            readOnly: true as const,
            totalWorktrees: 2,
            dirtyCount: 0,
            staleCount: 0,
            lockedCount: 0,
            uncheckedCount: 0,
            entries: [],
          },
          collector: {
            discoveryMode: "org" as const,
            org: "acme",
            cycleCount: 3,
            completedAt: observedAt,
            lastCycleAt: observedAt,
            tokenSource: "gh-token-exec",
            errors: [],
          },
        };
      }
      if (mode === "degraded") {
        return {
          status: baseStatus,
          bottlenecks: analyzeBottlenecks({ observedAt }),
          traces: queryTraces([], { observedAt }),
          budget: {
            requestsSent: 4200,
            notModifiedHits: 100,
            remaining: 800,
            limit: 5000,
            resetAtIso: "2026-12-22T13:00:00Z",
            peakUtilizationRatio: 0.84,
          },
          worktrees: {
            schemaVersion: 1 as const,
            observedAt,
            readOnly: true as const,
            totalWorktrees: 30,
            dirtyCount: 1,
            staleCount: 0,
            lockedCount: 0,
            uncheckedCount: 5,
            entries: [],
          },
          collector: {
            discoveryMode: "org" as const,
            org: "acme",
            cycleCount: 3,
            completedAt: observedAt,
            lastCycleAt: observedAt,
            tokenSource: "none",
            errors: [],
          },
        };
      }
      return {
        status: computeFleetStatus([], { observedAt }),
        bottlenecks: analyzeBottlenecks({ observedAt }),
        traces: queryTraces([], { observedAt }),
        mainRedByRepo: [
          {
            repository: "acme/web",
            durationMs: 600_000,
            currentlyRed: true,
            intervals: [
              { startAt: "2026-12-22T11:50:00Z", endAt: observedAt, durationMs: 600_000 },
            ],
          },
        ],
        budget: {
          requestsSent: 5000,
          notModifiedHits: 0,
          remaining: 0,
          limit: 5000,
          resetAtIso: "2026-12-22T13:00:00Z",
          peakUtilizationRatio: 1,
        },
        collector: {
          discoveryMode: "org" as const,
          org: "acme",
          cycleCount: 3,
          completedAt: observedAt,
          lastCycleAt: observedAt,
          tokenSource: "gh-token-exec",
          errors: [{ repository: "*", message: "rate limit exhausted", fatal: true }],
        },
      };
    },
  });

  type HealthPayload = {
    readonly ok: boolean;
    readonly status: string;
    readonly lastCycleAt: string | null;
    readonly pillars: Record<string, { readonly state: string; readonly detail: string }>;
  };

  try {
    const h1 = (await (await fetch(`${server.url}/healthz`)).json()) as HealthPayload;
    assert.equal(h1.ok, true);
    assert.equal(h1.status, "healthy");
    assert.equal(h1.lastCycleAt, observedAt);
    assert.equal(h1.pillars.collector?.state, "healthy");
    assert.equal(h1.pillars.apiBudget?.state, "healthy");
    assert.equal(h1.pillars.mainBranches?.state, "healthy");
    assert.equal(h1.pillars.localHost?.state, "healthy");
    assert.equal(h1.pillars.credentials?.state, "healthy");

    mode = "degraded";
    const h2 = (await (await fetch(`${server.url}/healthz`)).json()) as HealthPayload;
    assert.equal(h2.ok, true);
    assert.equal(h2.status, "degraded");
    assert.equal(h2.pillars.apiBudget?.state, "degraded");
    assert.equal(h2.pillars.localHost?.state, "degraded");
    assert.equal(h2.pillars.credentials?.state, "degraded");

    mode = "failing";
    const h3 = (await (await fetch(`${server.url}/healthz`)).json()) as HealthPayload;
    assert.equal(h3.ok, false);
    assert.equal(h3.status, "failing");
    assert.equal(h3.pillars.collector?.state, "failing");
    assert.equal(h3.pillars.apiBudget?.state, "failing");
    assert.equal(h3.pillars.mainBranches?.state, "failing");
    assert.equal(h3.pillars.localHost?.state, "unconfigured");
  } finally {
    await server.close();
  }
});

test("/healthz handles token-cmd-failed, non-fatal '*' warnings, paused start, failed first cycle, explicit null token, and narrow secret scrubbing", async () => {
  const observedAt = "2026-12-22T12:00:00Z";
  const freshStatus = computeFleetStatus(
    [{ owner: "acme", repo: "web", observedAt, openReadyIssues: 1, prs: [] }],
    { observedAt },
  );
  const scenarios = {
    tokenCmdFailed: {
      status: freshStatus,
      bottlenecks: analyzeBottlenecks({ observedAt }),
      traces: queryTraces([], { observedAt }),
      collector: {
        discoveryMode: "org" as const,
        org: "acme",
        cycleCount: 2,
        tokenSource: "token-cmd-failed",
        errors: [],
      },
    },
    nonFatalWildcard: {
      status: freshStatus,
      bottlenecks: analyzeBottlenecks({ observedAt }),
      traces: queryTraces([], { observedAt }),
      collector: {
        discoveryMode: "org" as const,
        org: "acme",
        cycleCount: 2,
        tokenSource: "gh-token-exec",
        errors: [{ repository: "*", message: "disk cache write failed: EACCES" }],
      },
    },
    pausedInit: {
      status: computeFleetStatus([], { observedAt }),
      bottlenecks: analyzeBottlenecks({ observedAt }),
      traces: queryTraces([], { observedAt }),
      collector: {
        discoveryMode: "org" as const,
        org: "acme",
        cycleCount: 0,
        tokenSource: "gh-token-exec",
        collection: {
          state: "paused" as const,
          enabled: false as const,
          pollIntervalMs: 60_000,
          budgetReserve: 2000,
          source: "app" as const,
          message: "Paused at startup",
        },
        errors: [],
      },
    },
    failedFirstCycle: {
      status: computeFleetStatus([], { observedAt }),
      bottlenecks: analyzeBottlenecks({ observedAt }),
      traces: queryTraces([], { observedAt }),
      collector: {
        discoveryMode: "org" as const,
        org: "acme",
        cycleCount: 0,
        tokenSource: "gh-token-exec",
        errors: [{ repository: "*", message: "initial discovery failed", fatal: true }],
      },
    },
  };
  let activeKey: keyof typeof scenarios = "tokenCmdFailed";
  const server = await startDashboardServer({ getSnapshot: () => scenarios[activeKey] });
  type HealthBody = {
    readonly ok: boolean;
    readonly status: string;
    readonly pillars: Record<string, { readonly state: string; readonly detail: string }>;
  };
  try {
    const tcf = (await (await fetch(`${server.url}/healthz`)).json()) as HealthBody;
    assert.equal(tcf.ok, false);
    assert.equal(tcf.pillars.credentials?.state, "failing");

    activeKey = "nonFatalWildcard";
    const nfw = (await (await fetch(`${server.url}/healthz`)).json()) as HealthBody;
    assert.equal(nfw.ok, true);
    assert.equal(nfw.pillars.collector?.state, "degraded");

    activeKey = "pausedInit";
    const pi = (await (await fetch(`${server.url}/healthz`)).json()) as HealthBody;
    assert.equal(pi.ok, true);
    assert.equal(pi.pillars.collector?.state, "degraded");

    activeKey = "failedFirstCycle";
    const ffc = (await (await fetch(`${server.url}/healthz`)).json()) as HealthBody;
    assert.equal(ffc.ok, false);
    assert.equal(ffc.pillars.collector?.state, "failing");
  } finally {
    await server.close();
  }

  const nullTokenDaemon = createMonitorDaemon({
    repos: [{ owner: "acme", repo: "web" }],
    token: null,
    resolveGhqRoot: () => null,
    fetchRepo: async (r, obs) => ({ ...r, observedAt: obs, prs: [] }),
  });
  const nullTokenState = await nullTokenDaemon.runCycle();
  nullTokenDaemon.stop();
  assert.equal(nullTokenState.tokenSource, "unauthenticated");

  const defaultScrubbed = scrubSecrets({
    credentials: { state: "healthy", detail: "secret" },
    pillars: { credentials: { state: "healthy", detail: "secret" } },
  }) as unknown as {
    readonly credentials: string;
    readonly pillars: { readonly credentials: string };
  };
  assert.equal(defaultScrubbed.credentials, "[REDACTED]");
  assert.equal(defaultScrubbed.pillars.credentials, "[REDACTED]");

  const healthScrubbed = scrubSecrets(
    {
      pillars: {
        password: "x",
        credentials: { state: "healthy", detail: "ghp_secretTokenValue1234" },
      },
      credentials: { state: "healthy", detail: "secret" },
    },
    { preserveHealthPillarCredentials: true },
  ) as unknown as {
    readonly pillars: {
      readonly password: string;
      readonly credentials: { readonly state: string; readonly detail: string };
    };
    readonly credentials: string;
  };
  assert.equal(healthScrubbed.pillars.password, "[REDACTED]");
  assert.equal(healthScrubbed.pillars.credentials.state, "healthy");
  assert.equal(healthScrubbed.pillars.credentials.detail, "[REDACTED]");
  assert.equal(healthScrubbed.credentials, "[REDACTED]");

  let lazyGetterCalls = 0;
  const lazyServer = await startDashboardServer({
    getSnapshot: () => ({
      status: freshStatus,
      bottlenecks: analyzeBottlenecks({ observedAt }),
      traces: queryTraces([], { observedAt }),
      get worktrees() {
        lazyGetterCalls += 1;
        return null;
      },
    }),
  });
  try {
    const lazyHealth = (await (await fetch(`${lazyServer.url}/healthz`)).json()) as HealthBody;
    assert.equal(lazyGetterCalls, 0);
    assert.equal(lazyHealth.pillars.localHost?.state, "unconfigured");
  } finally {
    await lazyServer.close();
  }
});

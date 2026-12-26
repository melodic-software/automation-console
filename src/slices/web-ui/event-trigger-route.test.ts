import assert from "node:assert/strict";
import test from "node:test";

import type { IncomingDaemonEvent } from "../daemon/index.ts";
import { type DashboardSnapshot, startDashboardServer } from "./dashboard-server.ts";

function makeSnapshot(): DashboardSnapshot {
  return {
    status: {
      observedAt: "2026-12-26T23:35:00Z",
      repositories: [],
      summary: { repoCount: 0, totalPrs: 0, totalIssues: 0, totalRuns: 0 },
    },
    bottlenecks: { bottlenecks: [], summary: { total: 0 } },
    traces: { traces: [] },
    worktrees: null,
    budget: { totalRequests: 0, conditionalHits: 0, limit: 5000, remaining: 5000 },
    history: [],
    repoConventions: [],
    collector: { cycleCount: 1 },
  } as unknown as DashboardSnapshot;
}

test("POST /api/events/trigger enforces loopback CSRF/Origin, JSON content-type, and repo validation", async () => {
  const received: IncomingDaemonEvent[] = [];
  const server = await startDashboardServer({
    getSnapshot: makeSnapshot,
    snapshotWatchIntervalMs: 0,
    heartbeatIntervalMs: 0,
    onExternalEvent: (ev) => received.push(ev),
  });

  try {
    const getRes = await fetch(`${server.url}/api/events/trigger`);
    assert.equal(getRes.status, 405);
    assert.equal(getRes.headers.get("allow"), "POST");

    const noCsrf = await fetch(`${server.url}/api/events/trigger`, {
      method: "POST",
      headers: { Origin: server.url, "Content-Type": "application/json" },
      body: JSON.stringify({ type: "pr.review", repository: "acme/app" }),
    });
    assert.equal(noCsrf.status, 403);

    const badOrigin = await fetch(`${server.url}/api/events/trigger`, {
      method: "POST",
      headers: {
        Origin: "https://evil.example.com",
        "Content-Type": "application/json",
        "X-Console-Token": server.csrfToken,
      },
      body: JSON.stringify({ type: "pr.review", repository: "acme/app" }),
    });
    assert.equal(badOrigin.status, 403);

    const badType = await fetch(`${server.url}/api/events/trigger`, {
      method: "POST",
      headers: {
        Origin: server.url,
        "Content-Type": "text/plain",
        "X-Console-Token": server.csrfToken,
      },
      body: "{}",
    });
    assert.equal(badType.status, 415);

    const badRepo = await fetch(`${server.url}/api/events/trigger`, {
      method: "POST",
      headers: {
        Origin: server.url,
        "Content-Type": "application/json",
        "X-Console-Token": server.csrfToken,
      },
      body: JSON.stringify({ type: "pr.review", repository: "acme/.." }),
    });
    assert.equal(badRepo.status, 400);

    const okRes = await fetch(`${server.url}/api/events/trigger`, {
      method: "POST",
      headers: {
        Origin: server.url,
        "Content-Type": "application/json",
        "X-Console-Token": server.csrfToken,
      },
      body: JSON.stringify({
        type: "com.github.pull_request.review.submitted.v1",
        data: { api_url: "https://api.github.com/repos/acme/console/pulls/247" },
      }),
    });
    assert.equal(okRes.status, 202);
    const json = (await okRes.json()) as {
      ok: boolean;
      accepted: boolean;
      repository: string;
      type: string;
    };
    assert.equal(json.ok, true);
    assert.equal(json.accepted, true);
    assert.equal(json.repository, "acme/console");
    assert.equal(received.length, 1);
    assert.equal(received[0]?.repository, "acme/console");
    assert.equal(received[0]?.type, "com.github.pull_request.review.submitted.v1");

    server.publishEvent(
      {
        schemaVersion: 1,
        eventId: "ext-1",
        eventType: "stage.progressed",
        timestamp: "2026-12-26T23:45:00Z",
        repository: "acme/console",
        stage: "event-source",
        status: "running",
        runRef: {
          id: "event-source-1",
          url: "https://github.com/acme/console",
          runner: "github-actions",
          attempt: 1,
        },
        deepLinks: [],
      },
      { eventName: "event-source.received", persist: false },
    );
    const runsRes = await fetch(`${server.url}/api/runs`);
    assert.equal(runsRes.status, 200);
    const runsJson = (await runsRes.json()) as { runs: readonly { runId: string }[] };
    assert.equal(
      runsJson.runs.some((r) => r.runId.startsWith("event-source-")),
      false,
    );
  } finally {
    await server.close();
  }
});

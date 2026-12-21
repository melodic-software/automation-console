import assert from "node:assert/strict";
import { test } from "node:test";

import { analyzeBottlenecks } from "../bottlenecks/index.ts";
import { computeFleetStatus } from "../status/index.ts";
import { queryTraces } from "../trace/index.ts";
import { startDashboardServer } from "./index.ts";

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

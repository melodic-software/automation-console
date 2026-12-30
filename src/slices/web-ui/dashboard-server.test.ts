import assert from "node:assert/strict";
import { test } from "node:test";

import { startDashboardServer } from "./dashboard-server.ts";
import { makeRepoSnapshot } from "./test-server.ts";

test("server sends media-src 'self' CSP and Cache-Control: no-cache on HTML views while keeping APIs no-store", async () => {
  const server = await startDashboardServer({
    getSnapshot: () => makeRepoSnapshot(["acme/web"]),
    terminal: { enabled: true },
  });
  try {
    const rootRes = await fetch(`${server.url}/`);
    assert.equal(rootRes.status, 200);
    assert.equal(rootRes.headers.get("cache-control"), "no-cache");
    const csp = rootRes.headers.get("content-security-policy") ?? "";
    assert.match(csp, /media-src 'self';/u);
    assert.doesNotMatch(csp, /'unsafe-inline'/u);

    const reportRes = await fetch(`${server.url}/report`);
    assert.equal(reportRes.status, 200);
    assert.equal(reportRes.headers.get("cache-control"), "no-cache");

    const stateRes = await fetch(`${server.url}/api/state`);
    assert.equal(stateRes.status, 200);
    assert.equal(stateRes.headers.get("cache-control"), "no-store");
  } finally {
    await server.close();
  }
});

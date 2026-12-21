import assert from "node:assert/strict";
import { test } from "node:test";

import type { CollectionStatus } from "../../shared/types.ts";
import { analyzeBottlenecks } from "../bottlenecks/index.ts";
import { computeFleetStatus } from "../status/index.ts";
import { queryTraces } from "../trace/index.ts";
import { type DashboardSnapshot, startDashboardServer } from "./index.ts";

const OBSERVED_AT = "2026-12-13T19:00:00Z";
const FORM = { "content-type": "application/x-www-form-urlencoded" };

function snapshot(collection: CollectionStatus | undefined): DashboardSnapshot {
  return {
    status: computeFleetStatus([], { observedAt: OBSERVED_AT }),
    bottlenecks: analyzeBottlenecks({ observedAt: OBSERVED_AT }),
    traces: queryTraces([], { observedAt: OBSERVED_AT }),
    collector: {
      discoveryMode: "org",
      org: "acme",
      pollIntervalMs: 300_000,
      cycleCount: 4,
      completedAt: OBSERVED_AT,
      errors: [],
      ...(collection ? { collection } : {}),
    },
  };
}

const PAUSED: CollectionStatus = {
  state: "paused",
  enabled: false,
  pollIntervalMs: 300_000,
  budgetReserve: 2000,
  source: "app",
  message: "Collection is switched off.",
};

test("POST /settings is refused with 405 when no collection control is wired", async () => {
  const server = await startDashboardServer({
    getSnapshot: () => snapshot(undefined),
  });
  try {
    const res = await fetch(`${server.url}/settings`, {
      method: "POST",
      headers: FORM,
      body: "enabled=off",
    });
    assert.equal(res.status, 405);
  } finally {
    await server.close();
  }
});

test("POST /settings applies same-origin form posts with valid CSRF and refuses missing/bad CSRF or cross-site ones", async () => {
  const applied: unknown[] = [];
  const server = await startDashboardServer({
    getSnapshot: () => snapshot(PAUSED),
    updateCollection: (change) => {
      if (
        change.kind === "patch" &&
        change.pollIntervalMs !== undefined &&
        change.pollIntervalMs < 30_000
      ) {
        throw new RangeError("interval must be 30 s to 1 h");
      }
      applied.push(change);
    },
  });
  const post = (headers: Record<string, string>, body: string) =>
    fetch(`${server.url}/settings`, {
      method: "POST",
      redirect: "manual",
      headers: { ...FORM, ...headers },
      body,
    });
  try {
    const sessionRes = await fetch(`${server.url}/api/session`);
    assert.equal(sessionRes.status, 200);
    const session = (await sessionRes.json()) as { readonly csrfToken: string };
    const token = session.csrfToken;
    assert.equal(typeof token, "string");
    assert.ok(token.length >= 16);

    const html = await (await fetch(`${server.url}/`)).text();
    const csrfMatch = html.match(/name="_csrf" value="([^"]+)"/u);
    assert.ok(csrfMatch?.[1], "live HTML /settings form must include _csrf");
    assert.equal(csrfMatch[1], token);

    const missingCsrf = await post(
      { origin: server.url, "sec-fetch-site": "same-origin" },
      "enabled=off",
    );
    assert.equal(missingCsrf.status, 403);

    const badHeaderCsrf = await post(
      {
        origin: server.url,
        "sec-fetch-site": "same-origin",
        "x-console-token": "wrong-token",
      },
      "enabled=off",
    );
    assert.equal(badHeaderCsrf.status, 403);

    const badFormCsrf = await post({ origin: server.url }, "enabled=off&_csrf=wrong-token");
    assert.equal(badFormCsrf.status, 403);

    const okViaHeader = await post(
      {
        origin: server.url,
        "sec-fetch-site": "same-origin",
        "x-console-token": token,
      },
      "enabled=off&return=%2F%3Frepo%3Dacme%252Fapp",
    );
    assert.equal(okViaHeader.status, 303);
    assert.equal(okViaHeader.headers.get("location"), "/?repo=acme%2Fapp");

    const intervalViaFormCsrf = await post(
      {},
      `interval=300&return=%2F%2Fevil.example&_csrf=${encodeURIComponent(token)}`,
    );
    assert.equal(intervalViaFormCsrf.status, 303);
    assert.equal(intervalViaFormCsrf.headers.get("location"), "/");

    const reset = await post({ origin: server.url, "x-console-token": token }, "reset=1");
    assert.equal(reset.status, 303);
    assert.deepEqual(applied, [
      { kind: "patch", enabled: false },
      { kind: "patch", pollIntervalMs: 300_000 },
      { kind: "reset" },
    ]);

    const crossOrigin = await post(
      { origin: "http://evil.example", "x-console-token": token },
      "enabled=off",
    );
    assert.equal(crossOrigin.status, 403);
    const crossSite = await post(
      { "sec-fetch-site": "cross-site", "x-console-token": token },
      "enabled=off",
    );
    assert.equal(crossSite.status, 403);
    const json = await fetch(`${server.url}/settings`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-console-token": token,
      },
      body: JSON.stringify({ enabled: "off" }),
    });
    assert.equal(json.status, 415);
    assert.equal((await post({ "x-console-token": token }, "interval=abc")).status, 400);
    assert.equal((await post({ "x-console-token": token }, "interval=5")).status, 400);
    assert.equal((await post({ "x-console-token": token }, "enabled=maybe")).status, 400);
    assert.equal((await post({ "x-console-token": token }, "x".repeat(4096))).status, 413);
    assert.equal(applied.length, 3);
  } finally {
    await server.close();
  }
});

test("a paused monitor shows a calm paused banner in HTML, /api/state, and /healthz", async () => {
  const server = await startDashboardServer({
    getSnapshot: () => snapshot(PAUSED),
    renderOptions: { refreshIntervalSec: 60 },
    updateCollection: () => {},
  });
  try {
    const html = await (await fetch(`${server.url}/`)).text();
    assert.match(
      html,
      /<section class="collection-banner" role="status" aria-label="Collection paused" data-collection="paused">/u,
    );
    assert.match(html, /2026-12-13 19:00:00 UTC/u);
    assert.match(html, /name="enabled" value="on">Resume collection<\/button>/u);
    assert.match(html, /name="reset" value="1">Reset to configured defaults<\/button>/u);
    assert.match(html, /<option value="300" selected>5 min<\/option>/u);
    assert.doesNotMatch(html, /http-equiv="refresh"/u);

    const reportHtml = await (await fetch(`${server.url}/report`)).text();
    assert.match(reportHtml, /<meta http-equiv="refresh" content="300">/u);

    const state = (await (await fetch(`${server.url}/api/state`)).json()) as {
      readonly collection: {
        readonly state: string;
        readonly enabled: boolean;
      };
    };
    assert.equal(state.collection.state, "paused");
    assert.equal(state.collection.enabled, false);
    const health = (await (await fetch(`${server.url}/healthz`)).json()) as {
      readonly collection: { readonly state: string };
    };
    assert.equal(health.collection.state, "paused");
  } finally {
    await server.close();
  }
});

test("an active monitor shows no banner, and a budget-reserve pause names when collection resumes", async () => {
  let collection: CollectionStatus = {
    ...PAUSED,
    state: "active",
    enabled: true,
    source: "config",
  };
  const server = await startDashboardServer({
    getSnapshot: () => snapshot(collection),
    updateCollection: () => {},
  });
  try {
    const active = await (await fetch(`${server.url}/`)).text();
    assert.doesNotMatch(active, /<section class="collection-banner"/u);
    assert.match(active, /name="enabled" value="off">Pause collection<\/button>/u);
    assert.doesNotMatch(active, /name="reset"/u);

    collection = {
      ...collection,
      state: "budget-reserve",
      message: "GitHub API budget reserve: 1500 of 5000 rest requests left.",
      resumeAt: "2026-12-13T20:00:00.000Z",
    };
    const reserve = await (await fetch(`${server.url}/`)).text();
    assert.match(
      reserve,
      /data-collection="budget-reserve"><span class="badge badge-danger">Paused: GitHub API budget reserve<\/span><p class="prose">GitHub API budget reserve: 1500 of 5000 rest requests left\./u,
    );
    const state = (await (await fetch(`${server.url}/api/state`)).json()) as {
      readonly collection: { readonly resumeAt?: string };
    };
    assert.equal(state.collection.resumeAt, "2026-12-13T20:00:00.000Z");
  } finally {
    await server.close();
  }
});

test("POST /settings returns HTTP 500 for unexpected non-RangeError failures even when Accept includes text/html", async () => {
  const logs: string[] = [];
  const server = await startDashboardServer({
    getSnapshot: () => snapshot(PAUSED),
    log: (line) => logs.push(line),
    updateCollection: () => {
      throw new Error("disk full writing settings");
    },
  });
  try {
    const res = await fetch(`${server.url}/settings`, {
      method: "POST",
      redirect: "manual",
      headers: {
        ...FORM,
        accept: "text/html",
        origin: server.url,
      },
      body: `enabled=on&return=%2F&_csrf=${encodeURIComponent(server.csrfToken)}`,
    });
    assert.equal(res.status, 500);
    assert.equal(res.headers.get("location"), null);
    const body = (await res.json()) as { readonly code: string; readonly error: string };
    assert.equal(body.code, "INTERNAL_ERROR");
    assert.match(body.error, /disk full writing settings/u);
    assert.ok(logs.some((line) => line.includes("status=500")));
  } finally {
    await server.close();
  }
});

test("POST /settings returns HTTP 200 JSON when Accept is application/json while preserving 303 for HTML forms", async () => {
  const applied: unknown[] = [];
  let collection: CollectionStatus = PAUSED;
  const server = await startDashboardServer({
    getSnapshot: () => snapshot(collection),
    updateCollection: (change) => {
      applied.push(change);
      if (change.kind === "patch" && typeof change.enabled === "boolean") {
        collection = change.enabled
          ? {
              pollIntervalMs: collection.pollIntervalMs,
              budgetReserve: collection.budgetReserve,
              source: collection.source,
              message: collection.message,
              enabled: true,
              state: "active",
            }
          : {
              pollIntervalMs: collection.pollIntervalMs,
              budgetReserve: collection.budgetReserve,
              source: collection.source,
              message: collection.message,
              enabled: false,
              state: "paused",
            };
      }
    },
  });
  try {
    const jsonRes = await fetch(`${server.url}/settings`, {
      method: "POST",
      redirect: "manual",
      headers: {
        ...FORM,
        accept: "application/json",
        origin: server.url,
        "x-console-token": server.csrfToken,
      },
      body: "enabled=on&return=%2F%3Fview%3Dpulls",
    });
    assert.equal(jsonRes.status, 200);
    assert.equal(jsonRes.headers.get("content-type"), "application/json; charset=utf-8");
    const payload = (await jsonRes.json()) as {
      readonly ok: boolean;
      readonly returnPath: string;
      readonly collection: { readonly state: string } | null;
    };
    assert.equal(payload.ok, true);
    assert.equal(payload.returnPath, "/?view=pulls");
    assert.equal(payload.collection?.state, "active");
    assert.deepEqual(applied, [{ kind: "patch", enabled: true }]);

    const htmlRes = await fetch(`${server.url}/settings`, {
      method: "POST",
      redirect: "manual",
      headers: {
        ...FORM,
        accept: "text/html,application/json",
        origin: server.url,
      },
      body: `enabled=off&return=%2F&_csrf=${encodeURIComponent(server.csrfToken)}`,
    });
    assert.equal(htmlRes.status, 303);
    assert.equal(htmlRes.headers.get("location"), "/?flash=settings-saved");
  } finally {
    await server.close();
  }
});

test("POST /settings action=refresh triggers manual refresh callback without mutating collection settings", async () => {
  let refreshes = 0;
  let updates = 0;
  const server = await startDashboardServer({
    getSnapshot: () => snapshot(PAUSED),
    updateCollection: () => {
      updates += 1;
    },
    triggerRefresh: () => {
      refreshes += 1;
    },
  });
  try {
    const jsonRes = await fetch(`${server.url}/settings`, {
      method: "POST",
      redirect: "manual",
      headers: {
        ...FORM,
        accept: "application/json",
        origin: server.url,
        "x-console-token": server.csrfToken,
      },
      body: "action=refresh&return=%2F",
    });
    assert.equal(jsonRes.status, 200);
    const payload = (await jsonRes.json()) as { readonly ok: boolean; readonly refreshed: boolean };
    assert.equal(payload.ok, true);
    assert.equal(payload.refreshed, true);
    assert.equal(refreshes, 1);
    assert.equal(updates, 0);

    const htmlRes = await fetch(`${server.url}/settings`, {
      method: "POST",
      redirect: "manual",
      headers: {
        ...FORM,
        accept: "text/html",
        origin: server.url,
      },
      body: `action=refresh&return=%2F&_csrf=${encodeURIComponent(server.csrfToken)}`,
    });
    assert.equal(htmlRes.status, 303);
    assert.equal(htmlRes.headers.get("location"), "/?flash=refresh-started");
    assert.equal(refreshes, 2);
  } finally {
    await server.close();
  }
});

test("server-truthful hilEnabled decouples read-only live console from HIL mode and /api/session exposes commandIndex.prs", async () => {
  const status = computeFleetStatus(
    [
      {
        owner: "acme",
        repo: "platform-api",
        observedAt: OBSERVED_AT,
        prTimestamps: [{ number: 108, title: "fix(rate-limit): tighten burst accounting" }],
        prs: [
          {
            number: 108,
            headSha: "b".repeat(40),
            baseRef: "main",
            state: "OPEN",
            isDraft: false,
            mergeable: "MERGEABLE",
            reviewDecision: "APPROVED",
            checks: [{ name: "CI", kind: "check", state: "FAILURE" }],
            unresolvedThreads: [],
            hadPreviousPassingCi: false,
            ownerGatePending: false,
          },
        ],
      },
    ],
    { observedAt: OBSERVED_AT },
  );
  const baseSnap: DashboardSnapshot = {
    status,
    bottlenecks: analyzeBottlenecks({ observedAt: OBSERVED_AT }),
    traces: queryTraces([], { observedAt: OBSERVED_AT }),
  };

  const roServer = await startDashboardServer({ getSnapshot: () => baseSnap });
  const hilServer = await startDashboardServer({
    getSnapshot: () => baseSnap,
    hil: { allowedRepositories: ["acme/platform-api"] },
  });
  try {
    const roRoot = await (await fetch(`${roServer.url}/`)).text();
    assert.match(roRoot, /data-hil-enabled="false"/u);
    assert.match(roRoot, /Local console \(read-only\)/u);
    assert.match(roRoot, /id="nav-progress"/u);
    assert.match(roRoot, /id="route-announcer"/u);
    assert.match(roRoot, /id="shortcuts-dialog"/u);

    const roPulls = await (await fetch(`${roServer.url}/?view=pulls`)).text();
    assert.doesNotMatch(roPulls, /data-hil-prefill/u);

    const roLive = await (await fetch(`${roServer.url}/?view=live`)).text();
    assert.match(roLive, /data-hil-readonly="true"/u);
    assert.doesNotMatch(roLive, /id="hil-dispatch-form"/u);

    const hilRoot = await (await fetch(`${hilServer.url}/`)).text();
    assert.match(hilRoot, /data-hil-enabled="true"/u);
    assert.match(hilRoot, /Local console \(HIL enabled\)/u);

    const hilPulls = await (await fetch(`${hilServer.url}/?view=pulls`)).text();
    assert.match(hilPulls, /data-hil-prefill/u);

    const hilLive = await (await fetch(`${hilServer.url}/?view=live`)).text();
    assert.match(hilLive, /id="hil-dispatch-form"/u);

    const sessionRes = await fetch(`${roServer.url}/api/session`);
    assert.equal(sessionRes.status, 200);
    const session = (await sessionRes.json()) as {
      readonly commandIndex: {
        readonly prs: readonly {
          readonly label: string;
          readonly sub: string;
          readonly href: string;
          readonly repo: string;
          readonly status: string;
        }[];
      };
    };
    assert.equal(session.commandIndex.prs.length, 1);
    assert.deepEqual(session.commandIndex.prs[0], {
      label: "#108 fix(rate-limit): tighten burst accounting",
      sub: "platform-api · Blocked",
      href: "/?view=pulls&repo=acme%2Fplatform-api&open=acme%2Fplatform-api%23108",
      repo: "acme/platform-api",
      status: "Blocked",
    });
  } finally {
    await roServer.close();
    await hilServer.close();
  }
});

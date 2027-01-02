import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { type TestContext, test } from "node:test";

import { createAuditLogger } from "./audit-log.ts";
import { CF_ACCESS_CLOCK_SKEW_SECONDS } from "./cf-access-jwt.ts";
import { startDashboardServer } from "./dashboard-server.ts";
import { type RemoteIngressOptions, startRemoteIngressAdapter } from "./remote-ingress-adapter.ts";

const ORIGIN = "https://console.example.org";
const PUBLIC_HOST = "console.example.org";
const KID = "key-1";
const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
const HIL_PATHS = ["/api/hil/async-resume", "/api/hil/release-hold"];

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

function mint(claims: Record<string, unknown> = {}): string {
  const head = encode({ alg: "RS256", kid: KID });
  const body = encode({
    iss: "https://acme.cloudflareaccess.com",
    aud: ["aud-tag"],
    email: "op@example.org",
    exp: Math.floor(Date.now() / 1000) + 600,
    ...claims,
  });
  const signature = sign("RSA-SHA256", Buffer.from(`${head}.${body}`), pair.privateKey);
  return `${head}.${body}.${signature.toString("base64url")}`;
}

const WITH_HIL_MUTATIONS: Partial<RemoteIngressOptions> = {
  allowHilMutations: true,
  allowedOrigin: ORIGIN,
  accessTeamDomain: "acme",
  accessAud: "aud-tag",
  allowedEmails: ["op@example.org"],
  fetchImpl: async () =>
    Response.json({ keys: [{ ...pair.publicKey.export({ format: "jwk" }), kid: KID }] }),
};

interface Seen {
  readonly method: string;
  readonly url: string;
  readonly headers: http.IncomingHttpHeaders;
  readonly body: string;
}

async function startUpstream(t: TestContext) {
  const seen: Seen[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const { method = "", url = "", headers } = req;
      seen.push({ method, url, headers, body: Buffer.concat(chunks).toString() });
      if (url === "/api/events") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write("data: first\n\n");
        return;
      }
      res.end("upstream-ok");
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return { port: address.port, seen };
}

function tempAudit(t: TestContext) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ingress-audit-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return createAuditLogger({ filePath: path.join(dir, "audit.jsonl") });
}

async function setup(t: TestContext, options: Partial<RemoteIngressOptions> = {}) {
  const auditLog = tempAudit(t);
  const upstream = await startUpstream(t);
  const ingress = await startRemoteIngressAdapter(
    { port: 0, auditLog, ...options },
    { host: "127.0.0.1", port: upstream.port },
  );
  t.after(() => ingress.close());
  return { upstream, ingress, auditLog };
}

function send(
  port: number,
  method: string,
  path: string,
  headers: http.OutgoingHttpHeaders = {},
  body?: string,
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port, method, path, headers, agent: false },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString() }),
        );
      },
    );
    req.on("upgrade", (res, socket) => {
      socket.destroy();
      resolve({ status: res.statusCode ?? 0, body: "upgraded" });
    });
    req.on("error", reject);
    req.end(body);
  });
}

const hilHeaders = (overrides: http.OutgoingHttpHeaders = {}): http.OutgoingHttpHeaders => ({
  host: PUBLIC_HOST,
  origin: ORIGIN,
  "sec-fetch-site": "same-origin",
  "content-type": "application/json",
  "cf-access-jwt-assertion": mint(),
  "x-console-token": "boot-token",
  ...overrides,
});

test("a read-only ingress proxies allowlisted reads with a rewritten Host", async (t) => {
  const { upstream, ingress } = await setup(t);
  const paths = [
    "/",
    "/app/main.js",
    "/app.js",
    "/styles.css",
    "/api/state?x=1",
    "/api/runs/a%2Fb/1/artifacts",
  ];
  for (const path of paths) {
    const res = await send(ingress.port, "GET", path, {
      host: PUBLIC_HOST,
      connection: "keep-alive, x-drop",
      "x-drop": "1",
    });
    assert.deepEqual(res, { status: 200, body: "upstream-ok" }, path);
  }
  assert.deepEqual(
    upstream.seen.map((s) => s.url),
    paths,
  );
  for (const { headers } of upstream.seen) {
    assert.equal(headers.host, `127.0.0.1:${upstream.port}`);
    assert.equal(headers["x-drop"], undefined);
  }
});

test("SSE chunks arrive before the upstream response ends", async (t) => {
  const { ingress } = await setup(t);
  const first = await new Promise<string>((resolve, reject) => {
    const req = http.get(`${ingress.url}/api/events`, (res) => {
      res.once("data", (chunk: Buffer) => {
        resolve(chunk.toString());
        req.destroy();
      });
    });
    req.on("error", reject);
  });
  assert.equal(first, "data: first\n\n");
});

for (const [name, options] of [
  ["a read-only ingress", {}],
  ["an ingress with HIL mutations", WITH_HIL_MUTATIONS],
] as const) {
  test(`${name} returns 403 for terminal, OTLP, events, settings, and unknown routes`, async (t) => {
    const { upstream, ingress } = await setup(t, options);
    const denied = [
      ["GET", "/api/terminal/sessions"],
      ["POST", "/api/terminal/sessions"],
      ["GET", "/app/../api/terminal/sessions"],
      ["GET", "/api/runs/%2e%2e/terminal/sessions"],
      ["GET", "//api/terminal/sessions"],
      ["GET", "/v1/traces"],
      ["POST", "/v1/logs"],
      ["POST", "/api/otlp/v1/traces"],
      ["POST", "/api/events"],
      ["POST", "/api/events/trigger"],
      ["POST", "/settings"],
      ["POST", "/api/hil/dispatch"],
      ["DELETE", "/api/state"],
      ["GET", "/api/inventory/x"],
    ];
    for (const [method = "", path = ""] of denied) {
      const res = await send(ingress.port, method, path, hilHeaders());
      assert.equal(res.status, 403, `${method} ${path}`);
    }
    const upgrade = await send(ingress.port, "GET", "/api/terminal/ws", {
      host: PUBLIC_HOST,
      connection: "Upgrade",
      upgrade: "websocket",
    });
    assert.equal(upgrade.status, 403);
    assert.equal(upstream.seen.length, 0);
  });
}

test("a read-only ingress denies HIL mutations even with a valid assertion", async (t) => {
  const { upstream, ingress } = await setup(t, { ...WITH_HIL_MUTATIONS, allowHilMutations: false });
  for (const path of HIL_PATHS) {
    assert.equal((await send(ingress.port, "POST", path, hilHeaders(), "{}")).status, 403);
  }
  assert.equal(upstream.seen.length, 0);
});

test("an ingress with HIL mutations rejects bad assertions, origins, and fetch metadata", async (t) => {
  const { upstream, ingress } = await setup(t, WITH_HIL_MUTATIONS);
  const rejected: http.OutgoingHttpHeaders[] = [
    { "cf-access-jwt-assertion": "" },
    { "cf-access-jwt-assertion": "a.b.c" },
    { "cf-access-jwt-assertion": mint({ exp: 1 }) },
    { "cf-access-jwt-assertion": mint({ aud: ["wrong"] }) },
    { "cf-access-jwt-assertion": mint({ email: "intruder@example.org" }) },
    { origin: "https://evil.example.org" },
    { origin: "" },
    { "sec-fetch-site": "cross-site" },
    { host: "rebound.example.org" },
  ];
  for (const path of HIL_PATHS) {
    for (const overrides of rejected) {
      const res = await send(ingress.port, "POST", path, hilHeaders(overrides), "{}");
      assert.equal(res.status, 403, JSON.stringify(overrides));
    }
  }
  assert.equal(upstream.seen.length, 0);
});

test("an ingress with HIL mutations forwards verified mutations with loopback Host and Origin", async (t) => {
  const { upstream, ingress } = await setup(t, WITH_HIL_MUTATIONS);
  for (const path of HIL_PATHS) {
    const res = await send(ingress.port, "POST", path, hilHeaders(), '{"a":1}');
    assert.equal(res.status, 200, path);
  }
  assert.deepEqual(
    upstream.seen.map((s) => [s.method, s.url, s.body]),
    HIL_PATHS.map((path) => ["POST", path, '{"a":1}']),
  );
  for (const { headers } of upstream.seen) {
    assert.equal(headers.host, `127.0.0.1:${upstream.port}`);
    assert.equal(headers.origin, `http://127.0.0.1:${upstream.port}`);
    assert.equal(headers["x-console-token"], "boot-token");
    assert.equal(headers["cf-access-jwt-assertion"], undefined);
  }
});

test("the real dashboard still enforces its boot CSRF token behind the adapter", async (t) => {
  const dashboard = await startDashboardServer({
    getSnapshot: () => ({ repoConventions: [], status: { repositories: [] } }) as never,
    snapshotWatchIntervalMs: 0,
    auditLog: { filePath: tempAudit(t).filePath },
  });
  t.after(() => dashboard.close());
  const ingress = await startRemoteIngressAdapter(
    { port: 0, auditLog: dashboard.auditLog, ...WITH_HIL_MUTATIONS },
    dashboard,
  );
  t.after(() => ingress.close());

  const session = await send(ingress.port, "GET", "/api/session", { host: PUBLIC_HOST });
  assert.equal(session.status, 200);
  for (const path of HIL_PATHS) {
    const bad = await send(ingress.port, "POST", path, hilHeaders(), "{}");
    assert.match(bad.body, /FORBIDDEN_CSRF/u);
    const headers = hilHeaders({ "x-console-token": dashboard.csrfToken });
    const good = await send(ingress.port, "POST", path, headers, "{}");
    assert.doesNotMatch(good.body, /FORBIDDEN_CSRF|FORBIDDEN_ORIGIN|INVALID_HOST/u);
  }
});

test("startup fails closed on unsafe configuration", async () => {
  const dashboard = { host: "127.0.0.1", port: 8775 };
  const invalid: Partial<RemoteIngressOptions>[] = [
    { port: dashboard.port },
    { host: "0.0.0.0" },
    { allowedOrigin: "http://console.example.org" },
    { ...WITH_HIL_MUTATIONS, allowedOrigin: undefined },
    { ...WITH_HIL_MUTATIONS, accessTeamDomain: undefined },
    { ...WITH_HIL_MUTATIONS, accessAud: undefined },
    { ...WITH_HIL_MUTATIONS, allowedEmails: undefined },
    { ...WITH_HIL_MUTATIONS, allowedEmails: [] },
    { ...WITH_HIL_MUTATIONS, allowedEmails: [" "] },
  ];
  for (const options of invalid) {
    await assert.rejects(
      startRemoteIngressAdapter({ port: 0, ...options }, dashboard),
      RangeError,
      JSON.stringify(options),
    );
  }
});

test("remote HIL decisions are audited with the verified email and never the token", async (t) => {
  const { ingress, auditLog } = await setup(t, WITH_HIL_MUTATIONS);
  const token = mint();
  const forged = mint({ email: "intruder@example.org" });
  for (const route of HIL_PATHS) {
    const ok = hilHeaders({ "cf-access-jwt-assertion": token });
    assert.equal((await send(ingress.port, "POST", `${route}?x=1`, ok, "{}")).status, 200);
    for (const overrides of [
      { "cf-access-jwt-assertion": forged },
      { origin: "https://evil.example.org" },
      { host: "rebound.example.org" },
    ]) {
      const res = await send(ingress.port, "POST", route, hilHeaders(overrides), "{}");
      assert.equal(res.status, 403);
    }
  }
  const expected = HIL_PATHS.flatMap((route) => {
    const action = route.replace("/api/hil/", "hil.");
    const entry = (outcome: string, accessEmail: string) => ({
      action,
      outcome,
      details: { remoteIngress: true, accessEmail, path: route },
    });
    return [entry("allowed", "op@example.org"), entry("denied", "unknown")];
  });
  assert.deepEqual(
    auditLog.readRecent().map(({ action, outcome, details }) => ({ action, outcome, details })),
    expected,
  );
  await ingress.close();
  assert.deepEqual(
    auditLog
      .readRecent()
      .slice(-2)
      .map(({ action, outcome, details }) => ({ action, outcome, details })),
    HIL_PATHS.map((route) => ({
      action: route.replace("/api/hil/", "hil."),
      outcome: "denied",
      details: { remoteIngress: true, accessEmail: "unknown", path: route, suppressed: 2 },
    })),
  );
  const file = readFileSync(auditLog.filePath, "utf8");
  for (const secret of [token, forged, ...token.split("."), "boot-token"]) {
    assert.equal(file.includes(secret), false);
  }
});

test("reads need a valid assertion when requireJwtForReads is on", async (t) => {
  const { upstream, ingress, auditLog } = await setup(t, {
    ...WITH_HIL_MUTATIONS,
    allowHilMutations: false,
    allowedOrigin: undefined,
    requireJwtForReads: true,
  });
  const rejected: http.OutgoingHttpHeaders[] = [
    {},
    { "cf-access-jwt-assertion": "a.b.c" },
    { "cf-access-jwt-assertion": mint({ exp: 1 }) },
  ];
  for (const method of ["GET", "HEAD"]) {
    for (const route of ["/", "/api/state", "/api/events", "/app/main.js"]) {
      for (const headers of rejected) {
        assert.equal((await send(ingress.port, method, route, headers)).status, 403, route);
      }
    }
  }
  assert.equal(upstream.seen.length, 0);
  const headers = { "cf-access-jwt-assertion": mint() };
  const res = await send(ingress.port, "GET", "/api/state", headers);
  assert.deepEqual(res, { status: 200, body: "upstream-ok" });
  assert.equal(upstream.seen[0]?.headers["cf-access-jwt-assertion"], undefined);
  for (const route of HIL_PATHS) {
    assert.equal((await send(ingress.port, "POST", route, hilHeaders(), "{}")).status, 403);
  }
  assert.equal(upstream.seen.length, 1);
  assert.deepEqual(
    auditLog.readRecent().map(({ action, outcome, details }) => ({ action, outcome, details })),
    [
      {
        action: "remote-ingress.read",
        outcome: "denied",
        details: { remoteIngress: true, accessEmail: "unknown", path: "/" },
      },
    ],
  );
});

test("open SSE stream closes when its verified JWT expires under requireJwtForReads", async (t) => {
  const { ingress } = await setup(t, {
    ...WITH_HIL_MUTATIONS,
    allowHilMutations: false,
    allowedOrigin: undefined,
    requireJwtForReads: true,
  });
  const shortExp = Math.floor(Date.now() / 1000) - CF_ACCESS_CLOCK_SKEW_SECONDS + 2;
  const closed = await new Promise<{ readonly first: string; readonly ended: boolean }>(
    (resolve, reject) => {
      let first = "";
      const req = http.get(
        `${ingress.url}/api/events`,
        { headers: { "cf-access-jwt-assertion": mint({ exp: shortExp }) } },
        (res) => {
          res.once("data", (chunk: Buffer) => {
            first = chunk.toString();
          });
          res.once("close", () => resolve({ first, ended: true }));
        },
      );
      req.on("error", () => resolve({ first, ended: true }));
      const guard = setTimeout(() => {
        req.destroy();
        reject(new Error("SSE stream did not close at JWT expiration"));
      }, 4000);
      guard.unref();
    },
  );
  assert.equal(closed.first, "data: first\n\n");
  assert.equal(closed.ended, true);
});

test("requireJwtForReads refuses to start without an Access team and AUD", async () => {
  const dashboard = { host: "127.0.0.1", port: 8775 };
  for (const options of [{ accessAud: "aud-tag" }, { accessTeamDomain: "acme" }]) {
    await assert.rejects(
      startRemoteIngressAdapter({ port: 0, requireJwtForReads: true, ...options }, dashboard),
      RangeError,
    );
  }
});

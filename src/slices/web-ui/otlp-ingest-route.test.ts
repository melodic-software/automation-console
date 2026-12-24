import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import type http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";

import {
  DEFAULT_MAX_OTLP_PAYLOAD_BYTES,
  DEFAULT_MAX_OTLP_SPOOL_BYTES,
  handleOtlpIngestPost,
  isLoopbackRemoteAddress,
  isOtlpIngestEnabled,
  type OtlpIngestReceipt,
  resolveOtlpIngestSignal,
  startDashboardServer,
} from "./index.ts";
import { emptySnapshot } from "./test-server.ts";

test("OTLP ingest switch helper and loopback address check fail closed", () => {
  assert.equal(DEFAULT_MAX_OTLP_PAYLOAD_BYTES, 256 * 1024);
  assert.equal(DEFAULT_MAX_OTLP_SPOOL_BYTES, 8 * 1024 * 1024);
  assert.equal(isOtlpIngestEnabled({ env: {} }), false);
  assert.equal(
    isOtlpIngestEnabled({ env: { AUTOMATION_CONSOLE_OTLP_INGEST_ENABLED: "1" } }),
    false,
  );
  assert.equal(
    isOtlpIngestEnabled({ env: { AUTOMATION_CONSOLE_OTLP_INGEST_ENABLED: "true" } }),
    true,
  );
  assert.equal(resolveOtlpIngestSignal("/v1/traces"), "traces");
  assert.equal(resolveOtlpIngestSignal("/v1/logs"), "logs");
  assert.equal(resolveOtlpIngestSignal("/v1/metrics"), null);

  assert.equal(isLoopbackRemoteAddress("127.0.0.1"), true);
  assert.equal(isLoopbackRemoteAddress("::1"), true);
  assert.equal(isLoopbackRemoteAddress("::ffff:127.0.0.1"), true);
  assert.equal(isLoopbackRemoteAddress("10.0.0.5"), false);
  assert.equal(isLoopbackRemoteAddress(undefined), false);
  assert.equal(isLoopbackRemoteAddress(""), false);
});

test("startDashboardServer rejects OTLP POST when disabled and returns 503 when enabled without a sink", async (t) => {
  const disabledSrv = await startDashboardServer({
    getSnapshot: () => emptySnapshot("2026-12-24T02:00:00Z"),
    otlpIngest: { env: {} },
  });
  t.after(() => disabledSrv.close());

  const disabledRes = await fetch(`${disabledSrv.url}/v1/traces`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ resourceSpans: [] }),
  });
  assert.equal(disabledRes.status, 405);

  const noSinkSrv = await startDashboardServer({
    getSnapshot: () => emptySnapshot("2026-12-24T02:00:00Z"),
    otlpIngest: { env: { AUTOMATION_CONSOLE_OTLP_INGEST_ENABLED: "true" } },
  });
  t.after(() => noSinkSrv.close());

  const noSinkRes = await fetch(`${noSinkSrv.url}/v1/traces`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ resourceSpans: [] }),
  });
  assert.equal(noSinkRes.status, 503);
});

test("startDashboardServer redacts sensitive OTLP attributes, blocks cross-origin POST, and bounds payloads", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "otlp-ingest-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const spoolPath = path.join(dir, "otlp-spool.jsonl");
  const receipts: OtlpIngestReceipt[] = [];

  const srv = await startDashboardServer({
    getSnapshot: () => emptySnapshot("2026-12-24T02:00:00Z"),
    otlpIngest: {
      env: { AUTOMATION_CONSOLE_OTLP_INGEST_ENABLED: "true" },
      spoolPath,
      maxPayloadBytes: 2048,
      maxSpoolBytes: 4096,
      nowIso: () => "2026-12-24T02:00:00Z",
      onIngested: (receipt) => receipts.push(receipt),
    },
  });
  t.after(() => srv.close());

  const tracePayload = {
    resourceSpans: [
      {
        scopeSpans: [
          {
            spans: [
              {
                name: "agent.run",
                attributes: [
                  { key: "password", value: { stringValue: "hunter2" } },
                  { key: "authorization", value: { stringValue: "Bearer secret_token_123456" } },
                  { key: "gh_token", value: { stringValue: "ghp_abcdefghij123456" } },
                  {
                    key: "nested",
                    value: {
                      kvlistValue: {
                        values: [{ key: "api_key", value: { stringValue: "plain-secret-key" } }],
                      },
                    },
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  };

  const traceRes = await fetch(`${srv.url}/v1/traces`, {
    method: "POST",
    headers: { "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify(tracePayload),
  });
  assert.equal(traceRes.status, 200);
  const traceJson = (await traceRes.json()) as { accepted: boolean; recordCount: number };
  assert.equal(traceJson.accepted, true);
  assert.equal(traceJson.recordCount, 1);

  const logsRes = await fetch(`${srv.url}/v1/logs`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      resourceLogs: [{ scopeLogs: [{ logRecords: [{ body: { stringValue: "ok" } }] }] }],
    }),
  });
  assert.equal(logsRes.status, 200);
  assert.equal(receipts.length, 2);

  const spooledText = readFileSync(spoolPath, "utf8");
  assert.ok(!spooledText.includes("hunter2"), "password attribute value must be redacted");
  assert.ok(!spooledText.includes("plain-secret-key"), "nested kvlist api_key must be redacted");
  assert.ok(!spooledText.includes("secret_token_123456"), "Bearer token must be scrubbed");
  assert.ok(!spooledText.includes("ghp_abcdefghij123456"), "GitHub PAT must be scrubbed");
  assert.ok(spooledText.includes("[REDACTED]"));

  const crossOrigin = await fetch(`${srv.url}/v1/traces`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://evil.example" },
    body: JSON.stringify({ resourceSpans: [] }),
  });
  assert.equal(crossOrigin.status, 403);

  const wrongType = await fetch(`${srv.url}/v1/traces`, {
    method: "POST",
    headers: { "content-type": "text/plain" },
    body: "{}",
  });
  assert.equal(wrongType.status, 415);

  const badSchema = await fetch(`${srv.url}/v1/traces`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ wrong: [] }),
  });
  assert.equal(badSchema.status, 400);

  const tooLarge = await fetch(`${srv.url}/v1/traces`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ resourceSpans: [{ pad: "x".repeat(3000) }] }),
  });
  assert.equal(tooLarge.status, 413);

  for (let i = 0; i < 6; i += 1) {
    const r = await fetch(`${srv.url}/v1/logs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        resourceLogs: [{ scopeLogs: [{ logRecords: [{ body: "y".repeat(700) }] }] }],
      }),
    });
    assert.equal(r.status, 200);
  }
  assert.equal(existsSync(`${spoolPath}.1`), true, "oversized spool should rotate to .1");
});

test("handleOtlpIngestPost rejects disabled, missing-address, and non-loopback requests directly", async () => {
  const errors: Array<{ status: number; code: string }> = [];
  const fakeResponder = {
    requestId: "req-1",
    sendResponse: () => {},
    sendJson: () => {},
    sendError: (status: number, code: string) => {
      errors.push({ status, code });
    },
    logIfError: () => {},
  };

  const makeReq = (remoteAddress?: string) => {
    const stream = Readable.from(['{"resourceSpans":[]}']);
    return Object.assign(stream, {
      headers: { "content-type": "application/json" },
      socket: { remoteAddress },
    }) as unknown as http.IncomingMessage;
  };

  await handleOtlpIngestPost({
    req: makeReq("127.0.0.1"),
    pathname: "/v1/traces",
    port: 8787,
    options: { enabled: false, onIngested: () => {} },
    responder: fakeResponder,
  });
  assert.deepEqual(errors.at(-1), { status: 403, code: "FORBIDDEN_POLICY" });

  await handleOtlpIngestPost({
    req: makeReq(undefined),
    pathname: "/v1/traces",
    port: 8787,
    options: { enabled: true, onIngested: () => {} },
    responder: fakeResponder,
  });
  assert.deepEqual(errors.at(-1), { status: 403, code: "FORBIDDEN_ORIGIN" });

  await handleOtlpIngestPost({
    req: makeReq("192.168.1.50"),
    pathname: "/v1/traces",
    port: 8787,
    options: { enabled: true, onIngested: () => {} },
    responder: fakeResponder,
  });
  assert.deepEqual(errors.at(-1), { status: 403, code: "FORBIDDEN_ORIGIN" });
});

test("/api/state exposes sanitized localCapacity and hostSystemd snapshots", async (t) => {
  const base = emptySnapshot("2026-12-24T02:00:00Z");
  const snap = {
    ...base,
    localCapacity: {
      observedAt: "2026-12-24T02:00:00Z",
      cpuCount: 8,
      loadAvg1m: 1.2,
      cpuUtilizationRatio: 0.15,
      memTotalBytes: 16 * 1024 ** 3,
      memAvailableBytes: 8 * 1024 ** 3,
      memAvailableRatio: 0.5,
      worktreesPath: "/tmp/wt",
      worktreesFreeBytes: 20 * 1024 ** 3,
      tmpFreeBytes: 10 * 1024 ** 3,
      activeLocalAgents: 1,
      source: "linux-proc" as const,
    },
    hostSystemd: {
      available: true,
      observedAt: "2026-12-24T02:00:00Z",
      units: [
        {
          unit: "automation-console.service",
          kind: "service" as const,
          loadState: "loaded",
          activeState: "active",
          subState: "running",
          unitFileState: "enabled",
          healthy: true,
        },
      ],
    },
  };

  const srv = await startDashboardServer({ getSnapshot: () => snap });
  t.after(() => srv.close());

  const res = await fetch(`${srv.url}/api/state`);
  assert.equal(res.status, 200);
  const body = (await res.json()) as {
    snapshot?: {
      localCapacity?: { cpuCount: number; activeLocalAgents: number };
      hostSystemd?: { available: boolean; units: readonly { unit: string; healthy: boolean }[] };
    };
  };
  assert.equal(body.snapshot?.localCapacity?.cpuCount, 8);
  assert.equal(body.snapshot?.localCapacity?.activeLocalAgents, 1);
  assert.equal(body.snapshot?.hostSystemd?.available, true);
  assert.equal(body.snapshot?.hostSystemd?.units[0]?.unit, "automation-console.service");
  assert.equal(body.snapshot?.hostSystemd?.units[0]?.healthy, true);
});

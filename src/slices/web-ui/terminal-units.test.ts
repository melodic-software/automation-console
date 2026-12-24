import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import type http from "node:http";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";

import { handleOtlpIngestPost } from "./otlp-ingest-route.ts";
import { createHarnessRegistry } from "./terminal/harnesses.ts";
import { executeAsyncResumeComment, executeJobRerun } from "./terminal/hil-issue-actions.ts";
import { createWorkspaceBrowser } from "./terminal/workspace-browser.ts";
import { acceptWebSocketUpgrade } from "./terminal/ws-rfc6455.ts";

test("getAdapter returns the probed adapter by trimmed id, and null for an unknown id", () => {
  const registry = createHarnessRegistry({
    homeDir: "/nonexistent-home",
    windowsUsersRoot: "/nonexistent-users",
    envPath: "/opt/tools",
    isExecutable: (candidate) => candidate === "/bin/bash" || candidate === "/opt/tools/pwsh.exe",
  });
  const probed = registry.probeAll().find((a) => a.id === "shell");
  const adapter = registry.getAdapter(" Shell ");
  assert.equal(JSON.stringify(adapter), JSON.stringify(probed));
  assert.equal(adapter?.path, "/bin/bash");
  const session = {
    environment: "windows" as const,
    harnessSessionId: "id",
    harnessResumeId: null,
    title: "t",
    initialPrompt: "",
    cwd: "/",
    options: { noProfile: true },
  };
  const expected = ["/opt/tools/pwsh.exe", "-NoLogo", "-NoProfile"];
  assert.deepEqual(adapter?.buildSpawnArgv(session), expected);
  assert.deepEqual(adapter?.buildColdResumeArgv(session), expected);
  assert.equal(registry.getAdapter("missing"), null);
});

test("directory browsing lists folders and links to folders, but no files", (t) => {
  const homeDir = mkdtempSync(path.join(os.tmpdir(), "ac-browse-"));
  t.after(() => rmSync(homeDir, { recursive: true, force: true }));
  mkdirSync(path.join(homeDir, "real"));
  writeFileSync(path.join(homeDir, "file.txt"), "");
  symlinkSync(path.join(homeDir, "real"), path.join(homeDir, "dir-link"));
  symlinkSync(path.join(homeDir, "file.txt"), path.join(homeDir, "file-link"));
  const listing = createWorkspaceBrowser({ homeDir }).browseDirectory("~", {});
  assert.deepEqual(
    listing.entries.map((d) => d.name),
    ["dir-link", "real"],
  );
});

test("the gh fallbacks for a job rerun and a resume comment keep their argv and error text", async () => {
  const calls: unknown[] = [];
  const execImpl = (file: string, args: readonly string[], options: unknown) => {
    calls.push([file, args, options]);
    return Promise.resolve({ stdout: "", stderr: "" });
  };
  const rerun = { repository: "o/r", jobId: 7, jobName: "build" };
  const resume = {
    repository: "o/r",
    targetKind: "pull_request" as const,
    targetNumber: 3,
    decision: "approve",
    commentBody: "body",
  };
  await executeJobRerun({ ...rerun, execImpl });
  await executeAsyncResumeComment({ ...resume, execImpl });
  const options = { shell: false, timeout: 15_000 };
  assert.deepEqual(calls, [
    ["gh", ["run", "rerun", "--repo", "o/r", "--job", "7"], options],
    ["gh", ["pr", "comment", "3", "--repo", "o/r", "--body", "body"], options],
  ]);

  const failing = () => Promise.reject(Object.assign(new Error("x"), { code: 4, stderr: "nope" }));
  const timingOut = () => Promise.reject(Object.assign(new Error("x"), { killed: true }));
  await assert.rejects(executeJobRerun({ ...rerun, execImpl: failing }), {
    message: "gh run rerun failed (code 4): nope",
  });
  await assert.rejects(executeJobRerun({ ...rerun, execImpl: timingOut }), {
    message: "gh run rerun timed out after 15s",
  });
  await assert.rejects(executeAsyncResumeComment({ ...resume, execImpl: timingOut }), {
    message:
      "gh comment timed out; the write may have completed on GitHub\u2014verify before retrying",
  });
});

function maskedFrame(firstByte: number, text: string): Buffer {
  const payload = Buffer.from(text, "utf8");
  return Buffer.concat([Buffer.from([firstByte, 0x80 | payload.length, 0, 0, 0, 0]), payload]);
}

test("fragmented WebSocket messages are joined, and one message does not leak into the next", async () => {
  const socket = new PassThrough();
  socket.write = () => true;
  const req = {
    method: "GET",
    headers: {
      upgrade: "websocket",
      connection: "Upgrade",
      "sec-websocket-version": "13",
      "sec-websocket-key": randomBytes(16).toString("base64"),
    },
  } as unknown as http.IncomingMessage;
  const head = Buffer.concat([
    maskedFrame(0x01, "he"),
    maskedFrame(0x80, "llo"),
    maskedFrame(0x01, "wor"),
    maskedFrame(0x00, "l"),
    maskedFrame(0x80, "d"),
  ]);
  const ws = acceptWebSocketUpgrade(req, socket, head);
  const received: string[] = [];
  ws?.onMessage((text) => received.push(text));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(received, ["hello", "world"]);
});

async function postOtlp(pathname: string, payload: unknown): Promise<unknown[]> {
  const req = Object.assign(new PassThrough(), {
    method: "POST",
    headers: { "content-type": "application/json", host: "127.0.0.1:4000" },
    socket: { remoteAddress: "127.0.0.1" },
  });
  req.end(JSON.stringify(payload));
  const sent: unknown[] = [];
  const responder = {
    sendJson: (...args: unknown[]) => sent.push(args),
    sendError: (...args: unknown[]) => sent.push(args),
  };
  await handleOtlpIngestPost({
    req: req as unknown as http.IncomingMessage,
    pathname,
    port: 4000,
    options: { enabled: true, onIngested: () => void 0 },
    responder: responder as unknown as Parameters<typeof handleOtlpIngestPost>[0]["responder"],
  });
  return sent;
}

test("each OTLP signal counts its own records and names its own missing array", async () => {
  const logs = { resourceLogs: [{ scopeLogs: [{ logRecords: [{}, {}] }, {}] }, null] };
  const traces = { resourceSpans: [{ scopeSpans: [{ spans: [{}] }] }] };
  const accepted = (signal: string, recordCount: number) => [
    [200, { partialSuccess: {}, accepted: true, signal, recordCount }],
  ];
  assert.deepEqual(await postOtlp("/v1/logs", logs), accepted("logs", 2));
  assert.deepEqual(await postOtlp("/v1/traces", traces), accepted("traces", 1));
  assert.deepEqual(await postOtlp("/v1/logs", traces), [
    [400, "BAD_REQUEST", 'OTLP logs payload requires "resourceLogs" array'],
  ]);
  assert.deepEqual(await postOtlp("/v1/traces", logs), [
    [400, "BAD_REQUEST", 'OTLP traces payload requires "resourceSpans" array'],
  ]);
});

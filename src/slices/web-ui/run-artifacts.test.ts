import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { analyzeBottlenecks } from "../bottlenecks/index.ts";
import { computeFleetStatus } from "../status/index.ts";
import {
  handleRunArtifactsRoute,
  handleRunArtifactsRouteAsync,
  parseValidRunId,
  RUN_ID_PATTERN,
} from "./run-artifacts-route.ts";
import {
  buildRunSummary,
  readBoundedUtf8,
  readLifecycleEventsFromFile,
} from "./run-artifacts-store.ts";

function startArtifactsServer(options: {
  readonly runArtifactsDir?: string;
  readonly lifecycleEventsPath?: string;
  readonly maxTranscriptBytes?: number;
  readonly maxTranscriptLines?: number;
  readonly readLifecycleEvents?: (filePath: string | undefined) => Record<string, unknown>[];
}) {
  const server = http.createServer((req, res) => {
    const pathname = (req.url ?? "/").split("?")[0] ?? "/";
    const resp = handleRunArtifactsRoute(pathname, options);
    const status = resp?.status ?? 404;
    const body = JSON.stringify(resp?.body ?? { error: "Not Found" });
    res.writeHead(status, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    });
    res.end(body);
  });
  return new Promise<{
    readonly url: string;
    readonly close: () => Promise<void>;
  }>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("failed to bind artifacts test server"));
        return;
      }
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        close: () =>
          new Promise<void>((done) => {
            server.close(() => done());
            server.closeAllConnections();
          }),
      });
    });
  });
}

test("parseValidRunId enforces strict RUN_ID_PATTERN and rejects traversal payloads", () => {
  assert.equal(parseValidRunId("run-123.abc_1"), "run-123.abc_1");
  assert.equal(RUN_ID_PATTERN.test("run-123.abc_1"), true);
  for (const invalid of [
    ".",
    "..",
    "../etc",
    "..%2f..%2fetc",
    "%2e%2e",
    "-leading-dash",
    ".leading-dot",
    "bad space",
    "foo%00bar",
    "a".repeat(129),
    "bad%ZZ",
  ]) {
    assert.equal(parseValidRunId(invalid), null, `should reject ${invalid}`);
  }
});

test("run-artifacts routes return 400 on invalid IDs, 404 on missing runs, and 403 on symlink traversal", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "run-artifacts-sec-"));
  const artifactsDir = path.join(root, "artifacts");
  const outsideDir = path.join(root, "outside");
  mkdirSync(artifactsDir, { recursive: true });
  mkdirSync(outsideDir, { recursive: true });
  writeFileSync(
    path.join(outsideDir, "run-result.v1.json"),
    JSON.stringify({ secret: "should-never-be-read" }),
  );
  symlinkSync(outsideDir, path.join(artifactsDir, "escape-dir"));

  const innerEscape = path.join(artifactsDir, "inner-escape");
  mkdirSync(innerEscape, { recursive: true });
  symlinkSync(
    path.join(outsideDir, "run-result.v1.json"),
    path.join(innerEscape, "run-result.v1.json"),
  );

  const srv = await startArtifactsServer({ runArtifactsDir: artifactsDir });
  const rawGetStatus = (reqPath: string) =>
    new Promise<number>((resolve, reject) => {
      const parsed = new URL(srv.url);
      const req = http.request(
        {
          host: "127.0.0.1",
          port: Number(parsed.port),
          path: reqPath,
          method: "GET",
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on("error", reject);
      req.end();
    });
  try {
    for (const badPath of [
      "/api/runs/..%2foutside/result",
      "/api/runs/%2e%2e/transcript",
      "/api/runs/../outside/transcript",
      "/api/runs/-bad/result",
      "/api/runs/foo%00bar/result",
    ]) {
      const status = await rawGetStatus(badPath);
      assert.equal(status, 400, `expected 400 for ${badPath}`);
    }

    const missingTx = await fetch(`${srv.url}/api/runs/nonexistent-99/transcript`);
    assert.equal(missingTx.status, 404);
    const missingRes = await fetch(`${srv.url}/api/runs/nonexistent-99/result`);
    assert.equal(missingRes.status, 404);

    const escapeDirRes = await fetch(`${srv.url}/api/runs/escape-dir/result`);
    assert.equal(escapeDirRes.status, 403);

    const innerEscapeRes = await fetch(`${srv.url}/api/runs/inner-escape/result`);
    assert.equal(innerEscapeRes.status, 403);

    const listRes = await fetch(`${srv.url}/api/runs`);
    assert.equal(listRes.status, 200);
    const listJson = await listRes.json();
    assert.equal(
      listJson.runs.some((r: { runId: string }) => r.runId === "escape-dir"),
      false,
    );
  } finally {
    await srv.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("GET /api/runs, /transcript, and /result preserve canonical fields, bound transcripts, and scrub secrets", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "run-artifacts-ok-"));
  const artifactsDir = path.join(root, "artifacts");
  const runDir = path.join(artifactsDir, "run-901");
  const lifecyclePath = path.join(root, "lifecycle-event.v1.jsonl");
  mkdirSync(runDir, { recursive: true });

  writeFileSync(
    path.join(runDir, "run-result.v1.json"),
    JSON.stringify({
      schemaVersion: 1,
      runId: "run-901",
      stage: "code-review",
      status: "pass",
      harness: "claude-code",
      provider: "anthropic",
      model: "sonnet",
      modelsUsed: ["claude-sonnet-exact"],
      routing: {
        workType: "review",
        capabilityTier: "balanced",
        enforcement: "catalog-enforced",
      },
      stopReason: "completed",
      usage: {
        inputTokens: 4500,
        outputTokens: 600,
        cacheReadTokens: 2000,
        cacheWriteTokens: 100,
        reasoningTokens: 0,
        contextWindowTokens: 200_000,
      },
      cost: { amountUsd: 0.09, source: "cli-reported" },
      durationMs: 12_345,
      turnsUsed: 3,
      recordedAt: "2026-12-16T01:00:00Z",
      judgeProvenance: {
        catalogSha: "a".repeat(40),
        resolvedModelId: "claude-sonnet-4-6",
        rubricHash: "b".repeat(64),
      },
      harnessProblems: ["warn with leaked ghp_problemToken12345"],
      discloseLimits: { maxTurns: false, notice: "Bearer secretNotice9999" },
      workItemRef: {
        provider: "github",
        id: "42",
        url: "https://github.com/acme/web/issues/42",
      },
      changeRef: {
        provider: "github",
        id: "77",
        url: "https://github.com/acme/web/pull/77",
        headSha: "c".repeat(40),
      },
      delivery: { outcome: "success", headSha: "c".repeat(40) },
      recovery: {
        incidentDetectedAt: "2026-12-16T00:10:00Z",
        restoredAt: "2026-12-16T00:20:00Z",
      },
      rework: { revisionCount: 1, unblockRounds: 0, reverted: false },
      apiKey: "sk-ant-shouldNotLeak9999",
    }),
  );

  writeFileSync(
    path.join(runDir, "canonical-transcript.v1.jsonl"),
    `${[
      JSON.stringify({
        schemaVersion: 1,
        sequence: 0,
        timestamp: "2026-12-16T00:59:00Z",
        kind: "session.start",
        harness: "claude-code",
        text: "Starting with token github_pat_secretTranscript9999",
      }),
      JSON.stringify({
        schemaVersion: 1,
        sequence: 1,
        timestamp: "2026-12-16T00:59:10Z",
        kind: "turn.assistant",
        harness: "claude-code",
        text: "Calling API using AIzaSySecretGoogleKey123456",
      }),
      JSON.stringify({
        schemaVersion: 1,
        sequence: 2,
        timestamp: "2026-12-16T00:59:20Z",
        kind: "session.result",
        harness: "claude-code",
        text: "Done",
      }),
    ].join("\n")}\n`,
  );

  writeFileSync(
    lifecyclePath,
    `${JSON.stringify({
      schemaVersion: 1,
      eventId: "ev-901",
      eventType: "stage.completed",
      timestamp: "2026-12-16T01:00:00Z",
      traceparent: `00-${"a".repeat(32)}-${"b".repeat(16)}-01`,
      repository: "acme/web",
      stage: "code-review",
      status: "completed",
      workItemRef: {
        provider: "github",
        id: "42",
        url: "https://github.com/acme/web/issues/42",
      },
      runRef: {
        id: "run-901",
        url: "https://github.com/acme/web/actions/runs/901",
        runner: "self-hosted",
        attempt: 1,
      },
      deepLinks: [],
      dispatchMetadata: { token: "secretDispatchToken" },
    })}\n`,
  );

  const srv = await startArtifactsServer({
    runArtifactsDir: artifactsDir,
    lifecycleEventsPath: lifecyclePath,
    maxTranscriptLines: 2,
  });
  try {
    const listRes = await fetch(`${srv.url}/api/runs`);
    assert.equal(listRes.status, 200);
    const list = await listRes.json();
    assert.equal(list.schemaVersion, 1);
    assert.equal(list.runs.length, 1);
    assert.equal(list.runs[0].runId, "run-901");
    assert.equal(list.runs[0].model, "claude-sonnet-exact");
    assert.equal(list.runs[0].hasResult, true);
    assert.equal(list.runs[0].hasTranscript, true);
    assert.equal(list.runs[0].eventCount, 1);

    const txRes = await fetch(`${srv.url}/api/runs/run-901/transcript`);
    assert.equal(txRes.status, 200);
    const tx = await txRes.json();
    assert.equal(tx.truncated, true);
    assert.equal(tx.transcript.length, 2);
    assert.equal(tx.lifecycleEvents.length, 1);
    const txSerialized = JSON.stringify(tx);
    assert.equal(txSerialized.includes("github_pat_secretTranscript9999"), false);
    assert.equal(txSerialized.includes("AIzaSySecretGoogleKey123456"), false);
    assert.equal(txSerialized.includes("secretDispatchToken"), false);

    const resResp = await fetch(`${srv.url}/api/runs/run-901/result`);
    assert.equal(resResp.status, 200);
    const resJson = await resResp.json();
    assert.equal(resJson.result.usage.inputTokens, 4500);
    assert.equal(resJson.result.cost.amountUsd, 0.09);
    assert.equal(resJson.result.delivery.outcome, "success");
    assert.equal(resJson.result.recovery.restoredAt, "2026-12-16T00:20:00Z");
    assert.equal(resJson.result.rework.revisionCount, 1);
    assert.equal(resJson.result.judgeProvenance.resolvedModelId, "claude-sonnet-4-6");
    assert.equal(resJson.result.workItemRef.id, "42");
    assert.equal(resJson.result.changeRef.id, "77");
    assert.equal(resJson.result.apiKey, "[REDACTED]");
    const resSerialized = JSON.stringify(resJson);
    assert.equal(resSerialized.includes("ghp_problemToken12345"), false);
    assert.equal(resSerialized.includes("secretNotice9999"), false);
    assert.equal(resSerialized.includes("sk-ant-shouldNotLeak9999"), false);
  } finally {
    await srv.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("buildRunSummary shows the requested model when no answering model was recorded", () => {
  const modelOf = (dispatchMetadata: Record<string, unknown>) =>
    buildRunSummary("run-1", null, [{ dispatchMetadata }])?.model;
  assert.equal(modelOf({ model: "opus", modelsUsed: ["claude-opus-exact"] }), "claude-opus-exact");
  assert.equal(modelOf({ model: "opus", modelsUsed: [] }), "opus");
  assert.equal(modelOf({ model: "opus", modelsUsed: ["<synthetic>"] }), "opus");
  assert.equal(modelOf({ model: "opus" }), "opus");
});

test("GET /api/runs lists many lifecycle runs linearly without rereading the lifecycle file per run", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "run-artifacts-scale-"));
  const eventsPath = path.join(root, "lifecycle-event.v1.jsonl");
  const lines: string[] = [];
  for (let i = 1; i <= 250; i += 1) {
    lines.push(
      JSON.stringify({
        schemaVersion: 1,
        eventId: `scale-${i}`,
        eventType: "stage.completed",
        timestamp: `2026-12-16T01:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}Z`,
        repository: "acme/web",
        stage: "work",
        status: "completed",
        runRef: { id: `run-${i}`, runner: "github-actions", attempt: 1 },
      }),
    );
  }
  writeFileSync(eventsPath, `${lines.join("\n")}\n`);
  let readCalls = 0;
  const srv = await startArtifactsServer({
    lifecycleEventsPath: eventsPath,
    readLifecycleEvents: (p) => {
      readCalls += 1;
      return readLifecycleEventsFromFile(p);
    },
  });
  try {
    const res = await fetch(`${srv.url}/api/runs`);
    assert.equal(res.status, 200);
    assert.equal(readCalls, 1);
    const payload = (await res.json()) as {
      readonly runs: readonly { readonly runId: string }[];
    };
    assert.equal(payload.runs.length, 200);
  } finally {
    await srv.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("run list and run detail routes honor the injected lifecycle reader and result limit", (t) => {
  const artifactsDir = mkdtempSync(path.join(os.tmpdir(), "run-artifacts-options-"));
  t.after(() => rmSync(artifactsDir, { recursive: true, force: true }));
  mkdirSync(path.join(artifactsDir, "run-large"));
  writeFileSync(
    path.join(artifactsDir, "run-large", "run-result.v1.json"),
    JSON.stringify({ status: "completed", note: "x".repeat(600 * 1024) }),
  );
  const options = {
    runArtifactsDir: artifactsDir,
    maxResultBytes: 1024 * 1024,
    readLifecycleEvents: () => [{ eventId: "e1", runRef: { id: "run-event" }, status: "running" }],
  };
  const list = handleRunArtifactsRoute("/api/runs", options);
  const runs = list?.body.runs as readonly { readonly runId: string; readonly status: string }[];
  assert.deepEqual(
    runs.map(({ runId, status }) => [runId, status]),
    [
      ["run-event", "running"],
      ["run-large", "completed"],
    ],
  );
  assert.equal(handleRunArtifactsRoute("/api/runs/run-large/result", options)?.status, 200);
  for (const kind of ["transcript", "result"]) {
    const detail = handleRunArtifactsRoute(`/api/runs/run-event/${kind}`, options);
    assert.equal(detail?.status, 200, kind);
    assert.deepEqual(detail?.body.lifecycleEvents, options.readLifecycleEvents());
  }
});

test("readBoundedUtf8 reads empty, full, head-truncated, and tail-truncated files cleanly", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "run-artifacts-bounded-"));
  const emptyPath = path.join(root, "empty.txt");
  const samplePath = path.join(root, "sample.txt");
  try {
    writeFileSync(emptyPath, "");
    writeFileSync(samplePath, "0123456789");

    assert.deepEqual(readBoundedUtf8(emptyPath, 4, false), { text: "", truncated: false });
    assert.deepEqual(readBoundedUtf8(samplePath, 10, false), {
      text: "0123456789",
      truncated: false,
    });
    assert.deepEqual(readBoundedUtf8(samplePath, 4, false), { text: "0123", truncated: true });
    assert.deepEqual(readBoundedUtf8(samplePath, 4, true), { text: "6789", truncated: true });
    assert.throws(() => readBoundedUtf8(path.join(root, "missing.txt"), 4, false), {
      code: "ENOENT",
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("run-artifacts routes synthesize telemetry, lifecycle transitions, and on-demand GitHub Actions jobs without --artifacts-dir", async () => {
  const observedAt = "2026-12-21T09:00:00Z";
  const snapshot = {
    status: computeFleetStatus([], { observedAt }),
    bottlenecks: analyzeBottlenecks({ observedAt }),
    recentRuns: [
      {
        runId: "50825394856",
        repository: "acme/web",
        stage: "pull-request-review",
        status: "failure",
        model: "claude-opus-5-5",
        recordedAt: observedAt,
        durationMs: 42_000,
        costUsd: 0.45,
        entityKind: "pr" as const,
        entityId: "42",
      },
    ],
    traces: {
      schemaVersion: 1 as const,
      observedAt,
      traces: [
        {
          traceId: "a".repeat(32),
          entityKind: "pr",
          entityId: "42",
          spanCount: 2,
          spans: [
            {
              spanId: "1".repeat(16),
              parentSpanId: null,
              name: "automation.code-review",
              stage: "pr-pipeline",
              lane: "code-review",
              status: "pass",
              durationMs: 20_000,
              recordedAt: "2026-12-21T08:59:00Z",
              repository: "acme/web",
              runId: "50825394856",
            },
            {
              spanId: "2".repeat(16),
              parentSpanId: null,
              name: "automation.security-review",
              stage: "pr-pipeline",
              lane: "security-review",
              status: "failure",
              durationMs: 22_000,
              recordedAt: observedAt,
              repository: "acme/web",
              runId: "50825394856",
            },
          ],
        },
      ],
    },
  };

  const snapTx = handleRunArtifactsRoute("/api/runs/50825394856/transcript", {
    getSnapshot: () => snapshot,
  });
  assert.equal(snapTx?.status, 200);
  assert.equal(snapTx?.body.source, "snapshot-telemetry");
  const snapLines = snapTx?.body.transcript as {
    readonly kind: string;
    readonly toolName?: string;
  }[];
  assert.ok(snapLines.length >= 3);
  assert.ok(snapLines.some((l) => l.kind === "tool" && l.toolName === "code-review"));
  assert.ok(snapLines.some((l) => l.kind === "error"));

  const snapRes = handleRunArtifactsRoute("/api/runs/50825394856/result", {
    getSnapshot: () => snapshot,
  });
  assert.equal(snapRes?.status, 200);
  const resPayload = snapRes?.body.result as {
    readonly repository: string;
    readonly spanCount: number;
    readonly cost: { readonly amountUsd: number };
    readonly runUrl: string;
  };
  assert.equal(resPayload.repository, "acme/web");
  assert.equal(resPayload.spanCount, 2);
  assert.equal(resPayload.cost.amountUsd, 0.45);
  assert.equal(resPayload.runUrl, "https://github.com/acme/web/actions/runs/50825394856");

  const listResp = handleRunArtifactsRoute("/api/runs", { getSnapshot: () => snapshot });
  assert.ok(listResp);
  const listed = (
    listResp.body.runs as {
      readonly runId: string;
      readonly hasTranscript: boolean;
      readonly hasResult: boolean;
    }[]
  )[0];
  assert.equal(listed?.runId, "50825394856");
  assert.equal(listed?.hasTranscript, true);
  assert.equal(listed?.hasResult, true);

  const cycleEvents = [
    {
      id: "ev-cycle-1",
      eventName: "human.action_required",
      data: {
        eventId: "ev-cycle-1",
        eventType: "human.action_required",
        timestamp: observedAt,
        repository: "acme/web",
        stage: "pr-pipeline",
        status: "waiting-human",
        changeRef: { provider: "github", id: "42", headSha: "abcdef1234567" },
        runRef: { id: "cycle-1-acme-web-pr-42", runner: "github-actions", attempt: 1 },
        dispatchMetadata: { verdictStatus: "BLOCKED", reasons: ["CI failed"] },
      },
    },
  ];
  const cycleTx = handleRunArtifactsRoute("/api/runs/cycle-1-acme-web-pr-42/transcript", {
    getSnapshot: () => snapshot,
    getBufferedEvents: () => cycleEvents,
  });
  assert.ok(cycleTx);
  assert.equal(cycleTx.status, 200);
  assert.ok((cycleTx.body.transcript as unknown[]).length >= 2);
  const cycleRes = handleRunArtifactsRoute("/api/runs/cycle-1-acme-web-pr-42/result", {
    getSnapshot: () => snapshot,
    getBufferedEvents: () => cycleEvents,
  });
  assert.equal(cycleRes?.status, 200);
  const cyclePayload = cycleRes?.body.result as {
    readonly durationMs?: number;
    readonly changeRef?: { readonly url?: string };
  };
  assert.equal(cyclePayload?.changeRef?.url, "https://github.com/acme/web/pull/42");
  assert.equal(cyclePayload?.durationMs, 42_000);

  const remoteTx = await handleRunArtifactsRouteAsync(
    "/api/runs/50821117742/transcript",
    {
      getSnapshot: () => snapshot,
      fetchRunJobs: async (repo, runId) => {
        assert.equal(repo, "acme/web");
        assert.equal(runId, "50821117742");
        return [
          {
            id: 77,
            name: "Run Checks",
            status: "completed",
            conclusion: "failure",
            startedAt: "2026-12-21T09:00:00Z",
            completedAt: "2026-12-21T09:01:00Z",
            runnerName: "melo-desk-001",
            htmlUrl: "https://github.com/acme/web/actions/runs/50821117742/job/77",
            steps: [
              {
                number: 1,
                name: "Set up job",
                status: "completed",
                conclusion: "success",
                startedAt: "2026-12-21T09:00:00Z",
                completedAt: "2026-12-21T09:00:02Z",
              },
              {
                number: 2,
                name: "Unit tests",
                status: "completed",
                conclusion: "failure",
                startedAt: "2026-12-21T09:00:02Z",
                completedAt: "2026-12-21T09:00:58Z",
              },
            ],
          },
        ];
      },
    },
    new URLSearchParams("tail=1&repo=acme/web"),
  );
  assert.equal(remoteTx?.status, 200);
  assert.equal(remoteTx?.body.source, "github-actions");
  const remoteLines = remoteTx?.body.transcript as {
    readonly kind: string;
    readonly text?: string;
  }[];
  assert.ok(remoteLines.some((l) => l.kind === "error" && l.text?.includes("Unit tests")));
  assert.ok(remoteLines.some((l) => l.kind === "message" && l.text?.includes("Set up job")));

  const staleSnap = {
    ...snapshot,
    recentRuns: [
      {
        runId: "50821117749",
        repository: "acme/web",
        stage: "pull-request-review",
        status: "in_progress",
        recordedAt: observedAt,
        durationMs: 10_000,
      },
    ],
  };
  const reconciledRes = await handleRunArtifactsRouteAsync(
    "/api/runs/50821117749/result",
    {
      getSnapshot: () => staleSnap,
      fetchRunJobs: async () => [
        {
          id: 88,
          name: "CI Checks",
          status: "completed",
          conclusion: "failure",
          startedAt: "2026-12-21T09:00:00Z",
          completedAt: "2026-12-21T09:02:00Z",
          runnerName: "melo-desk-001",
          htmlUrl: "https://github.com/acme/web/actions/runs/50821117749/job/88",
          steps: [],
        },
      ],
    },
    new URLSearchParams("repo=acme/web"),
  );
  assert.ok(reconciledRes);
  assert.equal(reconciledRes.status, 200);
  const reconciled = reconciledRes.body.result as {
    readonly status: string;
    readonly durationMs: number;
  };
  assert.equal(reconciled.status, "failure");
  assert.equal(reconciled.durationMs, 120_000);

  const completedSnap = {
    ...snapshot,
    recentRuns: [
      {
        runId: "50821117755",
        repository: "acme/web",
        stage: "pull-request-review",
        status: "success",
        recordedAt: observedAt,
        durationMs: 30_000,
      },
    ],
  };
  const cachedRunningRes = await handleRunArtifactsRouteAsync(
    "/api/runs/50821117755/result",
    {
      getSnapshot: () => completedSnap,
      fetchRunJobs: async () => [
        {
          id: 95,
          name: "CI Checks",
          status: "in_progress",
          conclusion: null,
          startedAt: "2026-12-21T09:00:00Z",
          completedAt: null,
          runnerName: "melo-desk-001",
          htmlUrl: "https://github.com/acme/web/actions/runs/50821117755/job/95",
          steps: [],
        },
      ],
    },
    new URLSearchParams("repo=acme/web"),
  );
  assert.ok(cachedRunningRes);
  assert.equal((cachedRunningRes.body.result as { readonly status: string }).status, "success");

  const unknownSnap = {
    ...snapshot,
    recentRuns: [
      {
        runId: "50821117756",
        repository: "acme/web",
        stage: "pull-request-review",
        status: "unknown",
        recordedAt: observedAt,
      },
    ],
  };
  const unknownRunningRes = await handleRunArtifactsRouteAsync(
    "/api/runs/50821117756/result",
    {
      getSnapshot: () => unknownSnap,
      fetchRunJobs: async () => [
        {
          id: 96,
          name: "CI Checks",
          status: "in_progress",
          conclusion: null,
          startedAt: "2026-12-21T09:00:00Z",
          completedAt: null,
          runnerName: "melo-desk-001",
          htmlUrl: "https://github.com/acme/web/actions/runs/50821117756/job/96",
          steps: [],
        },
      ],
    },
    new URLSearchParams("repo=acme/web"),
  );
  assert.ok(unknownRunningRes);
  assert.equal((unknownRunningRes.body.result as { readonly status: string }).status, "running");

  const unknownRunningTx = await handleRunArtifactsRouteAsync(
    "/api/runs/50821117756/transcript",
    {
      getSnapshot: () => unknownSnap,
      fetchRunJobs: async () => [
        {
          id: 96,
          name: "CI Checks",
          status: "in_progress",
          conclusion: null,
          startedAt: "2026-12-21T09:00:00Z",
          completedAt: null,
          runnerName: "melo-desk-001",
          htmlUrl: "https://github.com/acme/web/actions/runs/50821117756/job/96",
          steps: [],
        },
      ],
    },
    new URLSearchParams("repo=acme/web"),
  );
  assert.ok(unknownRunningTx);
  const unknownTxLines = unknownRunningTx.body.transcript as { readonly text?: string }[];
  assert.ok(unknownTxLines[0]?.text?.includes("status=running"));

  let blockedCalls = 0;
  const blockedRes = await handleRunArtifactsRouteAsync(
    "/api/runs/50821117750/result",
    {
      getSnapshot: () => ({
        ...snapshot,
        status: computeFleetStatus([{ owner: "acme", repo: "web", observedAt, prs: [] }], {
          observedAt,
        }),
      }),
      allowRemoteFetch: false,
      fetchRunJobs: async () => {
        blockedCalls += 1;
        return null;
      },
    },
    new URLSearchParams("repo=acme/web"),
  );
  assert.equal(blockedRes?.status, 404);
  assert.equal(blockedRes?.body.remoteFetchSkipped, true);
  assert.match(String(blockedRes?.body.hint ?? ""), /X-Console-Token/u);
  assert.equal(blockedCalls, 0);

  const fallbackSkippedRes = await handleRunArtifactsRouteAsync(
    "/api/runs/50825394856/transcript",
    {
      getSnapshot: () => ({
        ...snapshot,
        status: computeFleetStatus([{ owner: "acme", repo: "web", observedAt, prs: [] }], {
          observedAt,
        }),
      }),
      allowRemoteFetch: false,
      fetchRunJobs: async () => {
        blockedCalls += 1;
        return null;
      },
    },
    new URLSearchParams("repo=acme/web"),
  );
  assert.equal(fallbackSkippedRes?.status, 200);
  assert.equal(fallbackSkippedRes?.body.remoteFetchSkipped, true);
  assert.match(String(fallbackSkippedRes?.body.remoteFetchHint ?? ""), /X-Console-Token/u);
  assert.equal(blockedCalls, 0);

  const unmonitoredRes = await handleRunArtifactsRouteAsync(
    "/api/runs/50821117751/result",
    {
      getSnapshot: () => ({
        ...snapshot,
        status: computeFleetStatus([{ owner: "acme", repo: "web", observedAt, prs: [] }], {
          observedAt,
        }),
      }),
      fetchRunJobs: async () => {
        blockedCalls += 1;
        return null;
      },
    },
    new URLSearchParams("repo=evil/other"),
  );
  assert.equal(unmonitoredRes?.status, 404);
  assert.equal(blockedCalls, 0);

  const cancelledRes = await handleRunArtifactsRouteAsync(
    "/api/runs/50821117752/result",
    {
      getSnapshot: () => snapshot,
      fetchRunJobs: async () => [
        {
          id: 91,
          name: "CI Checks",
          status: "completed",
          conclusion: "cancelled",
          startedAt: "2026-12-21T09:00:00Z",
          completedAt: "2026-12-21T09:00:10Z",
          runnerName: "melo-desk-001",
          htmlUrl: "https://github.com/acme/web/actions/runs/50821117752/job/91",
          steps: [],
        },
      ],
    },
    new URLSearchParams("repo=acme/web"),
  );
  assert.ok(cancelledRes);
  assert.equal(cancelledRes.status, 200);
  assert.equal(cancelledRes.body.remoteFetchSkipped, false);
  assert.equal((cancelledRes.body.result as { readonly status: string }).status, "cancelled");

  const stillMissing = await handleRunArtifactsRouteAsync("/api/runs/nonexistent-99/transcript", {
    getSnapshot: () => snapshot,
  });
  assert.equal(stillMissing?.status, 404);
});

test("buildRunSummary and synthesizeRunResult surface scrubbed harnessProblems and discloseLimits", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "run-artifacts-harness-"));
  const runDir = path.join(root, "run-hp-1");
  mkdirSync(runDir, { recursive: true });
  writeFileSync(
    path.join(runDir, "run-result.v1.json"),
    JSON.stringify({
      schemaVersion: 1,
      runId: "run-hp-1",
      stage: "code-review",
      status: "pass",
      harness: "claude-code",
      model: "claude-sonnet-4-6",
      durationMs: 4200,
      cost: { amountUsd: 0.05 },
      recordedAt: "2026-12-22T01:00:00Z",
      harnessProblems: [
        "missing jq binary in runner PATH",
        "leaked token ghp_problemToken9876543210",
      ],
      discloseLimits: {
        maxTurns: true,
        timeoutMs: 900_000,
        notice: "15m wall-clock budget",
      },
    }),
  );
  try {
    const listResp = handleRunArtifactsRoute("/api/runs", { runArtifactsDir: root });
    assert.ok(listResp);
    assert.equal(listResp.status, 200);
    const runs = listResp.body.runs as Array<{
      readonly runId: string;
      readonly harnessProblemsCount?: number;
      readonly harnessProblems?: readonly string[];
      readonly discloseLimits?: {
        readonly maxTurns?: boolean;
        readonly timeoutMs?: number;
        readonly notice?: string;
      };
    }>;
    const summary = runs.find((r) => r.runId === "run-hp-1");
    assert.ok(summary);
    assert.equal(summary.harnessProblemsCount, 2);
    assert.equal(summary.harnessProblems?.length, 2);
    assert.equal(summary.harnessProblems?.[0], "missing jq binary in runner PATH");
    assert.doesNotMatch(summary.harnessProblems?.[1] ?? "", /ghp_problemToken9876543210/u);
    assert.deepEqual(summary.discloseLimits, {
      maxTurns: true,
      timeoutMs: 900_000,
      notice: "15m wall-clock budget",
    });

    const synthResp = handleRunArtifactsRoute("/api/runs/run-hp-2/result", {
      getBufferedEvents: () => [
        {
          id: "1",
          eventName: "stage.completed",
          data: {
            schemaVersion: 1,
            eventId: "ev-hp-2",
            eventType: "stage.completed",
            repository: "acme/web",
            stage: "work-implementation",
            status: "failed",
            timestamp: "2026-12-22T02:00:00Z",
            runRef: { id: "run-hp-2" },
            dispatchMetadata: {
              harness: "claude-code",
              harnessProblems: ["gh auth expired mid-run"],
              harnessProblemsCount: 1,
              discloseLimits: { maxTurns: true, timeoutMs: 1_800_000 },
            },
          },
        },
      ],
    });
    assert.ok(synthResp);
    assert.equal(synthResp.status, 200);
    const result = synthResp.body.result as {
      readonly harnessProblems?: readonly string[];
      readonly harnessProblemsCount?: number;
      readonly discloseLimits?: { readonly maxTurns?: boolean; readonly timeoutMs?: number };
    };
    assert.deepEqual(result.harnessProblems, ["gh auth expired mid-run"]);
    assert.equal(result.harnessProblemsCount, 1);
    assert.deepEqual(result.discloseLimits, { maxTurns: true, timeoutMs: 1_800_000 });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

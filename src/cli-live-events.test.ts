import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { runCli } from "./cli.ts";
import { bridgeDaemonEventsToSse } from "./cli-live-events.ts";
import { parseLifecycleEvent } from "./shared/contracts/index.ts";

test("CLI --events-file, --artifacts-dir, and --hil-repo wire live SSE, run artifacts, and fail-closed HIL allowlists", async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "cli-live-ext-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const artifactsDir = path.join(dir, "artifacts");
  mkdirSync(path.join(artifactsDir, "run-77"), { recursive: true });
  writeFileSync(
    path.join(artifactsDir, "run-77", "canonical-transcript.v1.jsonl"),
    `${JSON.stringify({ schemaVersion: 1, sequence: 0, kind: "log", text: "ok" })}\n`,
  );
  const eventsPath = path.join(dir, "lifecycle.jsonl");
  writeFileSync(
    eventsPath,
    `${JSON.stringify({
      schemaVersion: 1,
      eventId: "ev-1",
      eventType: "stage.started",
      timestamp: "2026-12-16T05:00:00Z",
      repository: "acme/service",
      stage: "work",
      status: "running",
      runRef: { id: "run-77", runner: "github-actions", attempt: 1 },
    })}\n`,
  );

  const snapshotPath = path.join(dir, "snapshot.json");
  writeFileSync(snapshotPath, JSON.stringify([]));

  const defaultRes = await runCli([
    "dashboard",
    "--serve",
    "--snapshot",
    snapshotPath,
    "--events-file",
    eventsPath,
    "--artifacts-dir",
    artifactsDir,
    "--port",
    "0",
    "--json",
  ]);
  try {
    assert.equal(defaultRes.exitCode, 0);
    const meta = JSON.parse(defaultRes.stdout) as { readonly url: string };
    const sess = (await (await fetch(`${meta.url}/api/session`)).json()) as {
      readonly capabilities: { readonly dispatch: boolean };
    };
    assert.equal(sess.capabilities.dispatch, false);
    const tx = (await (await fetch(`${meta.url}/api/runs/run-77/transcript`)).json()) as {
      readonly transcript: readonly unknown[];
    };
    assert.equal(tx.transcript.length, 1);
  } finally {
    await defaultRes.close?.();
  }

  const hilRes = await runCli([
    "dashboard",
    "--serve",
    "--snapshot",
    snapshotPath,
    "--hil-repo",
    "acme/service",
    "--port",
    "0",
    "--json",
  ]);
  try {
    assert.equal(hilRes.exitCode, 0);
    const meta = JSON.parse(hilRes.stdout) as { readonly url: string };
    const sess = (await (await fetch(`${meta.url}/api/session`)).json()) as {
      readonly capabilities: { readonly dispatch: boolean };
      readonly allowedRepositories: readonly string[];
    };
    assert.equal(sess.capabilities.dispatch, true);
    assert.deepEqual(sess.allowedRepositories, ["acme/service"]);
  } finally {
    await hilRes.close?.();
  }
});

test("bridgeDaemonEventsToSse emits deduplicated SSE events with distinct repo-scoped run IDs and cycle errors", () => {
  const daemonEvents = new EventEmitter();
  const emitted: Array<{
    readonly eventName?: string | undefined;
    readonly status: unknown;
    readonly runId: unknown;
  }> = [];
  const rawPayloads: unknown[] = [];
  const unbridge = bridgeDaemonEventsToSse(daemonEvents, (ev, opts) => {
    rawPayloads.push(ev);
    const runRef = ev.runRef as { readonly id?: unknown } | undefined;
    emitted.push({
      eventName: opts?.eventName,
      status: ev.status,
      runId: runRef?.id,
    });
    return null;
  });

  const sampleState = {
    collector: { cycleCount: 1 },
    status: {
      repositories: [
        {
          repository: "acme/one",
          observedAt: "2026-12-16T05:01:00Z",
          verdicts: [{ number: 12, status: "READY", headSha: "a".repeat(40) }],
        },
        {
          repository: "acme/two",
          observedAt: "2026-12-16T05:01:00Z",
          verdicts: [{ number: 12, status: "READY", headSha: "b".repeat(40) }],
        },
      ],
    },
  };
  daemonEvents.emit("update", sampleState);
  daemonEvents.emit("update", sampleState);
  daemonEvents.emit("cycle-error", {
    message: "transient",
    observedAt: "2026-12-16T05:02:00Z",
  });
  assert.deepEqual(emitted, [
    {
      eventName: "stage.completed",
      status: "completed",
      runId: "cycle-1-acme-one-pr-12",
    },
    {
      eventName: "stage.completed",
      status: "completed",
      runId: "cycle-1-acme-two-pr-12",
    },
    {
      eventName: "stage.failed",
      status: "failed",
      runId: "cycle-error-3",
    },
  ]);

  unbridge();
  daemonEvents.emit("cycle-error", {
    message: "ignored after unbridge",
    observedAt: "2026-12-16T05:03:00Z",
  });
  assert.equal(emitted.length, 3);
  for (const payload of rawPayloads.slice(0, 2)) {
    const parsed = parseLifecycleEvent(payload);
    assert.equal(parsed.schemaVersion, 1);
    assert.match(parsed.traceparent, /^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/u);
    assert.ok(parsed.runRef.url.startsWith("https://github.com/"));
  }
});

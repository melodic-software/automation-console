import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { type TestContext, test } from "node:test";

import { createMonitorDaemon } from "./index.ts";

const SLOW_RUN = { kind: "perf-check", repository: "acme/app", runId: 11, durationMs: 9e5 };

function daemonReading(t: TestContext, fileName: string) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ac-telemetry-missing-"));
  const telemetryFile = path.join(dir, fileName);
  const daemon = createMonitorDaemon({
    repos: [{ owner: "acme", repo: "app" }],
    token: null,
    telemetryFile,
    cacheFilePath: null,
    enableLiveTelemetry: false,
    enableWorktreeAudit: false,
    fetchImpl: async () => Response.json([]),
  });
  t.after(() => {
    daemon.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  return { daemon, telemetryFile };
}

type Daemon = ReturnType<typeof createMonitorDaemon>;

function telemetryErrors(state: ReturnType<Daemon["getState"]>) {
  return state.errors.filter((entry) => entry.message.includes("telemetry file"));
}

test("a telemetry file that is deleted is reported, the cycle completes, and a new file is read", async (t) => {
  const { daemon, telemetryFile } = daemonReading(t, "events.jsonl");
  const slowRuns = (state: ReturnType<Daemon["getState"]>) =>
    state.bottlenecks.bottlenecks.flatMap((bottleneck) => bottleneck.topOffenders ?? []).length;

  writeFileSync(telemetryFile, JSON.stringify(SLOW_RUN));
  const present = await daemon.runCycle();
  assert.deepEqual(telemetryErrors(present), []);
  assert.equal(slowRuns(present), 1);

  rmSync(telemetryFile);
  const deleted = await daemon.runCycle();
  assert.equal(deleted.collector.cycleCount, 2);
  assert.equal(deleted.status.repositories.length, 1);
  assert.equal(slowRuns(deleted), 0);
  const [report, ...others] = telemetryErrors(deleted);
  assert.deepEqual(others, []);
  assert.equal(report?.fatal, undefined);
  assert.ok(report?.message.startsWith(`telemetry file ${telemetryFile} does not exist`));
  assert.match(
    report?.message ?? "",
    /reads it in the first cycle after it appears\. Fix: .+\. Not a fix: /u,
  );

  writeFileSync(telemetryFile, JSON.stringify(SLOW_RUN));
  const returned = await daemon.runCycle();
  assert.deepEqual(telemetryErrors(returned), []);
  assert.equal(slowRuns(returned), 1);
});

test("a daemon that starts without its telemetry file still answers a refresh request", async (t) => {
  const { daemon } = daemonReading(t, path.join("no-such-folder", "events.jsonl"));
  const started = await daemon.start();
  assert.equal(started.collector.cycleCount, 1);
  assert.equal(telemetryErrors(started).length, 1);

  const refreshed = new Promise<void>((resolve) => {
    daemon.events.once("update", () => resolve());
  });
  daemon.triggerEvent("manual-refresh");
  await refreshed;
  assert.equal(daemon.getState().collector.cycleCount, 2);
});

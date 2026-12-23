import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createClientAssetRouter } from "./client-assets.ts";
import {
  buildRunSummary,
  readBoundedUtf8,
  resolveContainedFile,
  resolveContainedRunDir,
} from "./run-artifacts-store.ts";

const EVENT = {
  repository: "acme/app",
  stage: "event-stage",
  status: "event-status",
  timestamp: "2026-04-10T00:00:00Z",
  workItemRef: { id: "event-item" },
  changeRef: { id: "event-change" },
  runRef: { id: "run-1", url: "https://example.test/run-1" },
  dispatchMetadata: {
    harness: "meta-harness",
    durationMs: "bad",
    duration_ms: 20,
    cost_usd: 2,
    cost: { amountUsd: 3 },
  },
};

test("buildRunSummary prefers the result file, then the latest event, then its metadata", (t) => {
  const runDir = realpathSync(mkdtempSync(path.join(os.tmpdir(), "run-summary-")));
  t.after(() => rmSync(runDir, { recursive: true, force: true }));
  writeFileSync(
    path.join(runDir, "run-result.v1.json"),
    JSON.stringify({
      stage: "",
      status: 7,
      harness: "result-harness",
      recordedAt: "2026-04-11T00:00:00Z",
      durationMs: -1,
      cost: { amountUsd: 0 },
      workItemRef: { id: "result-item" },
      changeRef: [],
    }),
  );
  const summary = buildRunSummary("run-1", runDir, [EVENT]);
  assert.equal(summary?.stage, "");
  assert.equal(summary?.status, "event-status");
  assert.equal(summary?.harness, "result-harness");
  assert.equal(summary?.recordedAt, "2026-04-11T00:00:00Z");
  assert.equal(summary?.durationMs, -1);
  assert.equal(summary?.costUsd, 0);
  assert.deepEqual(summary?.workItemRef, { id: "result-item" });
  assert.deepEqual(summary?.changeRef, { id: "event-change" });
});

test("buildRunSummary falls back through event metadata and then to null", () => {
  const fromEvent = buildRunSummary("run-1", null, [EVENT]);
  assert.equal(fromEvent?.repository, "acme/app");
  assert.equal(fromEvent?.stage, "event-stage");
  assert.equal(fromEvent?.harness, "meta-harness");
  assert.equal(fromEvent?.recordedAt, "2026-04-10T00:00:00Z");
  assert.equal(fromEvent?.durationMs, 20);
  assert.equal(fromEvent?.costUsd, 2);
  assert.equal(fromEvent?.runUrl, "https://example.test/run-1");
  const nestedCost = buildRunSummary("run-1", null, [
    { dispatchMetadata: { cost: { amountUsd: 3 } } },
  ]);
  assert.equal(nestedCost?.costUsd, 3);
  assert.equal(nestedCost?.stage, null);
  assert.equal(nestedCost?.durationMs, null);
  assert.equal(nestedCost?.workItemRef, null);
  assert.equal(nestedCost?.runUrl, null);
});

test("path containment separates ok, missing, wrong type and escaping entries", (t) => {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "contained-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const base = path.join(root, "base");
  const outside = path.join(root, "base-outside");
  mkdirSync(path.join(base, "run-1"), { recursive: true });
  mkdirSync(outside);
  writeFileSync(path.join(base, "main.js"), "inside");
  writeFileSync(path.join(outside, "prefs.js"), "outside");
  symlinkSync(path.join(outside, "prefs.js"), path.join(base, "prefs.js"));
  symlinkSync(outside, path.join(base, "run-2"));
  mkdirSync(path.join(base, "hil.js"));

  assert.deepEqual(resolveContainedFile(base, "main.js"), {
    kind: "ok",
    realPath: path.join(base, "main.js"),
  });
  assert.deepEqual(resolveContainedFile(base, "none.js"), { kind: "missing" });
  assert.deepEqual(resolveContainedFile(base, "run-1"), { kind: "missing" });
  assert.deepEqual(resolveContainedFile(base, "prefs.js"), { kind: "escape" });
  assert.deepEqual(resolveContainedRunDir(base, "run-1"), {
    kind: "ok",
    realPath: path.join(base, "run-1"),
  });
  assert.deepEqual(resolveContainedRunDir(base, "main.js"), { kind: "missing" });
  assert.deepEqual(resolveContainedRunDir(base, "none"), { kind: "missing" });
  assert.deepEqual(resolveContainedRunDir(base, "run-2"), { kind: "escape" });
  assert.deepEqual(resolveContainedRunDir(path.join(root, "none"), "run-1"), { kind: "missing" });

  const router = createClientAssetRouter({ clientDir: base });
  assert.equal(router.resolveAsset("/app/main.js")?.body, "inside");
  assert.equal(router.resolveAsset("/app/prefs.js")?.status, 404);
  assert.equal(router.resolveAsset("/app/hil.js")?.status, 404);
  assert.deepEqual(router.listClientModulePaths(), [path.join(base, "main.js")]);
});

test("readBoundedUtf8 passes on the error for a file it cannot open", () => {
  assert.throws(() => readBoundedUtf8(path.join(os.tmpdir(), "no-such-dir", "none"), 10), {
    code: "ENOENT",
  });
});

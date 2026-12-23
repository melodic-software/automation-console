import assert from "node:assert/strict";
import { test } from "node:test";

import { buildDispatchLifecycleEvent, buildSignalLifecycleEvent } from "./hil-validators.ts";

const shared = { repository: "o/r", nowIso: "2026-12-23T00:00:00Z" };

for (const [name, path, read] of [
  [
    "a dispatch event",
    "/o/r/actions",
    (webBaseUrl: string) =>
      buildDispatchLifecycleEvent({
        ...shared,
        workflow: "w.yml",
        ref: "main",
        inputs: {},
        webBaseUrl,
      }),
  ],
  [
    "a signal event",
    "/o/r/issues/1",
    (webBaseUrl: string) =>
      buildSignalLifecycleEvent({
        ...shared,
        targetKind: "issue",
        targetNumber: 1,
        action: "add-label",
        webBaseUrl,
      }),
  ],
] as const) {
  test(`${name} drops the slashes at the end of the web address in linear time`, () => {
    assert.equal(read("https://example.test///").workItemRef?.url, `https://example.test${path}`);

    const longUrl = `https://example.test${"/".repeat(100_000)}a`;
    const started = performance.now();
    assert.equal(read(longUrl).workItemRef?.url, `${longUrl}${path}`);
    const elapsedMs = performance.now() - started;
    assert.ok(elapsedMs < 1000, `took ${elapsedMs.toFixed(0)} ms`);
  });
}

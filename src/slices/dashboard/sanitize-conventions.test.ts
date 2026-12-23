import assert from "node:assert/strict";
import { test } from "node:test";

import { sanitizeCollectorMetadata } from "./sanitize-conventions.ts";

test("collector metadata drops the slashes at the end of the web address in linear time", () => {
  const read = (webBaseUrl: string) =>
    sanitizeCollectorMetadata({ discoveryMode: "org", errors: [], webBaseUrl }).webBaseUrl;
  assert.equal(read("https://example.test///"), "https://example.test");

  const longUrl = `https://example.test${"/".repeat(100_000)}a`;
  const started = performance.now();
  assert.equal(read(longUrl), longUrl);
  const elapsedMs = performance.now() - started;
  assert.ok(elapsedMs < 1000, `took ${elapsedMs.toFixed(0)} ms`);
});

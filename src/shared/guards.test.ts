import assert from "node:assert/strict";
import { test } from "node:test";

import { trimTrailingSlashes } from "./guards.ts";

test("trimTrailingSlashes removes only the slashes at the end", () => {
  for (const [value, expected] of [
    ["", ""],
    ["/", ""],
    ["///", ""],
    ["a", "a"],
    ["a//b/", "a//b"],
    ["https://example.test/x//", "https://example.test/x"],
  ] as const) {
    assert.equal(trimTrailingSlashes(value), expected);
  }
});

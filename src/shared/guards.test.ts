import assert from "node:assert/strict";
import { test } from "node:test";

import { optionalCount, optionalNumber, trimTrailingSlashes } from "./guards.ts";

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

test("optionalNumber keeps every number and drops other values", () => {
  for (const value of [0, -1, 1.5, 7]) assert.equal(optionalNumber(value), value);
  for (const value of [undefined, null, "7", true]) assert.equal(optionalNumber(value), undefined);
});

test("optionalCount keeps only whole numbers from zero up", () => {
  for (const value of [0, 7, Number.MAX_SAFE_INTEGER]) assert.equal(optionalCount(value), value);
  for (const value of [-1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1, "7", null, undefined]) {
    assert.equal(optionalCount(value), undefined);
  }
});

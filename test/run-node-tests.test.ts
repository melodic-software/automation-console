import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import process from "node:process";
import { test } from "node:test";

import {
  buildNodeTestArgs,
  DEFAULT_MAX_CONCURRENCY,
  resolveTestConcurrency,
} from "../scripts/run-node-tests.ts";

const RUNNER_PATH = path.resolve(import.meta.dirname, "..", "scripts", "run-node-tests.ts");

test("resolveTestConcurrency caps default parallelism at DEFAULT_MAX_CONCURRENCY", () => {
  assert.equal(DEFAULT_MAX_CONCURRENCY, 4);
  assert.equal(resolveTestConcurrency({}, 24), 4);
  assert.equal(resolveTestConcurrency({ NODE_TEST_CONCURRENCY: "" }, 24), 4);
  assert.equal(resolveTestConcurrency({ NODE_TEST_CONCURRENCY: "   " }, 16), 4);
  assert.equal(resolveTestConcurrency({}, 2), 2);
  assert.equal(resolveTestConcurrency({}, 1), 1);
  assert.equal(resolveTestConcurrency({}, 0), 1);
});

test("resolveTestConcurrency honors explicit positive integer NODE_TEST_CONCURRENCY", () => {
  assert.equal(resolveTestConcurrency({ NODE_TEST_CONCURRENCY: "1" }, 24), 1);
  assert.equal(resolveTestConcurrency({ NODE_TEST_CONCURRENCY: "8" }, 24), 8);
  assert.equal(resolveTestConcurrency({ NODE_TEST_CONCURRENCY: " 3 " }, 24), 3);
});

test("resolveTestConcurrency rejects non-positive or non-integer values", () => {
  for (const invalid of ["0", "-1", "2.5", "abc", "1e2"]) {
    assert.throws(
      () => resolveTestConcurrency({ NODE_TEST_CONCURRENCY: invalid }, 8),
      /NODE_TEST_CONCURRENCY must be a positive integer/u,
    );
  }
});

test("buildNodeTestArgs injects --test-concurrency unless already specified", () => {
  assert.deepEqual(buildNodeTestArgs(["a.test.ts", "b.test.ts"], 4), [
    "--test",
    "--test-concurrency=4",
    "a.test.ts",
    "b.test.ts",
  ]);
  assert.deepEqual(buildNodeTestArgs(["--test-concurrency=2", "a.test.ts"], 4), [
    "--test",
    "--test-concurrency=2",
    "a.test.ts",
  ]);
  assert.deepEqual(buildNodeTestArgs(["--test-concurrency", "3", "a.test.ts"], 4), [
    "--test",
    "--test-concurrency",
    "3",
    "a.test.ts",
  ]);
});

test("CLI fails closed with non-zero exit on invalid NODE_TEST_CONCURRENCY", () => {
  const result = spawnSync(process.execPath, [RUNNER_PATH], {
    encoding: "utf8",
    env: { ...process.env, NODE_TEST_CONCURRENCY: "0" },
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /NODE_TEST_CONCURRENCY must be a positive integer/u);
});

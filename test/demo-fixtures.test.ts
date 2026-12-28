import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import runResult from "#schemas/agent-execution-result" with { type: "json" };
import transcript from "#schemas/canonical-transcript" with { type: "json" };
import lifecycle from "#schemas/lifecycle-event" with { type: "json" };

import { findSchemaViolations } from "../src/shared/contracts/json-schema.ts";

const PKG_ROOT = path.resolve(import.meta.dirname, "..");
const ARTIFACTS_DIR = path.join(PKG_ROOT, "fixtures", "demo-artifacts");
const RUN_IDS = readdirSync(ARTIFACTS_DIR);

const readJson = (file: string): Record<string, unknown> =>
  JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;

const readJsonLines = (file: string): unknown[] =>
  readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as unknown);

test("every bundled run result matches the run-result schema", () => {
  assert.ok(RUN_IDS.length > 0);
  for (const runId of RUN_IDS) {
    const result = readJson(path.join(ARTIFACTS_DIR, runId, "run-result.v1.json"));
    assert.deepEqual(findSchemaViolations(result, runResult), [], runId);
  }
});

test("every bundled transcript line matches the canonical transcript schema", () => {
  for (const runId of RUN_IDS) {
    const file = path.join(ARTIFACTS_DIR, runId, "canonical-transcript.v1.jsonl");
    for (const [index, event] of readJsonLines(file).entries()) {
      assert.deepEqual(findSchemaViolations(event, transcript), [], `${runId} line ${index + 1}`);
    }
  }
});

test("every bundled lifecycle event matches the lifecycle event schema", () => {
  const events = readJsonLines(path.join(PKG_ROOT, "fixtures", "demo-events.jsonl"));
  for (const [index, event] of events.entries()) {
    assert.deepEqual(findSchemaViolations(event, lifecycle), [], `line ${index + 1}`);
  }
});

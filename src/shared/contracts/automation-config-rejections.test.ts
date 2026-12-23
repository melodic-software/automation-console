import assert from "node:assert/strict";
import { test } from "node:test";

import { parseAutomationConfig } from "./automation-config.ts";

function rejectionsOf(input: Parameters<typeof parseAutomationConfig>[0]) {
  const result = parseAutomationConfig(input);
  assert.equal(result.ok, false);
  return result.ok ? [] : result.rejections;
}

test("nested non-object values are rejected in parse order with one message and code", () => {
  const paths = rejectionsOf({
    schemaVersion: 1,
    policyCascade: [],
    telemetry: "x",
    compute: { harnessRunners: 1 },
    secrets: { credentialModes: 1, envMapping: [] },
    checks: {
      ratchets: { maxWorkflowInputsByFile: 1, contextBudgetsKb: 1 },
      runChecks: 1,
      staticAnalysis: 1,
      mutation: { partitionRules: [1] },
      customChecks: [null],
      statefulVerification: 1,
    },
    execution: { mcpServers: [1], stages: 1 },
    stages: { "code-review": { profile: 1 } },
  }).map((rejection) => {
    assert.equal(rejection.message, "Expected object");
    assert.equal(rejection.code, "invalid-object");
    return rejection.path;
  });
  assert.deepEqual(paths, [
    "secrets.credentialModes",
    "secrets.envMapping",
    "compute.harnessRunners",
    "checks.ratchets.maxWorkflowInputsByFile",
    "checks.ratchets.contextBudgetsKb",
    "checks.runChecks",
    "checks.staticAnalysis",
    "checks.mutation.partitionRules[0]",
    "checks.customChecks[0]",
    "checks.statefulVerification",
    "telemetry",
    "execution.mcpServers[0]",
    "execution.stages",
    "stages.code-review.profile",
    "policyCascade",
  ]);
});

function describeRejections(input: Parameters<typeof parseAutomationConfig>[0]) {
  return rejectionsOf(input).map(({ path, message, code }) => `${path} | ${message} | ${code}`);
}

test("enum fields and bounded ratchet integers report the path they were read from", () => {
  const rejected = describeRejections({
    schemaVersion: 1,
    secrets: { provider: "nope" },
    checks: { ratchets: { maxIfOperators: 51 } },
    stages: { "code-review": { mode: "nope" } },
  });
  assert.deepEqual(rejected, [
    'secrets.provider | Invalid enum value "nope" | invalid-enum',
    "checks.ratchets.maxIfOperators | Expected integer <= 50 | invalid-integer",
    'stages.code-review.mode | Invalid enum value "nope" | invalid-enum',
  ]);
});

test("unknown ratchet keys are reported before an invalid ratchet mode", () => {
  const ratchets = { mode: 1, maxParam: 5 };
  assert.deepEqual(describeRejections({ schemaVersion: 1, checks: { ratchets } }), [
    'checks.ratchets.maxParam | Unknown ratchet key "maxParam" | unknown-ratchet-key',
    'checks.ratchets.mode | Expected "auto", "enforcing", or "advisory" | invalid-enum',
  ]);
});

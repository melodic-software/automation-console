import assert from "node:assert/strict";
import { test } from "node:test";

import {
  classifyRunnerValueTier,
  parseOrgVariablesResponse,
  summarizeOrgVariables,
} from "./org-variables.ts";

test("parseOrgVariablesResponse filters out sensitive-looking variable names", () => {
  const vars = parseOrgVariablesResponse({
    variables: [
      { name: "RUNNER_ROLE_CHECKS", value: "ubuntu-slim", updated_at: "2026-12-23T12:00:00Z" },
      { name: "AUTOMATION_API_TOKEN", value: "should-never-appear" },
      { name: "METERED_SECRET_KEY", value: "also-dropped" },
      { name: "AUTOMATION_PAUSED", value: "true" },
    ],
  });

  assert.deepEqual(
    vars.map((v) => v.name),
    ["RUNNER_ROLE_CHECKS", "AUTOMATION_PAUSED"],
  );
});

test("summarizeOrgVariables filters by configurable prefixes, derives runner tier, and flags safety brakes", () => {
  const summary = summarizeOrgVariables({
    org: "acme-org",
    observedAt: "2026-12-23T12:00:00Z",
    prefixes: ["RUNNER_ROLE_", "AUTOMATION_", "METERED_"],
    failoverWorkflow: "on-ci-budget-failover.yml",
    failoverRepository: "acme-org/ci-control",
    rawVariables: [
      { name: "RUNNER_ROLE_CHECKS", value: "ubuntu-slim" },
      { name: "RUNNER_ROLE_BUILD", value: "ubuntu-24.04-arm" },
      { name: "AUTOMATION_KILL_SWITCH", value: "true" },
      { name: "METERED_BUDGET_GUARD", value: "false" },
      { name: "UNRELATED_VAR", value: "ignored" },
    ],
  });

  assert.equal(summary.variables.length, 4);
  assert.equal(summary.runnerRoles.length, 2);
  assert.equal(summary.activeTier, "mixed");
  assert.equal(summary.safetyBrakes.length, 2);
  assert.equal(summary.safetyBrakes.find((b) => b.name === "AUTOMATION_KILL_SWITCH")?.active, true);
  assert.equal(summary.safetyBrakes.find((b) => b.name === "METERED_BUDGET_GUARD")?.active, false);
  assert.equal(summary.failoverWorkflow, "on-ci-budget-failover.yml");
});

test("classifyRunnerValueTier distinguishes self-hosted, slim, arm, hosted-x64, and unknown", () => {
  assert.equal(classifyRunnerValueTier("self-hosted-linux"), "self-hosted");
  assert.equal(classifyRunnerValueTier("ubuntu-slim"), "slim");
  assert.equal(classifyRunnerValueTier("ubuntu-24.04-arm"), "arm");
  assert.equal(classifyRunnerValueTier("ubuntu-latest"), "hosted-x64");
  assert.equal(classifyRunnerValueTier("custom-pool"), "unknown");
});

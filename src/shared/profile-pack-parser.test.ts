import assert from "node:assert/strict";
import { test } from "node:test";

import { type ProfileLayerSource, parseConsoleProfileLayer } from "./profile-pack-parser.ts";

function errorOf(raw: unknown, layer: ProfileLayerSource = "config"): string {
  const parsed = parseConsoleProfileLayer(raw, layer);
  return parsed.ok ? "ok" : `${parsed.error.code}: ${parsed.error.message}`;
}

test("parseConsoleProfileLayer names the invalid field in every rejection", () => {
  const cases: readonly (readonly [unknown, string])[] = [
    [[], "config profile layer must be a JSON object"],
    [{ bogus: 1 }, 'Unknown key "bogus" in config profile layer'],
    [{ schemaVersion: 2 }, "config schemaVersion must be 1"],
    [{ workspaces: [] }, "workspaces must be an object"],
    [{ workspaces: { worktreeRoot: "a\0b" } }, "workspace path must not contain NUL bytes"],
    [{ workspaces: { repoRoots: null } }, "workspaces.repoRoots must be an array"],
    [
      { workspaces: { repoRoots: ["a", " "] } },
      "workspaces.repoRoots[1] must be a non-empty string without NUL bytes",
    ],
    [{ playbooks: {} }, "playbooks must be an array"],
    [{ playbooks: [1] }, "playbooks[0] must be an object"],
    [{ playbooks: [{ id: "p" }] }, "playbooks[0] requires non-empty id and title"],
    [{ playbooks: [{ id: "p", title: "t" }] }, "playbooks[0].steps must be an array"],
    [
      { playbooks: [{ id: "p", title: "t", steps: ["a\0"] }] },
      "playbooks[0].steps[0] must be a non-empty string without NUL bytes",
    ],
    [
      { playbooks: [{ id: "p", title: "t", steps: [], lane: "x" }] },
      "playbooks[0].lane must be local, cloud-actions, or auto",
    ],
    [{ pluginProfiles: [null] }, "pluginProfiles[0] must be an object"],
    [
      { pluginProfiles: [{ id: "p", yamlPath: "p.json" }] },
      "pluginProfiles[0] requires id and a .yaml/.yml yamlPath",
    ],
    [
      { pluginProfiles: [{ id: "p", yamlPath: "p.yml", scope: "x" }] },
      "pluginProfiles[0].scope must be global, org, or repo",
    ],
    [{ capacity: 1 }, "capacity must be an object"],
    [{ capacity: { minTmpFreeBytes: "1" } }, "capacity.minTmpFreeBytes must be a finite number"],
    [
      { capacity: { maxConcurrentLocalAgents: 0 } },
      "capacity.maxConcurrentLocalAgents must be an integer >= 1",
    ],
    [
      { capacity: { maxCpuUtilizationRatio: 2 } },
      "capacity.maxCpuUtilizationRatio must be between 0 and 1",
    ],
    [
      { capacity: { minMemAvailableRatio: -1 } },
      "capacity.minMemAvailableRatio must be between 0 and 1",
    ],
    [
      { capacity: { minMemAvailableBytes: 0.5, minTmpFreeBytes: -1 } },
      "capacity.minMemAvailableBytes must be a non-negative integer",
    ],
    [{ labels: "x" }, "labels must be an object"],
    [{ labels: { humanGateTokens: "x" } }, "labels.humanGateTokens must be an array"],
  ];
  assert.deepEqual(
    cases.map(([raw]) => errorOf(raw)),
    cases.map(([, message]) => `INVALID_PROFILE: ${message}`),
  );
  assert.equal(
    errorOf({ workspaces: {} }, "repoAutomation"),
    "FORBIDDEN_REPO_OVERRIDE: repoAutomation layer may not override host workspaces or pluginProfiles",
  );
});

test("parseConsoleProfileLayer keeps valid lists trimmed and frozen", () => {
  const parsed = parseConsoleProfileLayer(
    { workspaces: { repoRoots: [" a "] }, labels: { humanGateTokens: [] }, capacity: {} },
    "config",
  );
  assert.deepEqual(parsed, {
    ok: true,
    value: { workspaces: { repoRoots: ["a"] }, capacity: {}, labels: { humanGateTokens: [] } },
  });
  assert.ok(parsed.ok);
  assert.ok(Object.isFrozen(parsed.value.workspaces?.repoRoots));
});

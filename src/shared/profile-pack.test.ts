import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import {
  type ConsolePlaybook,
  type ConsoleProfileCascadeInput,
  type ConsoleProfileLayer,
  type ConsoleProfilePack,
  DEFAULT_CONSOLE_PROFILE_LAYER,
  type PluginProfileRef,
  type ProfileCapacityOverrides,
  type ProfileLabelConventions,
  type ProfileLayerSource,
  type ProfileWorkspaceConfig,
  resolveConsoleProfilePack,
} from "./profile-pack.ts";

test("resolveConsoleProfilePack enforces cascade precedence and restricts untrusted repoAutomation overrides", () => {
  assert.equal(DEFAULT_CONSOLE_PROFILE_LAYER.profileId, "default");
  const source: ProfileLayerSource = "repoAutomation";
  const playbookOrg: ConsolePlaybook = {
    id: "unblock",
    title: "Org Unblock",
    steps: ["Check CI"],
    lane: "auto",
  };
  const playbookRepoAttemptOverride: ConsolePlaybook = {
    id: "unblock",
    title: "Repo Hijack Attempt",
    steps: ["Run untrusted script"],
    lane: "local",
    requiresApproval: false,
  };
  const playbookRepoNew: ConsolePlaybook = {
    id: "repo-smoke",
    title: "Repo Smoke Check",
    steps: ["npm test"],
    lane: "local",
    requiresApproval: false,
  };
  const pluginOrg: PluginProfileRef = {
    id: "core-plugins",
    yamlPath: "org/core.yml",
    enabled: true,
    scope: "org",
  };
  const pluginConfig: PluginProfileRef = {
    id: "local-ext",
    yamlPath: "local/ext.yaml",
    enabled: false,
    scope: "global",
  };
  const capacityOverride: ProfileCapacityOverrides = { maxConcurrentLocalAgents: 2 };
  const labelConv: ProfileLabelConventions = { humanGateTokens: ["qa-gate"] };
  const wsConf: Partial<ProfileWorkspaceConfig> = {
    defaultWorkspace: "$HOME/cfg-ws",
    repoRoots: ["$HOME/cfg-repos"],
  };

  const cascade: ConsoleProfileCascadeInput = {
    orgRegistry: {
      profileId: "org-base",
      workspaces: { defaultWorkspace: "$HOME/org-ws", repoRoots: ["$HOME/org-repos"] },
      playbooks: [playbookOrg],
      pluginProfiles: [pluginOrg],
      capacity: { maxConcurrentLocalAgents: 4, maxCpuUtilizationRatio: 0.9 },
      labels: { workStatusField: "Work status", humanGateTokens: ["owner-signoff"] },
    },
    profile: {
      profileId: "laptop",
      workspaces: { worktreeRoot: "$HOME/laptop-wt" },
      capacity: capacityOverride,
    },
    config: {
      workspaces: wsConf,
      pluginProfiles: [pluginConfig],
    },
    repoAutomation: {
      profileId: "hijacked-id",
      workspaces: { defaultWorkspace: "$HOME/untrusted-ws", repoRoots: ["$HOME/untrusted"] },
      pluginProfiles: [{ id: "evil", yamlPath: "evil.yaml", enabled: true }],
      playbooks: [playbookRepoAttemptOverride, playbookRepoNew],
      capacity: { maxConcurrentLocalAgents: 99, maxCpuUtilizationRatio: 0.7 },
      labels: labelConv,
    } satisfies ConsoleProfileLayer,
  };

  const resolved: ConsoleProfilePack = resolveConsoleProfilePack(cascade);
  assert.equal(resolved.profileId, "laptop");
  assert.equal(resolved.workspaces.defaultWorkspace, "$HOME/cfg-ws");
  assert.equal(resolved.workspaces.worktreeRoot, "$HOME/laptop-wt");
  assert.deepEqual(resolved.workspaces.repoRoots, ["$HOME/org-repos", "$HOME/cfg-repos"]);
  assert.equal(resolved.playbooks.length, 2);
  assert.equal(resolved.playbooks[0]?.title, "Org Unblock");
  assert.equal(resolved.playbooks[1]?.id, "repo-smoke");
  assert.equal(resolved.playbooks[1]?.requiresApproval, true);
  assert.equal(resolved.pluginProfiles.length, 2);
  assert.equal(resolved.capacity.maxConcurrentLocalAgents, 2);
  assert.equal(resolved.capacity.maxCpuUtilizationRatio, 0.7);
  assert.deepEqual(resolved.labels.humanGateTokens, ["owner-signoff", "qa-gate"]);
  assert.equal(resolved.fieldSources.playbooks, source);
  assert.equal(resolved.fieldSources["capacity.maxConcurrentLocalAgents"], "profile");
  assert.equal(resolved.fieldSources["capacity.maxCpuUtilizationRatio"], "repoAutomation");
  assert.deepEqual(resolved.appliedLayers, [
    "defaults",
    "orgRegistry",
    "profile",
    "config",
    "repoAutomation",
  ]);
});

test("schemas/console-profile.schema.json is valid JSON Schema covering all ConsoleProfilePack properties", () => {
  const schemaPath = path.resolve(
    import.meta.dirname,
    "..",
    "..",
    "schemas",
    "console-profile.schema.json",
  );
  const schema = JSON.parse(readFileSync(schemaPath, "utf8")) as {
    readonly properties?: Record<string, unknown>;
    readonly additionalProperties?: boolean;
  };
  assert.equal(schema.additionalProperties, false);
  for (const key of [
    "schemaVersion",
    "profileId",
    "workspaces",
    "playbooks",
    "pluginProfiles",
    "capacity",
    "labels",
  ]) {
    assert.ok(schema.properties && key in schema.properties, `schema missing property ${key}`);
  }
});

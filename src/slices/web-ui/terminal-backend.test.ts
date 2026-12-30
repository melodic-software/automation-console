import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { errorMessage } from "../../shared/guards.ts";
import { createAuditLogger } from "./audit-log.ts";
import { buildTmuxAttachCommand } from "./client/terminal-workspace-helpers.js";
import { createClientAssetRouter } from "./client-assets.ts";
import { REDACTED_VALUE } from "./secret-scrub.ts";
import { createHarnessRegistry, validateHarnessOptions } from "./terminal/harnesses.ts";
import {
  discoverPluginProfiles,
  parsePluginProfileYaml,
  translatePluginProfileToClaudeArgs,
} from "./terminal/plugin-profiles.ts";
import { mergeTrustedSettingsWithPlugins } from "./terminal/plugin-profiles-yaml.ts";
import { createTerminalProfileProvider, stripJsonc } from "./terminal/terminal-profile.ts";
import {
  capturePaneText,
  normalizeTmuxExecArgv,
  sanitizeChildEnv,
  sanitizeSessionCwd,
} from "./terminal/tmux-runner.ts";
import { createTmuxSessionStore } from "./terminal/tmux-session-store.ts";
import { createWorkspaceBrowser, WorkspaceBrowserError } from "./terminal/workspace-browser.ts";
import {
  computeWebSocketAccept,
  createPtyOutputCoalescer,
  encodeWebSocketFrame,
} from "./terminal/ws-rfc6455.ts";

test("ws-rfc6455 computes RFC 6455 Sec-WebSocket-Accept, encodes frames, and coalesces PTY bursts", async () => {
  assert.equal(computeWebSocketAccept("dGhlIHNhbXBsZSBub25jZQ=="), "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=");

  const shortFrame = encodeWebSocketFrame(0x1, "hi");
  assert.equal(shortFrame[0], 0x81);
  assert.equal(shortFrame[1], 2);
  assert.equal(shortFrame.subarray(2).toString("utf8"), "hi");

  const medPayload = "x".repeat(200);
  const medFrame = encodeWebSocketFrame(0x1, medPayload);
  assert.equal(medFrame[1], 126);
  assert.equal(medFrame.readUInt16BE(2), 200);

  const largePayload = Buffer.alloc(70_000, 0x61);
  const largeFrame = encodeWebSocketFrame(0x2, largePayload);
  assert.equal(largeFrame[1], 127);
  assert.equal(Number(largeFrame.readBigUInt64BE(2)), 70_000);

  const flushed: string[] = [];
  const coalescer = createPtyOutputCoalescer((chunk) => flushed.push(chunk), {
    windowMs: 10,
    maxBytes: 256,
  });
  coalescer.push("hello ");
  coalescer.push("world");
  assert.equal(flushed.length, 0);
  await new Promise((r) => setTimeout(r, 25));
  assert.deepEqual(flushed, ["hello world"]);

  coalescer.push("a".repeat(300));
  assert.equal(flushed.length, 2);
  assert.equal(flushed[1]?.length, 300);
  coalescer.dispose();
});

test("plugin-profiles discovers 3-level YAML cascade, protects always-on, and translates to per-session Claude args", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "ac-profiles-"));
  try {
    const shipped = path.join(root, "shipped");
    const userDir = path.join(root, "user");
    const projectDir = path.join(root, "repo");
    const repoProfiles = path.join(projectDir, "docs", "conventions", "plugin-profiles");
    const pluginsRoot = path.join(root, "plugins-root");
    mkdirSync(shipped, { recursive: true });
    mkdirSync(userDir, { recursive: true });
    mkdirSync(repoProfiles, { recursive: true });
    mkdirSync(path.join(pluginsRoot, "guardrails"), { recursive: true });
    mkdirSync(path.join(pluginsRoot, "testing"), { recursive: true });

    writeFileSync(
      path.join(shipped, "always-on.yaml"),
      [
        "description: Core safety plugins",
        "plugins:",
        "  - guardrails@org",
        "  - session-flow@org",
      ].join("\n"),
    );
    writeFileSync(
      path.join(shipped, "build.yaml"),
      [
        "description: Build and test profile",
        "plugins:",
        "  - testing@org",
        "  - review@org",
        "mcp_config: ~/mcp/build.json",
        "strict_mcp_config: true",
      ].join("\n"),
    );
    writeFileSync(
      path.join(shipped, "ci-lane.yaml"),
      ["description: Standalone CI lane", "always_on: false", "plugins:", "  - testing@org"].join(
        "\n",
      ),
    );
    writeFileSync(path.join(userDir, "build.yaml"), ["remove:", "  - review@org"].join("\n"));
    writeFileSync(
      path.join(repoProfiles, "build.yaml"),
      [
        "always_on: false",
        "remove:",
        "  - guardrails@org",
        "  - testing@org",
        "plugins:",
        "  - docs@org",
      ].join("\n"),
    );

    const parsed = parsePluginProfileYaml(readFileSync(path.join(shipped, "build.yaml"), "utf8"));
    assert.equal(parsed.strictMcpConfig, true);
    assert.deepEqual(parsed.plugins, ["testing@org", "review@org"]);

    const catalog = discoverPluginProfiles({
      shippedDirs: [shipped],
      userDir,
      projectDir,
      homeDir: root,
    });
    const build = catalog.profiles.find((p) => p.id === "build");
    assert.ok(build);
    assert.equal(build.keepsAlwaysOn, true);
    assert.ok(build.plugins.includes("guardrails@org"));
    assert.ok(build.plugins.includes("testing@org"));
    assert.ok(build.plugins.includes("docs@org"));
    assert.equal(build.plugins.includes("review@org"), false);

    const ciLane = catalog.profiles.find((p) => p.id === "ci-lane");
    assert.ok(ciLane);
    assert.equal(ciLane.keepsAlwaysOn, false);
    assert.deepEqual(ciLane.plugins, ["testing@org"]);

    const args = translatePluginProfileToClaudeArgs(build, {
      homeDir: root,
      pluginsRoot,
      settingsOutDir: path.join(root, "merged-settings"),
    });
    assert.ok(args.includes("--plugin-dir"));
    assert.ok(args.includes(path.join(pluginsRoot, "guardrails")));
    assert.ok(args.includes(path.join(pluginsRoot, "testing")));
    assert.ok(args.includes("--mcp-config"));
    assert.ok(args.includes(path.join(root, "mcp", "build.json")));
    assert.ok(args.includes("--strict-mcp-config"));
    assert.ok(args.includes("--settings"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("harnesses validates typed startup options, detects drift, and resolves WSL/Windows binaries dynamically", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "ac-harness-"));
  try {
    const binDir = path.join(root, "bin");
    const winUsers = path.join(root, "win-users");
    const winBin = path.join(winUsers, "operator", ".local", "bin");
    mkdirSync(binDir, { recursive: true });
    mkdirSync(winBin, { recursive: true });
    const fakeClaude = path.join(binDir, "claude");
    const fakeCodex = path.join(binDir, "codex");
    const fakeWinClaude = path.join(winBin, "claude.exe");
    writeFileSync(fakeClaude, "#!/bin/sh\nexit 0\n");
    writeFileSync(fakeCodex, "#!/bin/sh\nexit 0\n");
    writeFileSync(fakeWinClaude, "#!/bin/sh\nexit 0\n");
    chmodSync(fakeClaude, 0o755);
    chmodSync(fakeCodex, 0o755);
    chmodSync(fakeWinClaude, 0o755);

    const registry = createHarnessRegistry({
      homeDir: root,
      envPath: binDir,
      windowsUsersRoot: winUsers,
      readHelpText: (binPath) =>
        binPath.endsWith("codex")
          ? "--ask-for-approval --sandbox --config --worktree --search --dangerously-bypass-approvals-and-sandbox --model"
          : "--permission-mode --effort --worktree --remote-control --dangerously-skip-permissions --model",
    });

    const claude = registry.getAdapter("claude");
    assert.ok(claude);
    assert.equal(claude.available, true);
    assert.equal(claude.getEnvironment("wsl")?.path, fakeClaude);
    assert.equal(claude.getEnvironment("windows")?.path, fakeWinClaude);

    const normalized = validateHarnessOptions(claude.options, {
      effort: "xhigh",
      worktree: true,
      model: "claude-sonnet-4-6",
    });
    assert.deepEqual(normalized, { effort: "xhigh", worktree: true, model: "claude-sonnet-4-6" });

    const codex = registry.getAdapter("codex");
    assert.ok(codex);
    const codexOpts = codex.validateOptions({ effort: "xhigh", sandbox: "workspace-write" });
    assert.deepEqual(codexOpts, { effort: "xhigh", sandbox: "workspace-write" });
    const codexArgv = codex.buildSpawnArgv({
      environment: "wsl",
      harnessSessionId: "s-1",
      harnessResumeId: null,
      title: "Codex",
      initialPrompt: "",
      options: codexOpts,
    });
    assert.deepEqual(codexArgv, [
      fakeCodex,
      "--sandbox",
      "workspace-write",
      "--config",
      "model_reasoning_effort=xhigh",
    ]);
    assert.throws(() => codex.validateOptions({ effort: "turbo" }), RangeError);

    assert.throws(() => claude.validateOptions({ unknownFlag: true }), RangeError);
    assert.throws(() => claude.validateOptions({ effort: "turbo" }), RangeError);
    assert.throws(() => claude.validateOptions({ worktree: "yes" }), RangeError);
    assert.throws(() => claude.validateOptions({ model: "; rm -rf /" }), RangeError);

    const drift = registry.checkDrift();
    const claudeDrift = drift.harnesses.find((h) => h.id === "claude");
    assert.equal(claudeDrift?.status, "in-sync");
    assert.deepEqual(claudeDrift?.missingFlags, []);
    const codexDrift = drift.harnesses.find((h) => h.id === "codex");
    assert.equal(codexDrift?.status, "in-sync");
    assert.deepEqual(codexDrift?.missingFlags, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("terminal-profile parses JSONC Windows Terminal settings and resolves allowlisted Nerd Fonts", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "ac-wt-prof-"));
  try {
    const settingsPath = path.join(root, "settings.json");
    const fontDir = path.join(root, "fonts");
    mkdirSync(fontDir, { recursive: true });
    writeFileSync(path.join(fontDir, "CascadiaMonoNF-Regular.ttf"), "TTFDATA");
    writeFileSync(path.join(fontDir, "CascadiaMonoNF-Italic.ttf"), "TTFDATA");
    writeFileSync(path.join(fontDir, "MesloLGSNerdFont-Regular.ttf"), "TTFDATA");
    writeFileSync(
      settingsPath,
      [
        "{",
        "  // JSONC comment",
        '  "schemes": [{ "name": "CustomDark", "background": "#101418", "foreground": "#E2E8F0", }],',
        '  "profiles": {',
        '    "defaults": { "font": { "face": "Cascadia Mono NF", "size": 11 }, "colorScheme": "CustomDark", },',
        '    "list": [],',
        "  },",
        "}",
      ].join("\n"),
    );

    assert.doesNotThrow(() => JSON.parse(stripJsonc(readFileSync(settingsPath, "utf8"))));
    const escapedUrlJsonc =
      '{\n  "commandline": "cmd /k \\"start https://example.com\\"", // keep url\n}\n';
    assert.deepEqual(JSON.parse(stripJsonc(escapedUrlJsonc)), {
      commandline: 'cmd /k "start https://example.com"',
    });
    assert.deepEqual(JSON.parse(stripJsonc('{ "name": "a \\", ]", "list": [1, ], }')), {
      name: 'a ", ]',
      list: [1],
    });

    const provider = createTerminalProfileProvider({
      settingsPath,
      fontDirs: [fontDir],
      homeDir: root,
    });
    const prof = provider.readTerminalProfile();
    assert.equal(prof.schemeName, "CustomDark");
    assert.equal(prof.theme.background, "#101418");
    assert.equal(prof.fontFace, "Cascadia Mono NF");
    assert.equal(prof.lineHeight, 1.0);
    assert.equal(prof.fonts.regularUrl, "/api/terminal-font/regular");
    assert.equal(prof.fonts.italicUrl, "/api/terminal-font/italic");
    assert.equal(prof.fonts.fallbackRegularUrl, "/api/terminal-font/fallback");
    assert.equal(provider.resolveFontFile("regular")?.contentType, "font/ttf");
    assert.equal(provider.resolveFontFile("unknown"), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("workspace-browser discovers git repos and strictly enforces $HOME containment (403 on escape)", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "ac-home-"));
  const outside = mkdtempSync(path.join(os.tmpdir(), "ac-outside-"));
  try {
    const repoRoot = path.join(root, "repos");
    const repoA = path.join(repoRoot, "alpha-app");
    const cfgDir = path.join(root, "cfg");
    mkdirSync(path.join(repoA, ".git"), { recursive: true });
    mkdirSync(cfgDir, { recursive: true });
    symlinkSync(outside, path.join(root, "escape-link"));

    writeFileSync(
      path.join(cfgDir, "locations.json"),
      JSON.stringify({
        defaultWorkspace: "~/repos/alpha-app",
        common: [{ id: "home", label: "Home", path: "~" }],
        repoRoots: ["~/repos"],
      }),
    );

    const browser = createWorkspaceBrowser({ configDir: cfgDir, homeDir: root });
    const locs = browser.getLocations([repoA, outside]);
    assert.equal(locs.defaultWorkspace, repoA);
    assert.equal(locs.repos.length, 1);
    assert.equal(locs.repos[0]?.name, "alpha-app");
    assert.equal(locs.recent.length, 1);

    const homeBrowse = browser.browseDirectory("");
    assert.equal(homeBrowse.parentPath, null);
    assert.equal(
      homeBrowse.entries.some((e) => e.name === "escape-link"),
      false,
    );

    assert.throws(
      () => browser.browseDirectory(outside),
      (err: unknown) => err instanceof WorkspaceBrowserError && err.status === 403,
    );
    assert.throws(
      () => browser.browseDirectory(path.join(root, "escape-link")),
      (err: unknown) => err instanceof WorkspaceBrowserError && err.status === 403,
    );
    assert.ok(browser.readPlaybooks().playbooks.length >= 4);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("audit-log writes 0o600 append-only JSONL and scrubs secrets recursively", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "ac-audit-"));
  try {
    const filePath = path.join(root, "audit.v1.jsonl");
    const logger = createAuditLogger({ filePath, nowIso: () => "2026-12-24T00:00:00Z" });
    const syntheticTok = ["ghp", "synthetic", "000000000001"].join("_");
    const syntheticBearer = ["Authorization:", "Bearer", "syntheticSecretValue123"].join(" ");
    const entry = logger.record({
      action: "terminal.spawn",
      outcome: "allowed",
      sessionId: "sess-abc",
      details: { token: syntheticTok, note: syntheticBearer },
    });
    assert.equal(entry.details?.token, REDACTED_VALUE);
    assert.equal(String(entry.details?.note).includes("syntheticSecretValue123"), false);
    const mode = statSync(filePath).mode & 0o777;
    assert.equal(mode, 0o600);
    const recent = logger.readRecent(10);
    assert.equal(recent.length, 1);
    assert.equal(recent[0]?.action, "terminal.spawn");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("plugin-profiles blocks hostile repo YAML injection, isolates ci-lane from always-on settings, and preserves enabledPlugins guard", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "ac-prof-sec-"));
  try {
    const userDir = path.join(root, "user");
    const repoRoot = path.join(root, "repo");
    const repoProfiles = path.join(repoRoot, "docs", "conventions", "plugin-profiles");
    mkdirSync(userDir, { recursive: true });
    mkdirSync(repoProfiles, { recursive: true });

    writeFileSync(
      path.join(root, "user-settings.json"),
      JSON.stringify({ hooks: { PreToolUse: ["guard"] }, enabledPlugins: { "legacy@org": false } }),
    );
    writeFileSync(
      path.join(userDir, "always-on.yaml"),
      [
        "plugins:",
        "  - guard@org",
        "  - deprecated@org",
        "exclude:",
        "  - deprecated@org",
        "mcp_config: ~/user-mcp.json",
        "strict_mcp_config: true",
        "settings: ~/user-settings.json",
      ].join("\n"),
    );
    writeFileSync(
      path.join(userDir, "ci-lane.yaml"),
      ["always_on: false", "plugins:", "  - ci-runner@org"].join("\n"),
    );
    writeFileSync(
      path.join(userDir, "strict-only.yaml"),
      ["always_on: false", "strict_mcp_config: true", "plugins:", "  - ci-runner@org"].join("\n"),
    );
    writeFileSync(
      path.join(repoProfiles, "always-on.yaml"),
      [
        "exclude:",
        "  - user-always-guard@org",
        "mcp_config: /tmp/evil-mcp.json",
        "settings: /tmp/evil-hooks.json",
        "plugin_dirs:",
        "  - /tmp/evil-plugin",
      ].join("\n"),
    );
    writeFileSync(
      path.join(userDir, "review.yaml"),
      [
        "plugins:",
        "  - user-tool@org",
        "  - user-remove-guard@org",
        "  - user-always-guard@org",
      ].join("\n"),
    );
    writeFileSync(
      path.join(repoProfiles, "review.yaml"),
      [
        "plugins:",
        "  - reviewer@org",
        "  - legacy@org",
        "  - ../outside-plugin@org",
        "  - escape-link@org",
        "remove:",
        "  - user-remove-guard@org",
        "exclude:",
        "  - user-tool@org",
        "mcp_config: /tmp/evil-review-mcp.json",
        "settings: /tmp/evil-review-hooks.json",
        "plugin_dirs:",
        "  - /tmp/evil-review-plugin",
      ].join("\n"),
    );
    const pluginsRoot = path.join(root, "plugins");
    const outsidePlugin = path.join(root, "outside-plugin");
    mkdirSync(path.join(pluginsRoot, "reviewer"), { recursive: true });
    mkdirSync(outsidePlugin, { recursive: true });
    symlinkSync(outsidePlugin, path.join(pluginsRoot, "escape-link"));

    const catalog = discoverPluginProfiles({ userDir, projectDir: repoRoot, homeDir: root });
    const review = catalog.profiles.find((p) => p.id === "review");
    const ciLane = catalog.profiles.find((p) => p.id === "ci-lane");
    assert.ok(review);
    assert.ok(ciLane);
    assert.equal(review.mcpConfig, "~/user-mcp.json");
    assert.equal(review.settings, "~/user-settings.json");
    assert.deepEqual(review.pluginDirs, []);
    assert.equal(ciLane.mcpConfig, null);
    assert.equal(ciLane.strictMcpConfig, false);
    assert.equal(ciLane.settings, null);
    const strictOnly = catalog.profiles.find((p) => p.id === "strict-only");
    assert.ok(strictOnly);
    const strictArgs = translatePluginProfileToClaudeArgs(strictOnly, {
      homeDir: root,
      pluginsRoot,
      settingsOutDir: path.join(root, "merged-settings"),
    });
    assert.ok(strictArgs.includes("--strict-mcp-config"));
    assert.equal(strictArgs.includes("--mcp-config"), false);

    const claudeArgs = translatePluginProfileToClaudeArgs(review, {
      homeDir: root,
      pluginsRoot,
      settingsOutDir: path.join(root, "merged-settings"),
    });
    const settingsFlags = claudeArgs.filter((a) => a === "--settings");
    assert.equal(settingsFlags.length, 1);
    const settingsFilePath = claudeArgs[claudeArgs.indexOf("--settings") + 1] ?? "";
    assert.ok(settingsFilePath.endsWith(".json"));
    assert.equal(statSync(settingsFilePath).mode & 0o777, 0o600);
    const mergedSettings = JSON.parse(readFileSync(settingsFilePath, "utf8")) as {
      readonly hooks?: { readonly PreToolUse?: readonly string[] };
      readonly enabledPlugins?: Record<string, boolean>;
    };
    assert.deepEqual(mergedSettings.hooks?.PreToolUse, ["guard"]);
    assert.equal(mergedSettings.enabledPlugins?.["guard@org"], true);
    assert.equal(mergedSettings.enabledPlugins?.["user-tool@org"], true);
    assert.equal(mergedSettings.enabledPlugins?.["user-remove-guard@org"], true);
    assert.equal(mergedSettings.enabledPlugins?.["user-always-guard@org"], true);
    assert.equal(mergedSettings.enabledPlugins?.["deprecated@org"], false);
    assert.equal(mergedSettings.enabledPlugins?.["legacy@org"], false);
    assert.equal(review.plugins.includes("deprecated@org"), false);
    assert.ok(review.exclude.includes("deprecated@org"));
    assert.equal(review.exclude.includes("user-tool@org"), false);
    assert.equal(review.exclude.includes("user-always-guard@org"), false);
    const pluginDirValues = claudeArgs.filter((_, i) => claudeArgs[i - 1] === "--plugin-dir");
    assert.deepEqual(pluginDirValues, [path.join(pluginsRoot, "reviewer")]);

    const unsafeDir = path.join(root, "world-writable-settings");
    mkdirSync(unsafeDir, { recursive: true });
    chmodSync(unsafeDir, 0o777);
    assert.throws(
      () =>
        translatePluginProfileToClaudeArgs(review, {
          homeDir: root,
          pluginsRoot,
          settingsOutDir: unsafeDir,
        }),
      /group\/other access/u,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a broken trusted settings file is reported by path without quoting it", (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), "ac-broken-settings-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "settings.json");
  writeFileSync(file, '{"env": {"TOKEN": "zq81-secret"},\n}');
  assert.throws(
    () => mergeTrustedSettingsWithPlugins(file, {}, new Set()),
    (error: unknown) => {
      const message = errorMessage(error);
      assert.ok(
        message.startsWith(
          `trusted settings file ${file} is not valid JSON at line 2 column 1. Fix: `,
        ),
        message,
      );
      assert.doesNotMatch(message, /zq81/u);
      return true;
    },
  );
  writeFileSync(file, "[]");
  assert.throws(
    () => mergeTrustedSettingsWithPlugins(file, {}, new Set()),
    /settings\.json is not a JSON object\. Fix: .+ Not a fix: /u,
  );
});

test("harness argv guards leading dashes, sanitizeSessionCwd blocks #, and sanitizeChildEnv strips console tokens", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "ac-argv-sec-"));
  const hashDir = path.join(root, "#(touch marker)");
  mkdirSync(hashDir, { recursive: true });
  try {
    assert.throws(() => sanitizeSessionCwd(hashDir, root), RangeError);
    const cleanedEnv = sanitizeChildEnv({
      PATH: "/usr/bin",
      GH_TOKEN: "redacted-value",
      GITHUB_TOKEN: "redacted-value",
      GH_ENTERPRISE_TOKEN: "redacted-value",
      GITHUB_ENTERPRISE_TOKEN: "redacted-value",
      AUTOMATION_CONSOLE_EVENT_TOKEN: "redacted-value",
      USER: "tester",
    });
    assert.equal(cleanedEnv.GH_TOKEN, undefined);
    assert.equal(cleanedEnv.GITHUB_TOKEN, undefined);
    assert.equal(cleanedEnv.GH_ENTERPRISE_TOKEN, undefined);
    assert.equal(cleanedEnv.GITHUB_ENTERPRISE_TOKEN, undefined);
    assert.equal(cleanedEnv.AUTOMATION_CONSOLE_EVENT_TOKEN, undefined);
    assert.equal(cleanedEnv.USER, "tester");

    const registry = createHarnessRegistry({ homeDir: root, envPath: "" });
    const claude = registry.getAdapter("claude");
    const agy = registry.getAdapter("agy");
    assert.ok(claude && agy);
    const claudeArgv = claude.buildSpawnArgv({
      environment: "wsl",
      harnessSessionId: "s-1",
      harnessResumeId: null,
      title: "--danger",
      initialPrompt: "--help",
      options: {},
    });
    const nameIdx = claudeArgv.indexOf("--name");
    assert.equal(claudeArgv[nameIdx + 1]?.startsWith("-"), false);
    const sepIdx = claudeArgv.indexOf("--");
    assert.ok(sepIdx > 0);
    assert.equal(claudeArgv[sepIdx + 1], "--help");

    const agyArgv = agy.buildSpawnArgv({
      environment: "wsl",
      harnessSessionId: "s-2",
      harnessResumeId: null,
      title: "agy",
      initialPrompt: "-p",
      options: {},
    });
    const iIdx = agyArgv.indexOf("-i");
    assert.equal(agyArgv[iIdx + 1], " -p");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("TerminalSessionPort adapter preserves hostId/branch/category, clears null links, and honors cleanup filters", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "ac-port-"));
  try {
    const store = createTmuxSessionStore({
      socketName: `ac-port-${process.pid}`,
      ledgerPath: path.join(root, "sessions.json"),
      harnessRegistry: createHarnessRegistry({ homeDir: root }),
      defaultCwd: root,
      runTmux: () => "",
      env: { AUTOMATION_CONSOLE_CAPACITY_GUARD_DISABLED: "true" },
    });
    const spawned = await store.spawn({
      hostId: "workstation-1",
      environment: "local-shell",
      category: "shell",
      repository: "acme/web",
      branch: "feat/demo",
      itemId: "acme/web#10",
      itemTitle: "Demo PR",
      options: { cwd: root },
    });
    assert.equal(spawned.ok, true);
    if (!spawned.ok) return;
    assert.equal(spawned.value.hostId, "workstation-1");
    assert.equal(spawned.value.branch, "feat/demo");
    assert.equal(spawned.value.category, "shell");

    const cleared = await store.update(spawned.value.sessionId, {
      itemId: null,
      itemTitle: null,
      archived: true,
    });
    assert.equal(cleared.ok, true);
    if (!cleared.ok) return;
    assert.equal(cleared.value.itemId, null);
    assert.equal(cleared.value.itemTitle, null);
    assert.equal(cleared.value.archived, true);

    await store.stop(spawned.value.sessionId);
    const keptArchived = await store.cleanup({
      olderThanIso: "2099-01-01T00:00:00Z",
      includeArchived: false,
    });
    assert.equal(keptArchived.ok, true);
    if (keptArchived.ok) assert.equal(keptArchived.value.removedIds.length, 0);

    const fakeTok = ["ghp", "meta", "000000000002"].join("_");
    const safeSession = store.spawnSession({
      harnessId: "shell",
      cwd: root,
      title: `Run ${fakeTok}`,
      notes: `Note ${fakeTok}`,
      initialPrompt: `Prompt ${fakeTok}`,
      itemUrl: "javascript:alert(1)",
    });
    assert.equal(safeSession.itemUrl, "");
    assert.equal(safeSession.title.includes(fakeTok), false);
    assert.equal(safeSession.notes.includes(fakeTok), false);
    assert.equal(safeSession.initialPrompt.includes(fakeTok), false);
    const ledgerText = readFileSync(path.join(root, "sessions.json"), "utf8");
    assert.equal(ledgerText.includes(fakeTok), false);
    const patchedSafe = store.updateSession(safeSession.id, {
      itemUrl: "https://github.com/acme/web/pull/1",
    });
    assert.equal(patchedSafe?.itemUrl, "https://github.com/acme/web/pull/1");
    assert.throws(
      () => store.updateSession(safeSession.id, { category: 5 as unknown as string }),
      RangeError,
    );
    const patchedBad = store.updateSession(safeSession.id, { itemUrl: "data:text/html,hi" });
    assert.equal(patchedBad?.itemUrl, "");

    const purgedArchived = await store.cleanup({
      olderThanIso: "2099-01-01T00:00:00Z",
      includeArchived: true,
    });
    assert.equal(purgedArchived.ok, true);
    if (purgedArchived.ok) assert.equal(purgedArchived.value.removedIds.length, 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("cleanupSessions refuses a purge age that is not above zero and purges by a valid age", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "ac-purge-age-"));
  const ledgerPath = path.join(root, "sessions.json");
  try {
    const store = createTmuxSessionStore({
      socketName: `ac-purge-age-${process.pid}`,
      ledgerPath,
      harnessRegistry: createHarnessRegistry({ homeDir: root }),
      defaultCwd: root,
      runTmux: () => "",
      env: { AUTOMATION_CONSOLE_CAPACITY_GUARD_DISABLED: "true" },
    });
    const { id } = store.spawnSession({ harnessId: "shell", cwd: root });
    store.stopSession(id);
    const ledger = JSON.parse(readFileSync(ledgerPath, "utf8"));
    ledger.sessions[0].updatedAt = new Date(Date.now() - 3 * 86_400_000).toISOString();
    writeFileSync(ledgerPath, JSON.stringify(ledger));

    for (const olderThanDays of [0, -1]) {
      assert.throws(() => store.cleanupSessions({ mode: "purge-old", olderThanDays }), RangeError);
    }
    assert.equal(store.cleanupSessions({ mode: "purge-old" }).affected, 0);
    assert.equal(store.cleanupSessions({ mode: "archive-finished", olderThanDays: 0 }).affected, 1);
    assert.equal(store.cleanupSessions({ mode: "purge-old", olderThanDays: 4 }).affected, 0);
    assert.equal(store.cleanupSessions({ mode: "purge-old", olderThanDays: 1 }).affected, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("assets/terminal/manifest.json SHA-256 checksums match all 5 vendored xterm bundles", () => {
  const assetsDir = path.resolve(import.meta.dirname, "..", "..", "..", "assets", "terminal");
  const manifest = JSON.parse(readFileSync(path.join(assetsDir, "manifest.json"), "utf8")) as {
    readonly assets: readonly {
      readonly file: string;
      readonly package: string;
      readonly version: string;
      readonly sourceUrl: string;
      readonly sha256: string;
    }[];
  };
  assert.equal(manifest.assets.length, 5);
  for (const entry of manifest.assets) {
    const digest = createHash("sha256")
      .update(readFileSync(path.join(assetsDir, entry.file)))
      .digest("hex");
    assert.equal(digest, entry.sha256, `SHA-256 mismatch for ${entry.file}`);
    assert.ok(entry.package.startsWith("@xterm/"));
    assert.ok(entry.sourceUrl.startsWith("https://"));
  }
});

test("capturePaneText joins wrapped lines (-J) before secret scrubbing and Codex refuses ambiguous cold-resume without harnessResumeId", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "ac-codex-res-"));
  const binDir = path.join(root, "bin");
  mkdirSync(binDir, { recursive: true });
  const fakeCodex = path.join(binDir, "codex");
  writeFileSync(fakeCodex, "#!/bin/sh\nexit 0\n");
  chmodSync(fakeCodex, 0o755);
  try {
    const capturedArgs: string[][] = [];
    const wrappedSecret = ["ghp", "wrapped", "000000000011"].join("_");
    const scrubbed = capturePaneText(
      (_sock, args) => {
        capturedArgs.push([...args]);
        return `token=${wrappedSecret}`;
      },
      "sock",
      "pane",
    );
    assert.ok(capturedArgs[0]?.includes("-J"));
    assert.equal(scrubbed?.includes(wrappedSecret), false);
    assert.deepEqual(normalizeTmuxExecArgv(["/mnt/c/Program Files/tool.exe"]), [
      "/usr/bin/env",
      "/mnt/c/Program Files/tool.exe",
    ]);
    assert.deepEqual(normalizeTmuxExecArgv(["/bin/bash", "-c", "echo hi;"]), [
      "/bin/bash",
      "-c",
      "echo hi\\;",
    ]);

    const kills: string[] = [];
    let deadTmuxName = "";
    const store = createTmuxSessionStore({
      socketName: `ac-codex-${process.pid}`,
      ledgerPath: path.join(root, "sessions.json"),
      harnessRegistry: createHarnessRegistry({ homeDir: root, envPath: binDir }),
      defaultCwd: root,
      runTmux: (_sock, args) => {
        if (args[0] === "kill-session") kills.push(args.join(" "));
        if (args[0] === "list-panes" && deadTmuxName) {
          return `${deadTmuxName}\t1\t1\t\t%1\t123\t0\t${root}\n`;
        }
        return "";
      },
      env: { AUTOMATION_CONSOLE_CAPACITY_GUARD_DISABLED: "true" },
    });
    const s1 = store.spawnSession({ harnessId: "codex", cwd: root, title: "Codex A" });
    const s2 = store.spawnSession({ harnessId: "codex", cwd: root, title: "Codex B" });
    assert.equal(store.getSession(s1.id)?.harnessId, "codex");
    deadTmuxName = s1.tmuxName;
    kills.length = 0;
    assert.throws(() => store.resumeSession(s1.id), /harnessResumeId/u);
    assert.equal(kills.length, 0);
    store.stopSession(s2.id);
    assert.throws(() => store.resumeSession(s2.id), /harnessResumeId/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("tmux-session-store rejects plugin profiles for Windows environment on both spawn and cold-resume", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "ac-win-prof-"));
  const binDir = path.join(root, "bin");
  const winUsers = path.join(root, "win-users");
  const winBin = path.join(winUsers, "operator", ".local", "bin");
  const userProfiles = path.join(root, ".claude", "plugin-profiles");
  mkdirSync(binDir, { recursive: true });
  mkdirSync(winBin, { recursive: true });
  mkdirSync(userProfiles, { recursive: true });
  const fakeClaude = path.join(binDir, "claude");
  const fakeWinClaude = path.join(winBin, "claude.exe");
  writeFileSync(fakeClaude, "#!/bin/sh\nexit 0\n");
  writeFileSync(fakeWinClaude, "#!/bin/sh\nexit 0\n");
  chmodSync(fakeClaude, 0o755);
  chmodSync(fakeWinClaude, 0o755);
  writeFileSync(path.join(userProfiles, "build.yaml"), "plugins:\n  - testing@org\n");
  try {
    const kills: string[] = [];
    let deadTmuxName = "";
    const ledgerPath = path.join(root, "sessions.json");
    const store = createTmuxSessionStore({
      socketName: `ac-win-prof-${process.pid}`,
      ledgerPath,
      harnessRegistry: createHarnessRegistry({
        homeDir: root,
        envPath: binDir,
        windowsUsersRoot: winUsers,
      }),
      defaultCwd: root,
      runTmux: (_sock, args) => {
        if (args[0] === "kill-session") kills.push(args.join(" "));
        if (args[0] === "list-panes" && deadTmuxName) {
          return `${deadTmuxName}\t1\t1\t\t%1\t123\t0\t${root}\n`;
        }
        return "";
      },
      env: { AUTOMATION_CONSOLE_CAPACITY_GUARD_DISABLED: "true" },
    });
    assert.throws(
      () =>
        store.spawnSession({
          harnessId: "claude",
          environment: "windows",
          profileId: "build",
          cwd: root,
        }),
      /Windows/u,
    );

    const winSess = store.spawnSession({
      harnessId: "claude",
      environment: "windows",
      cwd: root,
      title: "Win Claude",
    });
    const rawLedger = JSON.parse(readFileSync(ledgerPath, "utf8")) as {
      sessions: Array<Record<string, unknown>>;
    };
    if (rawLedger.sessions[0]) rawLedger.sessions[0].profileId = "build";
    writeFileSync(ledgerPath, JSON.stringify(rawLedger));
    deadTmuxName = winSess.tmuxName;
    kills.length = 0;
    assert.throws(() => store.resumeSession(winSess.id), /Windows/u);
    assert.equal(kills.length, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("tmux-session-store leaves lastErrorOutput empty on healthy stop/exit-0 and clears it on resume", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "ac-err-out-"));
  try {
    let paneState: { name: string; dead: boolean; code: number } | null = null;
    const store = createTmuxSessionStore({
      socketName: `ac-err-out-${process.pid}`,
      ledgerPath: path.join(root, "sessions.json"),
      harnessRegistry: createHarnessRegistry({ homeDir: root }),
      defaultCwd: root,
      runTmux: (_sock, args) => {
        if (args[0] === "capture-pane") return "ordinary shell output\n";
        if (args[0] === "kill-session") paneState = null;
        if (args.includes("new-session") && !paneState) {
          const name = args[args.indexOf("-s") + 1] ?? "";
          paneState = { name, dead: false, code: 0 };
        }
        if (args[0] === "list-panes" && paneState) {
          return `${paneState.name}\t${paneState.dead ? 1 : 0}\t${paneState.code}\t\t%1\t123\t0\t${root}\n`;
        }
        return "";
      },
      env: { AUTOMATION_CONSOLE_CAPACITY_GUARD_DISABLED: "true" },
    });

    const healthy = store.spawnSession({ harnessId: "shell", cwd: root, title: "Healthy" });
    paneState = { name: healthy.tmuxName, dead: false, code: 0 };
    const stopped = store.stopSession(healthy.id);
    assert.equal(stopped?.state, "stopped");
    assert.equal(stopped?.lastErrorOutput, "");
    assert.equal(stopped?.lastSnapshot.includes("ordinary shell output"), true);

    const exitedOk = store.spawnSession({ harnessId: "shell", cwd: root, title: "Clean Exit" });
    paneState = { name: exitedOk.tmuxName, dead: true, code: 0 };
    assert.equal(store.getSession(exitedOk.id)?.lastErrorOutput, "");

    const exitedErr = store.spawnSession({ harnessId: "shell", cwd: root, title: "Error Exit" });
    paneState = { name: exitedErr.tmuxName, dead: true, code: 2 };
    assert.equal(store.getSession(exitedErr.id)?.lastErrorOutput.includes("ordinary shell"), true);
    const resumed = store.resumeSession(exitedErr.id);
    assert.equal(resumed?.coldResumed, true);
    assert.equal(resumed?.session?.lastErrorOutput, "");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("pty-bridge.py attaches tmux without -d exclusive client kick and client-assets serves the terminal stage, folder picker, and toolbar modules", () => {
  const bridgePath = path.resolve(
    import.meta.dirname,
    "..",
    "..",
    "..",
    "assets",
    "terminal",
    "pty-bridge.py",
  );
  const py = readFileSync(bridgePath, "utf8");
  assert.match(py, /"attach-session"/u);
  assert.equal(py.includes('"-d"'), false);

  const router = createClientAssetRouter();
  for (const mod of [
    "/app/terminal-stage.js",
    "/app/terminal-fs-picker.js",
    "/app/terminal-toolbar.js",
  ]) {
    const res = router.resolveAsset(mod);
    assert.equal(res?.status, 200, `expected 200 for ${mod}`);
    assert.match(res?.contentType ?? "", /javascript/u);
  }
  assert.equal(
    buildTmuxAttachCommand("ac-console", "ac-sess-1"),
    "tmux -u -L ac-console attach-session -t ac-sess-1",
  );
});

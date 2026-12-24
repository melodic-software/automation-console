import assert from "node:assert/strict";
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

import { createAuditLogger } from "./audit-log.ts";
import { REDACTED_VALUE } from "./secret-scrub.ts";
import { createHarnessRegistry, validateHarnessOptions } from "./terminal/harnesses.ts";
import {
  discoverPluginProfiles,
  parsePluginProfileYaml,
  translatePluginProfileToClaudeArgs,
} from "./terminal/plugin-profiles.ts";
import { createTerminalProfileProvider, stripJsonc } from "./terminal/terminal-profile.ts";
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
    writeFileSync(
      path.join(repoProfiles, "build.yaml"),
      [
        "always_on: false",
        "remove:",
        "  - guardrails@org",
        "  - review@org",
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

    const args = translatePluginProfileToClaudeArgs(build, { homeDir: root, pluginsRoot });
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
    const fakeWinClaude = path.join(winBin, "claude.exe");
    writeFileSync(fakeClaude, "#!/bin/sh\nexit 0\n");
    writeFileSync(fakeWinClaude, "#!/bin/sh\nexit 0\n");
    chmodSync(fakeClaude, 0o755);
    chmodSync(fakeWinClaude, 0o755);

    const registry = createHarnessRegistry({
      homeDir: root,
      envPath: binDir,
      windowsUsersRoot: winUsers,
      readHelpText: () =>
        "--permission-mode --effort --worktree --remote-control --dangerously-skip-permissions --model",
    });

    const claude = registry.getAdapter("claude");
    assert.ok(claude);
    assert.equal(claude.available, true);
    assert.equal(claude.getEnvironment("wsl")?.path, fakeClaude);
    assert.equal(claude.getEnvironment("windows")?.path, fakeWinClaude);

    const normalized = validateHarnessOptions(claude.options, {
      effort: "high",
      worktree: true,
      model: "claude-sonnet-4-6",
    });
    assert.deepEqual(normalized, {
      effort: "high",
      worktree: true,
      model: "claude-sonnet-4-6",
    });

    assert.throws(() => claude.validateOptions({ unknownFlag: true }), RangeError);
    assert.throws(() => claude.validateOptions({ effort: "turbo" }), RangeError);
    assert.throws(() => claude.validateOptions({ worktree: "yes" }), RangeError);
    assert.throws(() => claude.validateOptions({ model: "; rm -rf /" }), RangeError);

    const drift = registry.checkDrift();
    const claudeDrift = drift.harnesses.find((h) => h.id === "claude");
    assert.equal(claudeDrift?.status, "in-sync");
    assert.deepEqual(claudeDrift?.missingFlags, []);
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
      details: {
        token: syntheticTok,
        note: syntheticBearer,
      },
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

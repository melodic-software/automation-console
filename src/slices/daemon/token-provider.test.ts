import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { loadMonitorConfig, parseTokenCommand, resolveGitHubToken, scrubToken } from "./index.ts";

test("resolveGitHubToken honors GH_TOKEN and gh-token-exec seam, and scrubToken redacts secrets", () => {
  const fromEnv = resolveGitHubToken({
    env: { GH_TOKEN: "ghp_secret999999999999999999" },
  });
  assert.equal(fromEnv.source, "env");
  assert.equal(
    scrubToken("failed with ghp_secret999999999999999999", fromEnv.token),
    "failed with [REDACTED]",
  );

  const fromSeam = resolveGitHubToken({
    env: {},
    execFile: () => "ghs_seamtoken1234567890\n",
  });
  assert.equal(fromSeam.source, "gh-token-exec");
  assert.equal(fromSeam.token, "ghs_seamtoken1234567890");
});

test("resolveGitHubToken enforces --token-cmd failure, gh-token-exec policy refusal, ENOENT/opt-in gh fallback, and config-file tokenCmd rejection", () => {
  assert.deepEqual(parseTokenCommand('gh auth "token"'), ["gh", "auth", "token"]);
  assert.deepEqual(parseTokenCommand(`vault "" --field='' a""b  `), [
    "vault",
    "",
    "--field=",
    "ab",
  ]);
  assert.throws(() => parseTokenCommand('gh "unterminated'), RangeError);

  const cmdToken = ["ghs", "fromcmdtoken1234567890"].join("_");
  const fromCmd = resolveGitHubToken({
    env: {},
    tokenCmd: "custom-vault read github-token",
    execFile: (file, args) => {
      assert.equal(file, "custom-vault");
      assert.deepEqual(args, ["read", "github-token"]);
      return `${cmdToken}\n`;
    },
  });
  assert.equal(fromCmd.source, "token-cmd");
  assert.equal(fromCmd.token, cmdToken);

  const envFallbackToken = ["ghp", "shouldnotuse9999999999"].join("_");
  const cmdFailed = resolveGitHubToken({
    env: { GH_TOKEN: envFallbackToken },
    tokenCmd: "custom-vault read github-token",
    execFile: () => {
      throw new Error("vault exit 1");
    },
  });
  assert.equal(cmdFailed.source, "token-cmd-failed");
  assert.equal(cmdFailed.token, null);

  let ghCalledOnPolicyRefusal = false;
  const refusedByBroker = resolveGitHubToken({
    env: {},
    execFile: (file) => {
      if (file === "gh-token-exec") return "";
      ghCalledOnPolicyRefusal = true;
      return ["gho", "unexpected9999999999"].join("_");
    },
  });
  assert.equal(ghCalledOnPolicyRefusal, false);
  assert.equal(refusedByBroker.source, "unauthenticated");
  assert.equal(refusedByBroker.token, null);

  const cliToken = ["gho", "directcli1234567890"].join("_");
  const fromGhOptIn = resolveGitHubToken({
    env: { AUTOMATION_CONSOLE_ALLOW_GH_AUTH_FALLBACK: "1" },
    execFile: (file, args) => {
      if (file === "gh-token-exec") return "";
      assert.equal(file, "gh");
      assert.deepEqual(args, ["auth", "token"]);
      return `${cliToken}\n`;
    },
  });
  assert.equal(fromGhOptIn.source, "gh-auth-token");
  assert.equal(fromGhOptIn.token, cliToken);

  const fromGhFallback = resolveGitHubToken({
    env: {},
    execFile: (file, args) => {
      if (file === "gh-token-exec") {
        const err = new Error("spawn gh-token-exec ENOENT");
        Object.assign(err, { code: "ENOENT" });
        throw err;
      }
      assert.equal(file, "gh");
      assert.deepEqual(args, ["auth", "token"]);
      return `${cliToken}\n`;
    },
  });
  assert.equal(fromGhFallback.source, "gh-auth-token");
  assert.equal(fromGhFallback.token, cliToken);

  const fromEmptyGhFallback = resolveGitHubToken({
    env: { GH_TOKEN: "   ", GITHUB_TOKEN: "ghp_fallbackToken123" },
    execFile: () => {
      throw new Error("should not invoke fallback command");
    },
  });
  assert.equal(fromEmptyGhFallback.source, "env");
  assert.equal(fromEmptyGhFallback.token, "ghp_fallbackToken123");

  const dir = mkdtempSync(path.join(os.tmpdir(), "automation-console-cfg-"));
  try {
    const badCfgPath = path.join(dir, "monitor.json");
    writeFileSync(badCfgPath, JSON.stringify({ org: "acme", tokenCmd: "echo nope" }));
    assert.throws(
      () => loadMonitorConfig(badCfgPath),
      /tokenCmd is not allowed in monitor config files.+monitor\.json.+ Fix: .+ Not a fix: /u,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("resolveGitHubToken limits non-GitHub hosts to --token-cmd and GH_ENTERPRISE_TOKEN", () => {
  const host = "git.internal.example";
  const githubOnly = { GH_TOKEN: "github-tok", GITHUB_TOKEN: "github-tok" };
  const rejectExec = () => {
    throw new Error("must not run a github.com credential helper");
  };

  assert.throws(
    () => resolveGitHubToken({ host, env: githubOnly, execFile: rejectExec }),
    /No token configured for GitHub host "git\.internal\.example"/u,
  );
  assert.throws(
    () => resolveGitHubToken({ host: "github.com.evil.example", env: githubOnly }),
    /github\.com\.evil\.example/u,
  );
  assert.throws(
    () => resolveGitHubToken({ host: "evilghe.com", env: githubOnly }),
    /evilghe\.com/u,
  );

  const env = { ...githubOnly, GH_ENTERPRISE_TOKEN: "enterprise-tok" };
  assert.deepEqual(resolveGitHubToken({ host, env, execFile: rejectExec }), {
    token: "enterprise-tok",
    source: "enterprise-env",
  });
  assert.deepEqual(
    resolveGitHubToken({ host, env, tokenCmd: "vault read", execFile: () => "cmd-tok\n" }),
    { token: "cmd-tok", source: "token-cmd" },
  );
  assert.throws(
    () => resolveGitHubToken({ host, env, tokenCmd: "vault read", execFile: () => "" }),
    /--token-cmd returned no token for GitHub host "git\.internal\.example"/u,
  );

  for (const githubHost of ["github.com", "acme.ghe.com"]) {
    assert.equal(resolveGitHubToken({ host: githubHost, env }).token, "github-tok");
  }
});

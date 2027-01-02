import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { type TestContext, test } from "node:test";

const ROOT = path.resolve(import.meta.dirname, "..");
const LINUX_ONLY = { skip: process.platform !== "linux" && "the scripts support Linux only" };
const FAKE_SETUP = `printf '%s|' "$MISE_ENV" "$@" >"$CALL_FILE"
echo "$TOOLS"
echo "$TOOLS/second"
exit "\${EXIT_CODE:-0}"
`;

function makeCheckout(t: TestContext, setup?: string) {
  const root = mkdtempSync(path.join(os.tmpdir(), "setup scripts-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const scripts = path.join(root, "scripts");
  const tools = path.join(root, "tools");
  for (const folder of [scripts, tools]) mkdirSync(folder);
  for (const name of readdirSync(path.join(ROOT, "scripts"))) {
    if (/^setup.*\.sh$/u.test(name)) {
      copyFileSync(path.join(ROOT, "scripts", name), path.join(scripts, name));
    }
  }
  if (setup) writeFileSync(path.join(scripts, "setup.sh"), setup);
  writeFileSync(path.join(tools, "declared-tool"), "#!/bin/sh\necho declared\n", { mode: 0o755 });
  const callFile = path.join(root, "call");
  const outputFile = path.join(root, "output");
  return {
    root,
    tools,
    outputFile,
    call: () => (existsSync(callFile) ? readFileSync(callFile, "utf8") : undefined),
    run: (command: string, env: Record<string, string>) =>
      spawnSync("bash", ["-c", command], {
        cwd: root,
        encoding: "utf8",
        env: { PATH: process.env.PATH, HOME: root, TOOLS: tools, CALL_FILE: callFile, ...env },
      }),
  };
}

function sessionStartCommand(): string {
  const settings = JSON.parse(readFileSync(path.join(ROOT, ".claude/settings.json"), "utf8"));
  return settings.hooks.SessionStart[0].hooks[0].command;
}

test("mise finds no declaration on the computer of a person", () => {
  const names = readdirSync(ROOT).filter((name) => /^\.?mise|^\.tool-versions$/u.test(name));
  assert.deepEqual(names.toSorted(), ["mise.cloud.lock", "mise.cloud.toml"]);
  assert.equal(existsSync(path.join(ROOT, ".config/mise")), false);
});

test("the Claude Code hook does nothing on the computer of a person", LINUX_ONLY, (t) => {
  for (const remote of [{}, { CLAUDE_CODE_REMOTE: "false" }]) {
    const checkout = makeCheckout(t, FAKE_SETUP);
    const { status, stdout, stderr } = checkout.run(sessionStartCommand(), {
      CLAUDE_PROJECT_DIR: checkout.root,
      CLAUDE_ENV_FILE: checkout.outputFile,
      ...remote,
    });
    assert.deepEqual({ status, stdout, stderr }, { status: 0, stdout: "", stderr: "" });
    assert.equal(checkout.call(), undefined);
    assert.equal(existsSync(checkout.outputFile), false);
  }
});

test("the Claude Code hook puts the tools on the PATH of a cloud session", LINUX_ONLY, (t) => {
  const checkout = makeCheckout(t, FAKE_SETUP);
  writeFileSync(checkout.outputFile, "export KEPT=kept\n");
  const { status, stdout, stderr } = checkout.run(sessionStartCommand(), {
    CLAUDE_PROJECT_DIR: checkout.root,
    CLAUDE_ENV_FILE: checkout.outputFile,
    CLAUDE_CODE_REMOTE: "true",
  });
  assert.equal(status, 0, stderr);
  assert.equal(stdout, "");
  assert.equal(checkout.call(), "cloud|");
  const shell = checkout.run(`. "${checkout.outputFile}"; declared-tool; echo "$KEPT"; ls /`, {});
  assert.equal(shell.status, 0, shell.stderr);
  assert.match(shell.stdout, /^declared\nkept\n/u);
});

test(
  "the GitHub Actions setup installs only the tools and adds them to GITHUB_PATH",
  LINUX_ONLY,
  (t) => {
    const { setup } = JSON.parse(readFileSync(path.join(ROOT, "automation.json"), "utf8"));
    const checkout = makeCheckout(t, FAKE_SETUP);
    const { status, stderr } = checkout.run(setup.preSandboxCommand, {
      GITHUB_PATH: checkout.outputFile,
    });
    assert.equal(status, 0, stderr);
    assert.equal(checkout.call(), "cloud|--only|tools|");
    assert.equal(
      readFileSync(checkout.outputFile, "utf8"),
      `${checkout.tools}\n${checkout.tools}/second\n`,
    );
  },
);

test("a failed setup fails the hook and leaves the environment file alone", LINUX_ONLY, (t) => {
  const checkout = makeCheckout(t, FAKE_SETUP);
  const { status } = checkout.run(sessionStartCommand(), {
    CLAUDE_PROJECT_DIR: checkout.root,
    CLAUDE_ENV_FILE: checkout.outputFile,
    CLAUDE_CODE_REMOTE: "true",
    EXIT_CODE: "3",
  });
  assert.equal(status, 3);
  assert.equal(existsSync(checkout.outputFile), false);
});

test("a mise with another checksum is deleted and never runs", LINUX_ONLY, (t) => {
  const checkout = makeCheckout(t);
  writeFileSync(
    path.join(checkout.tools, "curl"),
    `#!/usr/bin/env bash
while [[ "$1" != --output ]]; do shift; done
printf '#!/bin/sh\\necho ran >"%s"\\n' "$CALL_FILE" >"$2"
`,
    { mode: 0o755 },
  );
  const { status, stdout, stderr } = checkout.run("bash scripts/setup.sh", {
    PATH: `${checkout.tools}:${process.env.PATH}`,
  });
  assert.equal(status, 1);
  assert.equal(stdout, "");
  assert.match(stderr, /FAILED/u);
  assert.equal(checkout.call(), undefined);
  const entries = readdirSync(path.join(checkout.root, ".cache"), {
    recursive: true,
    withFileTypes: true,
  });
  assert.deepEqual(
    entries.filter((entry) => entry.isFile()),
    [],
  );
});

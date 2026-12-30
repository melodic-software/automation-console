import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { type TestContext, test } from "node:test";

import automation from "../automation.json" with { type: "json" };
import pkg from "../package.json" with { type: "json" };
import manifest from "../shared-files.json" with { type: "json" };

const ROOT = path.resolve(import.meta.dirname, "..");
const FETCH = "shared-files.mjs";
const VERSION = "--version";
const CAUSE = "the fetch says why";
const FAILURE = `${CAUSE}\nCould not fetch shared files. Run "node ${FETCH}" from the repository root.\n`;
const FAIL_FETCH = `console.error("${CAUSE}"); process.exit(1)`;

function standaloneConsole(t: TestContext) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "automation-console-zero-install-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const checkout = path.join(dir, "console");
  for (const file of ["package.json", "shared-files.json", "bin", "src"]) {
    cpSync(path.join(ROOT, file), path.join(checkout, file), { recursive: true });
  }
  const bin = path.join(checkout, pkg.bin["automation-console"]);
  const fetcher = path.join(checkout, FETCH);
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [bin, ...args], {
      cwd: dir,
      encoding: "utf8",
      env: { PATH: "", SOURCE: ROOT },
    });
  return { dir, checkout, fetcher, run };
}

test("the CLI fetches missing files from its own root once before loading the console without node_modules", (t) => {
  const { dir, checkout, fetcher, run } = standaloneConsole(t);
  writeFileSync(
    fetcher,
    `
    import { cpSync } from "node:fs";
    import { join } from "node:path";
    import manifest from "./shared-files.json" with { type: "json" };
    for (const { to } of manifest.homes) {
      cpSync(join(process.env.SOURCE, to), to, { recursive: true });
    }
    console.log("fetch output");
  `,
  );

  const first = run(VERSION);
  assert.equal(first.status, 0, first.stderr);
  assert.equal(first.stdout.trim(), pkg.version);
  for (const { to } of manifest.homes) assert.ok(existsSync(path.join(checkout, to)), to);

  writeFileSync(fetcher, FAIL_FETCH);
  const snapshot = path.join(dir, "snapshot.json");
  writeFileSync(
    snapshot,
    JSON.stringify([
      { owner: "org", repo: "standalone", observedAt: "2026-12-16T00:00:00Z", prs: [] },
    ]),
  );
  const second = run("status", "--snapshot", snapshot, "--json");
  assert.equal(second.status, 0, second.stderr);
  const payload = JSON.parse(second.stdout);
  assert.equal(payload.kind, "status");
  assert.equal(payload.summary.repoCount, 1);
});

test("a cloud agent gets the shared files before its sandbox closes the network", (t) => {
  const { checkout, fetcher } = standaloneConsole(t);
  writeFileSync(fetcher, 'console.log("fetch output");');
  const [launcher = "", ...args] = automation.setup.preSandboxCommand.split(" ");
  const setup = spawnSync(launcher, args, { cwd: checkout, encoding: "utf8" });
  assert.equal(setup.stdout, "fetch output\n", setup.stderr);
});

test("a failed first fetch shows its cause and one repair command before importing src", (t) => {
  const { checkout, fetcher, run } = standaloneConsole(t);
  rmSync(path.join(checkout, "src"), { recursive: true });
  writeFileSync(fetcher, FAIL_FETCH);
  const result = run(VERSION);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, FAILURE);
});

const STALE_COPIES: Record<string, (checkout: string) => void> = {
  "a missing module inside an existing shared directory": (checkout) => {
    rmSync(path.join(checkout, pkg.imports["#automation-config/configuration"]));
  },
  "a newly recorded commit": (checkout) => {
    const homes = manifest.homes.map((home) => ({ ...home, commit: "newer" }));
    writeFileSync(path.join(checkout, "shared-files.json"), JSON.stringify({ ...manifest, homes }));
  },
};

for (const [cause, makeStale] of Object.entries(STALE_COPIES)) {
  test(`${cause} triggers the fetch`, (t) => {
    const { checkout, fetcher, run } = standaloneConsole(t);
    for (const { to } of manifest.homes) {
      cpSync(path.join(ROOT, to), path.join(checkout, to), { recursive: true });
    }
    makeStale(checkout);
    writeFileSync(fetcher, FAIL_FETCH);
    const result = run(VERSION);
    assert.equal(result.status, 1);
    assert.equal(result.stderr, FAILURE);
  });
}

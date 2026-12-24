import assert from "node:assert/strict";
import { execFileSync, execSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { requireDemoFile } from "./cli-demo.ts";
import { errorMessage } from "./shared/guards.ts";

function reportedFix(file: string): string {
  try {
    requireDemoFile(file, "telemetry");
  } catch (error) {
    return (
      /Fix: .+ with: (?<command>git .+)\. Not a fix: /u.exec(errorMessage(error))?.groups
        ?.command ?? ""
    );
  }
  return "";
}

test("the command that a missing demo file prints restores the file", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "ac demo file-"));
  const git = (...args: readonly string[]) => execFileSync("git", ["-C", root, ...args]);
  try {
    const folder = path.join(root, "fixtures");
    const file = path.join(folder, "demo-telemetry.jsonl");
    mkdirSync(folder);
    writeFileSync(file, "{}\n");
    git("init", "-q");
    git("add", "fixtures");
    const identity = ["-c", "user.name=Test", "-c", "user.email=test@example.invalid"];
    git(...identity, "-c", "commit.gpgsign=false", "commit", "-q", "-m", "init");

    const removals = {
      "deleted file": () => rmSync(file),
      "deleted folder": () => rmSync(folder, { recursive: true }),
      "staged deletion": () => git("rm", "-q", "fixtures/demo-telemetry.jsonl"),
    };
    for (const [name, remove] of Object.entries(removals)) {
      remove();
      const command = reportedFix(file);
      assert.notEqual(command, "", name);
      execSync(command, { stdio: "pipe" });
      assert.equal(readFileSync(file, "utf8"), "{}\n", name);
      assert.equal(git("status", "--porcelain").toString(), "", name);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

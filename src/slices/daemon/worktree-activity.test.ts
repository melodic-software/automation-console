import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { resolveWorktreeActivityMs } from "./worktree-activity.ts";

test("resolveWorktreeActivityMs returns max across git commit, relative --git-path metadata, and fallback directory mtime", () => {
  const baseMs = Date.parse("2026-12-20T12:00:00Z");
  const oldMs = baseMs - 20 * 86_400_000;
  const recentCommitMs = baseMs - 2 * 86_400_000;
  const recentDirMs = baseMs - 86_400_000;

  const commitWins = resolveWorktreeActivityMs(
    "/fake/wt",
    (_cwd, args) => {
      if (args[0] === "log") return `${Math.floor(recentCommitMs / 1000)}\n`;
      throw new Error("no git-path");
    },
    () => oldMs,
    () => false,
  );
  assert.equal(commitWins, recentCommitMs);

  const dirWins = resolveWorktreeActivityMs(
    "/fake/wt",
    (_cwd, args) => {
      if (args[0] === "log") return `${Math.floor(oldMs / 1000)}\n`;
      throw new Error("no git-path");
    },
    () => recentDirMs,
    () => false,
  );
  assert.equal(dirWins, recentDirMs);

  const gitFailsFallback = resolveWorktreeActivityMs(
    "/fake/wt",
    () => {
      throw new Error("git unavailable");
    },
    () => recentDirMs,
    () => false,
  );
  assert.equal(gitFailsFallback, recentDirMs);

  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "ac-wt-activity-"));
  try {
    const gitMetaDir = path.join(tmpDir, ".git");
    mkdirSync(gitMetaDir, { recursive: true });
    const indexPath = path.join(gitMetaDir, "index");
    writeFileSync(indexPath, "idx", "utf8");
    const indexTimeSec = Math.floor((baseMs - 3_600_000) / 1000);
    utimesSync(indexPath, indexTimeSec, indexTimeSec);

    let pathLookups = 0;
    const resolved = resolveWorktreeActivityMs(
      tmpDir,
      (_cwd, args) => {
        if (args[0] === "log") return `${Math.floor(oldMs / 1000)}\n`;
        assert.deepEqual(args, ["rev-parse", "--git-path", "index", "--git-path", "HEAD"]);
        pathLookups += 1;
        return ".git/index\n.git/HEAD\n";
      },
      () => oldMs,
    );
    assert.equal(pathLookups, 0, "direct .git directory read must avoid git rev-parse fork");
    assert.ok(resolved !== null);
    assert.ok(Math.abs(resolved - indexTimeSec * 1000) < 2000);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("resolveWorktreeActivityMs reads linked .git gitdir pointer directly without spawning rev-parse and falls back when .git is absent", () => {
  const baseMs = Date.parse("2026-12-20T12:00:00Z");
  const oldMs = baseMs - 20 * 86_400_000;
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "ac-wt-pointer-"));
  try {
    const mainGitWorktreeDir = path.join(tmpDir, "repo", ".git", "worktrees", "wt-1");
    const linkedWorktreeDir = path.join(tmpDir, "wt-1");
    mkdirSync(mainGitWorktreeDir, { recursive: true });
    mkdirSync(linkedWorktreeDir, { recursive: true });
    writeFileSync(path.join(linkedWorktreeDir, ".git"), `gitdir: ${mainGitWorktreeDir}\n`, "utf8");
    const headPath = path.join(mainGitWorktreeDir, "HEAD");
    writeFileSync(headPath, "ref: refs/heads/feat\n", "utf8");
    const headTimeSec = Math.floor((baseMs - 1_800_000) / 1000);
    utimesSync(headPath, headTimeSec, headTimeSec);

    let revParseCalls = 0;
    const fromPointer = resolveWorktreeActivityMs(
      linkedWorktreeDir,
      (_cwd, args) => {
        if (args[0] === "log") return `${Math.floor(oldMs / 1000)}\n`;
        revParseCalls += 1;
        return "";
      },
      () => oldMs,
    );
    assert.equal(revParseCalls, 0);
    assert.ok(fromPointer !== null);
    assert.ok(Math.abs(fromPointer - headTimeSec * 1000) < 2000);

    const noDotGitDir = path.join(tmpDir, "no-dot-git");
    mkdirSync(noDotGitDir, { recursive: true });
    const fallbackResolved = resolveWorktreeActivityMs(
      noDotGitDir,
      (_cwd, args) => {
        if (args[0] === "log") return `${Math.floor(oldMs / 1000)}\n`;
        revParseCalls += 1;
        return `${headPath}\n`;
      },
      () => oldMs,
    );
    assert.equal(revParseCalls, 1);
    assert.ok(fallbackResolved !== null);
    assert.ok(Math.abs(fallbackResolved - headTimeSec * 1000) < 2000);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

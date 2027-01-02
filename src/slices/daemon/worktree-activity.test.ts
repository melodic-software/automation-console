import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { readWorktreeActivity } from "./worktree-activity.ts";

const worktreeAt = (worktreePath: string) => ({
  path: worktreePath,
  headSha: "a".repeat(40),
  branch: "main",
});

test("readWorktreeActivity returns max across git commit, relative --git-path metadata, and fallback directory mtime", () => {
  const baseMs = Date.parse("2026-12-20T12:00:00Z");
  const oldMs = baseMs - 20 * 86_400_000;
  const recentCommitMs = baseMs - 2 * 86_400_000;
  const recentDirMs = baseMs - 86_400_000;

  const commitWins = readWorktreeActivity(
    worktreeAt("/fake/wt"),
    (_cwd, args) => {
      if (args[0] === "log") return `${Math.floor(recentCommitMs / 1000)}\n`;
      throw new Error("no git-path");
    },
    () => oldMs,
    () => false,
  );
  assert.equal(commitWins.latestMs, recentCommitMs);

  const dirWins = readWorktreeActivity(
    worktreeAt("/fake/wt"),
    (_cwd, args) => {
      if (args[0] === "log") return `${Math.floor(oldMs / 1000)}\n`;
      throw new Error("no git-path");
    },
    () => recentDirMs,
    () => false,
  );
  assert.equal(dirWins.latestMs, recentDirMs);

  const gitFailsFallback = readWorktreeActivity(
    worktreeAt("/fake/wt"),
    () => {
      throw new Error("git unavailable");
    },
    () => recentDirMs,
    () => false,
  );
  assert.equal(gitFailsFallback.latestMs, recentDirMs);

  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "ac-wt-activity-"));
  try {
    const gitMetaDir = path.join(tmpDir, ".git");
    mkdirSync(gitMetaDir, { recursive: true });
    const indexPath = path.join(gitMetaDir, "index");
    writeFileSync(indexPath, "idx", "utf8");
    const indexTimeSec = Math.floor((baseMs - 3_600_000) / 1000);
    utimesSync(indexPath, indexTimeSec, indexTimeSec);

    let pathLookups = 0;
    const { latestMs: resolved } = readWorktreeActivity(
      worktreeAt(tmpDir),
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

test("readWorktreeActivity reads linked .git gitdir pointer directly without spawning rev-parse and falls back when .git is absent", () => {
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
    const { latestMs: fromPointer } = readWorktreeActivity(
      worktreeAt(linkedWorktreeDir),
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
    const { latestMs: fallbackResolved } = readWorktreeActivity(
      worktreeAt(noDotGitDir),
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

test("readWorktreeActivity explains a failed Git read and a failed file read, and keeps what it could read", () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "ac-wt-unread-"));
  try {
    const gitDir = path.join(tmpDir, ".git");
    mkdirSync(gitDir);
    const headPath = path.join(gitDir, "HEAD");
    writeFileSync(headPath, "ref: refs/heads/main\n", "utf8");
    const headTimeSec = Date.parse("2026-12-20T12:00:00Z") / 1000;
    utimesSync(headPath, headTimeSec, headTimeSec);
    const read = (runGit: () => string) =>
      readWorktreeActivity(worktreeAt(tmpDir), runGit, () => null);

    const indexMissing = read(() => "0\n");
    assert.equal(indexMissing.latestMs, headTimeSec * 1000);
    assert.deepEqual(indexMissing.unreadReasons, []);

    symlinkSync("index", path.join(gitDir, "index"));
    const indexUnreadable = read(() => "0\n");
    assert.equal(indexUnreadable.latestMs, headTimeSec * 1000);
    assert.equal(indexUnreadable.unreadReasons.length, 1);
    assert.match(
      indexUnreadable.unreadReasons[0] ?? "",
      /^last activity not fully read: ELOOP: .+index/u,
    );

    rmSync(path.join(gitDir, "index"));
    const logFailed = read(() => {
      throw new Error("bad object HEAD");
    });
    assert.equal(logFailed.latestMs, headTimeSec * 1000);
    assert.deepEqual(logFailed.unreadReasons, ["last activity not fully read: bad object HEAD"]);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("readWorktreeActivity accepts a missing file from git rev-parse and explains a failed rev-parse", () => {
  const read = (revParse: () => string) =>
    readWorktreeActivity(
      worktreeAt("/fake/wt"),
      (_cwd, args) => (args[0] === "log" ? "1700000000\n" : revParse()),
      () => null,
      () => false,
    );
  assert.deepEqual(
    read(() => ".git/index\n.git/HEAD\n"),
    { latestMs: 1_700_000_000_000, unreadReasons: [] },
  );
  assert.deepEqual(
    read(() => {
      throw new Error("not a git repository");
    }),
    {
      latestMs: 1_700_000_000_000,
      unreadReasons: ["last activity not fully read: not a git repository"],
    },
  );
});

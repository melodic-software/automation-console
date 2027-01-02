import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { test } from "node:test";

import { auditWorktrees, parseWorktreeListPorcelain, renderWorktreeAuditOutput } from "./index.ts";

test("parseWorktreeListPorcelain parses main, feature, detached, locked, and prunable entries", () => {
  const sample = [
    "worktree /tmp/repo",
    "HEAD 0123456789abcdef0123456789abcdef01234567",
    "branch refs/heads/main",
    "",
    "worktree /tmp/wt-feature",
    "HEAD 1111111122222222333333334444444455555555",
    "branch refs/heads/feat/x",
    "",
    "worktree /tmp/wt-locked",
    "HEAD fedcba9876543210fedcba9876543210fedcba98",
    "detached",
    "locked",
    "",
    "worktree /tmp/wt-gone",
    "HEAD aaaaaaaabbbbbbbbccccccccddddddddeeeeeeee",
    "branch refs/heads/stale-branch",
    "prunable gitdir file points to non-existent location",
    "",
  ].join("\n");
  const parsed = parseWorktreeListPorcelain(sample);
  assert.equal(parsed.length, 4);
  assert.equal(parsed[0]?.branch, "main");
  assert.equal(parsed[1]?.branch, "feat/x");
  assert.equal(parsed[2]?.detached, true);
  assert.equal(parsed[2]?.locked, true);
  assert.equal(parsed[3]?.branch, "stale-branch");
  assert.equal(parsed[3]?.prunable, true);
});

test("auditWorktrees operates strictly read-only on real git repository and worktrees", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "wt-audit-"));
  try {
    const repoDir = path.join(root, "repo");
    const wtDir = path.join(root, "wt-dirty");
    execFileSync("git", ["init", "-q", "-b", "main", repoDir]);
    execFileSync("git", ["-C", repoDir, "config", "user.name", "Test"]);
    execFileSync("git", ["-C", repoDir, "config", "user.email", "test@example.invalid"]);
    execFileSync("git", ["-C", repoDir, "config", "commit.gpgsign", "false"]);
    writeFileSync(path.join(repoDir, "README.md"), "hello\n");
    execFileSync("git", ["-C", repoDir, "add", "README.md"]);
    execFileSync("git", ["-C", repoDir, "commit", "-q", "-m", "init"]);
    execFileSync("git", ["-C", repoDir, "worktree", "add", "-q", "-b", "feat/dirty", wtDir]);
    writeFileSync(path.join(wtDir, "untracked.txt"), "dirty\n");
    writeFileSync(path.join(repoDir, ".git", "index.lock"), "held-by-peer\n");
    const indexMtimeBefore = statSync(path.join(repoDir, ".git", "index")).mtimeMs;

    const report = auditWorktrees({ repoDir, staleDays: 7, observedAt: "2026-12-03T12:00:00Z" });
    assert.equal(report.readOnly, true);
    assert.equal(readFileSync(path.join(repoDir, ".git", "index.lock"), "utf8"), "held-by-peer\n");
    assert.equal(statSync(path.join(repoDir, ".git", "index")).mtimeMs, indexMtimeBefore);
    assert.equal(report.totalWorktrees, 2);
    assert.equal(report.dirtyCount, 1);
    const dirtyEntry = report.entries.find(
      (e) => realpathSync.native(e.path) === realpathSync.native(wtDir),
    );
    assert.ok(dirtyEntry !== undefined);
    assert.equal(dirtyEntry.dirty, true);
    assert.equal(dirtyEntry.branch, "feat/dirty");

    const json = JSON.parse(renderWorktreeAuditOutput(report, { ndjson: true })) as {
      readonly readOnly: boolean;
      readonly kind: string;
    };
    assert.equal(json.readOnly, true);
    assert.equal(json.kind, "worktree-audit");

    const pretty = renderWorktreeAuditOutput(report, { pretty: true });
    assert.match(pretty, /Read-Only Worktree Audit/u);
    assert.match(pretty, /feat\/dirty/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("auditWorktrees uses git commit/index activity rather than stale root directory mtime", () => {
  const nowMs = Date.parse("2026-12-20T12:00:00Z");
  const thirtyDaysAgoMs = nowMs - 30 * 86_400_000;
  const oneDayAgoSec = Math.floor((nowMs - 86_400_000) / 1000);
  const auditFake = (fake: {
    readonly worktree: string;
    readonly status: string;
    readonly commitSec: number;
    readonly dirMtimeMs: number;
  }) =>
    auditWorktrees({
      repoDir: "/tmp/fake-repo",
      staleDays: 7,
      nowMs,
      getMtimeMs: () => fake.dirMtimeMs,
      runGit: (_cwd, args) => {
        if (args[0] === "worktree") return fake.worktree;
        if (args[0] === "status") return fake.status;
        if (args[0] === "log") return `${fake.commitSec}\n`;
        throw new Error("not found");
      },
    });
  const report = auditFake({
    worktree:
      "worktree /tmp/fake-wt\nHEAD aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\nbranch refs/heads/feat/active\n\n",
    status: "",
    commitSec: oneDayAgoSec,
    dirMtimeMs: thirtyDaysAgoMs,
  });
  assert.equal(report.totalWorktrees, 1);
  assert.equal(report.staleCount, 0);
  assert.equal(report.entries[0]?.stale, false);

  const thirtyDaysAgoSec = Math.floor(thirtyDaysAgoMs / 1000);
  const oneDayAgoMs = nowMs - 86_400_000;
  const recentDirReport = auditFake({
    worktree:
      "worktree /tmp/fake-wt-dirty\nHEAD bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\nbranch refs/heads/feat/wip\n\n",
    status: " M README.md\n",
    commitSec: thirtyDaysAgoSec,
    dirMtimeMs: oneDayAgoMs,
  });
  assert.equal(recentDirReport.staleCount, 0);
  assert.equal(recentDirReport.entries[0]?.stale, false);

  const cleanRecentDirReport = auditFake({
    worktree:
      "worktree /tmp/fake-wt-clean\nHEAD bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\nbranch refs/heads/feat/clean-recent\n\n",
    status: "",
    commitSec: thirtyDaysAgoSec,
    dirMtimeMs: oneDayAgoMs,
  });
  assert.equal(cleanRecentDirReport.dirtyCount, 0);
  assert.equal(cleanRecentDirReport.staleCount, 0);
  assert.equal(cleanRecentDirReport.entries[0]?.stale, false);
});

test("auditWorktrees counts a recent index or HEAD file as activity", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "wt-activity-"));
  try {
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", root, ...args], {
        env: { ...process.env, GIT_COMMITTER_DATE: "2026-11-01T00:00:00Z" },
      });
    git("init", "-q", "-b", "main");
    writeFileSync(path.join(root, "README.md"), "hello\n");
    git("add", "README.md");
    const identity = ["user.name=Test", "user.email=test@example.invalid", "commit.gpgsign=false"];
    git(...identity.flatMap((pair) => ["-c", pair]), "commit", "-q", "-m", "init");
    const nowMs = Date.parse("2026-12-20T12:00:00Z");
    const old = new Date("2026-11-01T00:00:00Z");
    const recent = new Date("2026-12-19T00:00:00Z");
    const isStale = (indexTime: Date, headTime: Date) => {
      utimesSync(path.join(root, ".git", "index"), indexTime, indexTime);
      utimesSync(path.join(root, ".git", "HEAD"), headTime, headTime);
      const report = auditWorktrees({ repoDir: root, nowMs, getMtimeMs: () => old.getTime() });
      return report.entries[0]?.stale;
    };
    assert.equal(isStale(recent, old), false);
    assert.equal(isStale(old, recent), false);
    assert.equal(isStale(old, old), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("auditWorktrees accepts a branch without commits and explains a broken branch", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "wt-no-commits-"));
  try {
    execFileSync("git", ["init", "-q", "-b", "main", root]);
    const readReasons = () => auditWorktrees({ repoDir: root }).entries[0]?.reasons;
    assert.deepEqual(readReasons(), []);

    writeFileSync(path.join(root, ".git", "refs", "heads", "main"), "not a commit\n");
    const reasons = readReasons();
    assert.equal(reasons?.length, 1);
    assert.match(reasons?.[0] ?? "", /^last activity not fully read: .* log -1 /u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("auditWorktrees marks a worktree prunable only when it is, never because of an error text", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "wt-missing-"));
  try {
    const gone = path.join(root, "gone");
    const pruned = path.join(root, "pruned");
    mkdirSync(pruned);
    const head = `HEAD ${"a".repeat(40)}\nbranch refs/heads/main\n`;
    const report = auditWorktrees({
      repoDir: root,
      runGit: (cwd, args) => {
        if (args[0] === "worktree") {
          return `worktree ${root}\n${head}\nworktree ${gone}\n${head}\nworktree ${pruned}\n${head}prunable\n`;
        }
        if (args[0] === "status") return "";
        throw new Error(`git -C ${cwd} failed: prunable`);
      },
    });
    assert.match(report.entries[0]?.reasons.join() ?? "", /not fully read: .*missing.*prunable/u);
    assert.deepEqual(
      report.entries.map(({ path: entryPath, prunable }) => [entryPath, prunable]),
      [
        [root, false],
        [gone, true],
        [pruned, true],
      ],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("auditWorktrees accepts a missing index file and explains each failed Git read", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "wt-unread-"));
  try {
    const auditFake = (answers: { readonly log: string; readonly revParse: string }) =>
      auditWorktrees({
        repoDir: root,
        runGit: (_cwd, args) => {
          if (args[0] === "worktree") {
            return `worktree ${root}\nHEAD ${"a".repeat(40)}\nbranch refs/heads/main\n`;
          }
          if (args[0] === "status") return "";
          const answer = args[0] === "log" ? answers.log : answers.revParse;
          if (answer === "") throw new Error(`${args[0]} failed`);
          return answer;
        },
      });
    const read = auditFake({ log: "1700000000\n", revParse: "no-index\nno-head\n" });
    assert.deepEqual(read.entries[0]?.reasons, []);

    const unread = auditFake({ log: "", revParse: "" });
    assert.deepEqual(unread.entries[0]?.reasons, [
      "last activity not fully read: log failed",
      "last activity not fully read: rev-parse failed",
    ]);
    assert.match(
      renderWorktreeAuditOutput(unread, { pretty: true }),
      /last activity not fully read: log failed; last activity not fully read: rev-parse failed/u,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

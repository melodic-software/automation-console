import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import {
  createLocalWorktreeCollector,
  createMonitorDaemon,
  resolveLocalRepoCloneDir,
} from "./index.ts";

const MS_PER_DAY = 86_400_000;

test("createLocalWorktreeCollector runs on cycle 1 and interval cadence, bounds git status to 25 newest worktrees, and surfaces dirty/locked/prunable/stale first", () => {
  const now = Date.parse("2026-12-05T12:00:00Z");
  const reposRoot = path.resolve("/virtual/repos");
  const repoDir = path.join(reposRoot, "github.com", "acme", "mega");
  const existingPaths = new Set([path.join(repoDir, ".git")]);
  const mtimes = new Map<string, number>();
  const porcelainLines: string[] = [];

  for (let i = 1; i <= 30; i += 1) {
    const wtPath = path.join("/virtual/worktrees", `wt-${String(i).padStart(2, "0")}`);
    const isPrunable = i === 29;
    const isLocked = i === 28;
    const isStale = i <= 5;
    if (!isPrunable) {
      existingPaths.add(wtPath);
      mtimes.set(wtPath, isStale ? now - 10 * MS_PER_DAY : now - i * 1000);
    }
    porcelainLines.push(
      `worktree ${wtPath}`,
      `HEAD ${"a".repeat(40)}`,
      `branch refs/heads/feat/wt-${i}`,
      ...(isLocked ? ["locked"] : []),
      ...(isPrunable ? ["prunable gitdir file points to non-existent location"] : []),
      "",
    );
  }
  const porcelainText = porcelainLines.join("\n");

  let worktreeListCalls = 0;
  const statusCheckedPaths: string[] = [];
  const collector = createLocalWorktreeCollector({
    reposRoot,
    staleDays: 7,
    auditIntervalCycles: 5,
    nowMs: () => now,
    pathExists: (p) => existingPaths.has(p),
    getMtimeMs: (p) => mtimes.get(p) ?? null,
    runGit: (cwd, args) => {
      if (args[0] === "worktree") {
        worktreeListCalls += 1;
        return porcelainText;
      }
      if (args[0] === "status") {
        statusCheckedPaths.push(cwd);
        return cwd.endsWith("wt-10") ? " M src/app.ts\n" : "";
      }
      return "";
    },
  });

  const targets = [{ owner: "acme", repo: "mega" }];
  const r1 = collector.auditIfDue({ targets, cycleCount: 1, observedAt: "2026-12-05T12:00:00Z" });
  assert.ok(r1 !== null);
  assert.equal(r1.readOnly, true);
  assert.equal(r1.totalWorktrees, 30);
  assert.equal(r1.dirtyCount, 1);
  assert.equal(r1.lockedCount, 1);
  assert.equal(r1.staleCount, 6);
  assert.equal(r1.uncheckedCount, 5);
  assert.equal(statusCheckedPaths.length, 25);
  assert.equal(
    r1.entries.filter((e) => e.reasons.includes("git status skipped (per-repo cap)")).length,
    4,
  );
  assert.equal(worktreeListCalls, 1);

  assert.ok(r1.entries[0]?.path.endsWith("wt-10"));
  assert.equal(r1.entries[0]?.dirty, true);
  assert.ok(r1.entries[1]?.path.endsWith("wt-28"));
  assert.equal(r1.entries[1]?.locked, true);
  assert.ok(r1.entries[2]?.path.endsWith("wt-29"));
  assert.equal(r1.entries[2]?.prunable, true);
  assert.equal(r1.entries.filter((entry) => entry.prunable).length, 1);

  for (const cycleCount of [2, 3, 4, 5]) {
    const cached = collector.auditIfDue({
      targets,
      cycleCount,
      observedAt: "2026-12-05T12:01:00Z",
    });
    assert.equal(cached, r1);
  }
  assert.equal(worktreeListCalls, 1);

  const r6 = collector.auditIfDue({ targets, cycleCount: 6, observedAt: "2026-12-05T12:05:00Z" });
  assert.ok(r6 !== null);
  assert.equal(worktreeListCalls, 2);
});

test("a repository whose worktrees git cannot read is listed as unchecked, beside the readable ones", () => {
  const reposRoot = path.resolve("/virtual/repos");
  const broken = path.join(reposRoot, "github.com", "acme", "broken");
  const readable = path.join(reposRoot, "github.com", "acme", "readable");
  const collector = createLocalWorktreeCollector({
    reposRoot,
    pathExists: (p) =>
      [broken, readable, path.join(broken, ".git"), path.join(readable, ".git")].includes(p),
    getMtimeMs: () => null,
    runGit: (cwd, args) => {
      if (cwd === broken) throw new Error("not a git repository");
      return args[0] === "worktree"
        ? `worktree ${readable}\nHEAD ${"a".repeat(40)}\nbranch refs/heads/main\n`
        : "";
    },
  });
  const report = collector.auditIfDue({
    targets: [
      { owner: "acme", repo: "broken" },
      { owner: "acme", repo: "readable" },
    ],
    cycleCount: 1,
    observedAt: "2026-12-05T12:00:00Z",
  });
  assert.equal(report?.totalWorktrees, 2);
  assert.equal(report?.uncheckedCount, 1);
  const unread = report?.entries[0];
  assert.equal(unread?.repository, "acme/broken");
  assert.deepEqual(unread?.reasons, ["worktrees not read: not a git repository"]);
});

test("the live audit notes why the age of a worktree can be wrong", () => {
  const reposRoot = path.resolve("/virtual/repos");
  const repoDir = path.join(reposRoot, "github.com", "acme", "app");
  const collector = createLocalWorktreeCollector({
    reposRoot,
    pathExists: (p) => [repoDir, path.join(repoDir, ".git")].includes(p),
    getMtimeMs: () => null,
    runGit: (_cwd, args) => {
      if (args[0] === "log") throw new Error("bad object HEAD");
      return args[0] === "worktree"
        ? `worktree ${repoDir}\nHEAD ${"a".repeat(40)}\nbranch refs/heads/main\n`
        : "";
    },
  });
  const report = collector.auditIfDue({
    targets: [{ owner: "acme", repo: "app" }],
    cycleCount: 1,
    observedAt: "2026-12-05T12:00:00Z",
  });
  assert.equal(report?.entries[0]?.stale, false);
  assert.deepEqual(report?.entries[0]?.reasons, ["last activity not fully read: bad object HEAD"]);
});

test("the live audit marks and ranks only really missing worktrees as prunable", () => {
  const reposRoot = path.resolve("/virtual/repos");
  const repoDir = path.join(reposRoot, "github.com", "acme", "app");
  const unread = path.resolve("/virtual/worktrees/a-missing-prunable");
  const detached = path.resolve("/virtual/worktrees/b-detached");
  const gone = path.resolve("/virtual/worktrees/c-gone");
  const head = `HEAD ${"a".repeat(40)}`;
  const collector = createLocalWorktreeCollector({
    reposRoot,
    pathExists: (p) => [path.join(repoDir, ".git"), unread, detached].includes(p),
    getMtimeMs: () => null,
    runGit: (cwd, args) => {
      if (args[0] === "worktree") {
        return [
          `worktree ${unread}\n${head}\nbranch refs/heads/unread\n`,
          `worktree ${detached}\n${head}\ndetached\n`,
          `worktree ${gone}\n${head}\nbranch refs/heads/gone\n`,
        ].join("\n");
      }
      if (args[0] === "log" && cwd === unread) throw new Error(`git -C ${cwd} log failed`);
      return "";
    },
  });
  const report = collector.auditIfDue({
    targets: [{ owner: "acme", repo: "app" }],
    cycleCount: 1,
    observedAt: "2026-12-05T12:00:00Z",
  });
  assert.deepEqual(
    report?.entries.map((entry) => [entry.path, entry.prunable]),
    [
      [gone, true],
      [detached, false],
      [unread, false],
    ],
  );
  assert.match(report?.entries[2]?.reasons.join() ?? "", /not fully read: .*missing-prunable/u);
});

test("resolveLocalRepoCloneDir discovers ghq layout and refuses path traversal", () => {
  const root = "/tmp/ghq-root";
  const expected = path.join(root, "github.com", "acme", "demo");
  const found = resolveLocalRepoCloneDir(
    root,
    { owner: "acme", repo: "demo" },
    (p) => p === path.join(expected, ".git"),
  );
  assert.equal(found, expected);
  assert.equal(
    resolveLocalRepoCloneDir(root, { owner: "../evil", repo: "demo" }, () => true),
    null,
  );
});

test("createMonitorDaemon wires live read-only local worktrees into MonitorDaemonState", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "automation-console-wt-live-"));
  try {
    const repoDir = path.join(dir, "github.com", "acme", "local-svc");
    mkdirSync(repoDir, { recursive: true });
    execFileSync("git", ["init", "-q", "-b", "main", repoDir]);
    execFileSync("git", ["-C", repoDir, "config", "user.name", "Test"]);
    execFileSync("git", ["-C", repoDir, "config", "user.email", "test@example.invalid"]);
    execFileSync("git", ["-C", repoDir, "config", "commit.gpgsign", "false"]);
    writeFileSync(path.join(repoDir, "README.md"), "# local\n");
    execFileSync("git", ["-C", repoDir, "add", "README.md"]);
    execFileSync("git", ["-C", repoDir, "commit", "-q", "-m", "init"]);
    writeFileSync(path.join(repoDir, "untracked.txt"), "dirty\n");

    const daemon = createMonitorDaemon({
      repos: [{ owner: "acme", repo: "local-svc" }],
      reposRoot: dir,
      token: null,
      fetchRepo: async (target, observedAt) => ({
        owner: target.owner,
        repo: target.repo,
        observedAt,
        prs: [],
      }),
    });
    const state = await daemon.runCycle();
    assert.ok(state.worktrees !== null);
    assert.equal(state.worktrees.readOnly, true);
    assert.equal(state.worktrees.totalWorktrees, 1);
    assert.equal(state.worktrees.dirtyCount, 1);
    assert.equal(state.worktrees.uncheckedCount, 0);
    daemon.stop();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

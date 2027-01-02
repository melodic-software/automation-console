import { statSync } from "node:fs";
import path from "node:path";

import { errorMessage } from "../../shared/guards.ts";

const MS_PER_SECOND = 1000;
const SHOW_REF_MISSING_STATUS = 2;

export type GitRunner = (cwd: string, args: readonly string[]) => string;

export interface WorktreeHead {
  readonly path: string;
  readonly headSha: string;
  readonly branch: string;
}

export interface WorktreeActivity {
  readonly latestMs: number | null;
  readonly unreadReasons: readonly string[];
}

const NO_ACTIVITY: WorktreeActivity = Object.freeze({
  latestMs: null,
  unreadReasons: Object.freeze([]),
});

export function activityAt(latestMs: number | null): WorktreeActivity {
  return { latestMs, unreadReasons: [] };
}

export function mergeActivity(parts: readonly WorktreeActivity[]): WorktreeActivity {
  const times = parts.flatMap(({ latestMs }) =>
    latestMs !== null && Number.isFinite(latestMs) ? [latestMs] : [],
  );
  return {
    latestMs: times.length > 0 ? Math.max(...times) : null,
    unreadReasons: parts.flatMap(({ unreadReasons }) => unreadReasons),
  };
}

function readOrExplain(read: () => WorktreeActivity): WorktreeActivity {
  try {
    return read();
  } catch (error) {
    return {
      latestMs: null,
      unreadReasons: [`last activity not fully read: ${errorMessage(error).trim()}`],
    };
  }
}

function isBranchWithoutCommits(worktree: WorktreeHead, runGit: GitRunner): boolean {
  if (!/^0+$/u.test(worktree.headSha) || worktree.branch === "") return false;
  try {
    runGit(worktree.path, ["show-ref", "--exists", `refs/heads/${worktree.branch}`]);
    return false;
  } catch (error) {
    return error instanceof Error && "status" in error && error.status === SHOW_REF_MISSING_STATUS;
  }
}

export function readCommitActivity(worktree: WorktreeHead, runGit: GitRunner): WorktreeActivity {
  return readOrExplain(() => {
    if (isBranchWithoutCommits(worktree, runGit)) return NO_ACTIVITY;
    const rawSec = runGit(worktree.path, ["log", "-1", "--format=%ct"]).trim();
    return /^\d+$/u.test(rawSec) ? activityAt(Number(rawSec) * MS_PER_SECOND) : NO_ACTIVITY;
  });
}

export function readFileActivity(filePaths: readonly string[]): WorktreeActivity {
  return mergeActivity(
    filePaths.map((filePath) =>
      readOrExplain(() =>
        activityAt(statSync(filePath, { throwIfNoEntry: false })?.mtimeMs ?? null),
      ),
    ),
  );
}

export function readGitPathActivity(worktreePath: string, runGit: GitRunner): WorktreeActivity {
  return readOrExplain(() => {
    const gitPaths = runGit(worktreePath, [
      "rev-parse",
      "--git-path",
      "index",
      "--git-path",
      "HEAD",
    ]);
    return readFileActivity(
      gitPaths
        .split(/\r?\n/u)
        .filter(Boolean)
        .map((gitPath) => path.resolve(worktreePath, gitPath)),
    );
  });
}

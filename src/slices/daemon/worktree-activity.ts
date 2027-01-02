import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import {
  activityAt,
  type GitRunner,
  mergeActivity,
  readCommitActivity,
  readFileActivity,
  readGitPathActivity,
  type WorktreeActivity,
  type WorktreeHead,
} from "../worktree-audit/index.ts";

function resolveGitDirDirect(
  worktreePath: string,
  pathExists: (targetPath: string) => boolean,
): string | null {
  const dotGitPath = path.join(worktreePath, ".git");
  if (!pathExists(dotGitPath)) return null;
  try {
    const stat = statSync(dotGitPath);
    if (stat.isDirectory()) return dotGitPath;
    if (!stat.isFile()) return null;
    const match = /^gitdir:\s*(.+)$/imu.exec(readFileSync(dotGitPath, "utf8"));
    const target = match?.[1]?.trim();
    return target ? path.resolve(worktreePath, target) : null;
  } catch {
    return null;
  }
}

export function readWorktreeActivity(
  worktree: WorktreeHead,
  runGit: GitRunner,
  fallbackGetMtimeMs: (targetPath: string) => number | null,
  pathExists: (targetPath: string) => boolean = existsSync,
): WorktreeActivity {
  const directGitDir = resolveGitDirDirect(worktree.path, pathExists);
  return mergeActivity([
    readCommitActivity(worktree, runGit),
    directGitDir
      ? readFileActivity(["index", "HEAD"].map((name) => path.join(directGitDir, name)))
      : readGitPathActivity(worktree.path, runGit),
    activityAt(fallbackGetMtimeMs(worktree.path)),
  ]);
}

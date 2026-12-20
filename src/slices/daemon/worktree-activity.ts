/**
 * Strictly read-only worktree activity timestamp resolver (`max(git index/HEAD mtime, last commit)`),
 * avoiding false staleness from unchanged worktree root directory mtimes.
 */

import { existsSync, statSync } from "node:fs";
import path from "node:path";

/**
 * Resolve the last meaningful git activity timestamp for a worktree path in epoch milliseconds.
 * Falls back to `fallbackGetMtimeMs(worktreePath)` only when git metadata cannot be inspected.
 */
export function resolveWorktreeActivityMs(
  worktreePath: string,
  runGit: (cwd: string, args: readonly string[]) => string,
  fallbackGetMtimeMs: (targetPath: string) => number | null,
  pathExists: (targetPath: string) => boolean = existsSync,
): number | null {
  let latest: number | null = null;
  const note = (ms: number | null): void => {
    if (ms !== null && Number.isFinite(ms) && (latest === null || ms > latest)) {
      latest = ms;
    }
  };

  try {
    const rawSec = runGit(worktreePath, ["log", "-1", "--format=%ct"]).trim();
    if (/^\d+$/u.test(rawSec)) {
      note(Number(rawSec) * 1000);
    }
  } catch {
    // Unborn or unreadable HEAD; inspect git index/HEAD or fallback mtime.
  }

  for (const gitFile of ["index", "HEAD"] as const) {
    try {
      const relOrAbs = runGit(worktreePath, ["rev-parse", "--git-path", gitFile]).trim();
      if (!relOrAbs) continue;
      const fullPath = path.isAbsolute(relOrAbs) ? relOrAbs : path.resolve(worktreePath, relOrAbs);
      if (pathExists(fullPath)) {
        note(statSync(fullPath).mtimeMs);
      }
    } catch {
      // Ignore inaccessible git-path metadata.
    }
  }

  return latest ?? fallbackGetMtimeMs(worktreePath);
}

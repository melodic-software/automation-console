/**
 * Strictly read-only worktree activity timestamp resolver (`max(last commit, git index/HEAD mtime, directory mtime)`),
 * preventing false staleness from either unchanged directory mtimes or recent uncommitted edits.
 */

import { existsSync, statSync } from "node:fs";
import path from "node:path";

/**
 * Resolve the latest worktree activity timestamp in epoch milliseconds by taking the maximum
 * across the latest git commit, git `index`/`HEAD` mtimes, and `fallbackGetMtimeMs(worktreePath)`.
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
  } catch {}

  for (const gitFile of ["index", "HEAD"] as const) {
    try {
      const relOrAbs = runGit(worktreePath, ["rev-parse", "--git-path", gitFile]).trim();
      if (!relOrAbs) continue;
      const fullPath = path.isAbsolute(relOrAbs) ? relOrAbs : path.resolve(worktreePath, relOrAbs);
      if (pathExists(fullPath)) {
        note(statSync(fullPath).mtimeMs);
      }
    } catch {}
  }

  note(fallbackGetMtimeMs(worktreePath));
  return latest;
}

import { existsSync, statSync } from "node:fs";
import path from "node:path";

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

  try {
    const gitPathArgs = ["rev-parse", "--git-path", "index", "--git-path", "HEAD"];
    for (const gitPath of runGit(worktreePath, gitPathArgs).trim().split(/\r?\n/u)) {
      const fullPath = path.resolve(worktreePath, gitPath);
      if (gitPath && pathExists(fullPath)) note(statSync(fullPath).mtimeMs);
    }
  } catch {}

  note(fallbackGetMtimeMs(worktreePath));
  return latest;
}

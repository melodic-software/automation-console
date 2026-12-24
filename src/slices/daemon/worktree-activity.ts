import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

function maxValidMs(current: number | null, candidate: number | null): number | null {
  if (candidate === null || !Number.isFinite(candidate)) return current;
  return current === null || candidate > current ? candidate : current;
}

function readLatestCommitMs(
  worktreePath: string,
  runGit: (cwd: string, args: readonly string[]) => string,
): number | null {
  try {
    const rawSec = runGit(worktreePath, ["log", "-1", "--format=%ct"]).trim();
    return /^\d+$/u.test(rawSec) ? Number(rawSec) * 1000 : null;
  } catch {
    return null;
  }
}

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

function readDirectGitMetadataMs(
  gitDir: string,
  pathExists: (targetPath: string) => boolean,
): number | null {
  let latest: number | null = null;
  for (const rel of ["index", "HEAD"]) {
    const fullPath = path.join(gitDir, rel);
    if (!pathExists(fullPath)) continue;
    try {
      latest = maxValidMs(latest, statSync(fullPath).mtimeMs);
    } catch {}
  }
  return latest;
}

function readGitPathFallbackMs(
  worktreePath: string,
  runGit: (cwd: string, args: readonly string[]) => string,
  pathExists: (targetPath: string) => boolean,
): number | null {
  let latest: number | null = null;
  try {
    const gitPathArgs = ["rev-parse", "--git-path", "index", "--git-path", "HEAD"];
    for (const gitPath of runGit(worktreePath, gitPathArgs).trim().split(/\r?\n/u)) {
      const fullPath = path.resolve(worktreePath, gitPath);
      if (gitPath && pathExists(fullPath)) latest = maxValidMs(latest, statSync(fullPath).mtimeMs);
    }
  } catch {}
  return latest;
}

export function resolveWorktreeActivityMs(
  worktreePath: string,
  runGit: (cwd: string, args: readonly string[]) => string,
  fallbackGetMtimeMs: (targetPath: string) => number | null,
  pathExists: (targetPath: string) => boolean = existsSync,
): number | null {
  let latest = maxValidMs(null, readLatestCommitMs(worktreePath, runGit));
  const directGitDir = resolveGitDirDirect(worktreePath, pathExists);
  const metadataMs = directGitDir
    ? readDirectGitMetadataMs(directGitDir, pathExists)
    : readGitPathFallbackMs(worktreePath, runGit, pathExists);
  latest = maxValidMs(latest, metadataMs);
  return maxValidMs(latest, fallbackGetMtimeMs(worktreePath));
}

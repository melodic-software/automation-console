/**
 * Lightweight, read-only Git build provenance reader for `slices/web-ui`.
 * Reads `.git/HEAD` directly (no git subprocess) to surface the booted commit SHA,
 * current on-disk HEAD commit SHA, server start time, and staleness status.
 */

import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { PACKAGE_VERSION } from "../../shared/version.ts";

export interface BuildProvenance {
  readonly version: string;
  readonly bootedCommit: string | null;
  readonly headCommit: string | null;
  readonly startedAt: string;
  readonly stale: boolean;
}

const HEAD_REFRESH_TTL_MS = 5_000;
const HEX_SHA_RE = /^[0-9a-f]{7,40}$/iu;

function resolveGitDir(startDir: string): string | null {
  let dir = startDir;
  for (let depth = 0; depth < 6; depth += 1) {
    const dotGit = path.join(dir, ".git");
    if (existsSync(dotGit)) {
      try {
        if (statSync(dotGit).isDirectory()) return dotGit;
        const text = readFileSync(dotGit, "utf8").trim();
        const match = /^gitdir:\s*(.+)$/iu.exec(text);
        if (match?.[1]) return path.resolve(dir, match[1].trim());
      } catch {
        return null;
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

function readPackedRef(gitDir: string, refName: string): string | null {
  const packedPath = path.join(gitDir, "packed-refs");
  if (!existsSync(packedPath)) return null;
  try {
    const lines = readFileSync(packedPath, "utf8").split("\n");
    for (const line of lines) {
      if (!line || line.startsWith("#") || line.startsWith("^")) continue;
      const [sha, name] = line.trim().split(/\s+/u);
      if (name === refName && sha && HEX_SHA_RE.test(sha)) return sha.slice(0, 7);
    }
  } catch {
    return null;
  }
  return null;
}

function readGitHeadShortSha(repoDir: string): string | null {
  const gitDir = resolveGitDir(repoDir);
  if (!gitDir) return null;
  try {
    const headRaw = readFileSync(path.join(gitDir, "HEAD"), "utf8").trim();
    if (HEX_SHA_RE.test(headRaw)) return headRaw.slice(0, 7);
    const refMatch = /^ref:\s*(\S+)$/u.exec(headRaw);
    if (!refMatch?.[1]) return null;
    const refName = refMatch[1];
    const refPath = path.join(gitDir, refName);
    if (existsSync(refPath)) {
      const sha = readFileSync(refPath, "utf8").trim();
      if (HEX_SHA_RE.test(sha)) return sha.slice(0, 7);
    }
    return readPackedRef(gitDir, refName);
  } catch {
    return null;
  }
}

const DEFAULT_REPO_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

/**
 * Create a cached build-provenance reader capturing the commit SHA at boot and
 * checking on-disk `HEAD` at most once per `HEAD_REFRESH_TTL_MS`.
 */
export function createBuildProvenanceReader(
  repoDir = DEFAULT_REPO_DIR,
  nowMs: () => number = Date.now,
): () => BuildProvenance {
  const startedAt = new Date(nowMs()).toISOString();
  const bootedCommit = readGitHeadShortSha(repoDir);
  let cachedHead = bootedCommit;
  let lastCheckedMs = nowMs();

  return (): BuildProvenance => {
    const now = nowMs();
    if (now - lastCheckedMs >= HEAD_REFRESH_TTL_MS) {
      lastCheckedMs = now;
      cachedHead = readGitHeadShortSha(repoDir);
    }
    const stale = Boolean(bootedCommit && cachedHead && bootedCommit !== cachedHead);
    return Object.freeze({
      version: PACKAGE_VERSION,
      bootedCommit,
      headCommit: cachedHead,
      startedAt,
      stale,
    });
  };
}

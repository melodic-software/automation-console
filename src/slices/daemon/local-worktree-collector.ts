import { execFileSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import path from "node:path";

import type {
  MonitoredRepoConfig,
  WorktreeAuditEntry,
  WorktreeAuditReport,
} from "../../shared/types.ts";
import { parseWorktreeListPorcelain } from "../worktree-audit/index.ts";
import { resolveWorktreeActivityMs } from "./worktree-activity.ts";

const DEFAULT_STALE_DAYS = 7;
const DEFAULT_AUDIT_INTERVAL_CYCLES = 5;
const DEFAULT_MAX_STATUS_CHECKS_PER_REPO = 25;
const MS_PER_DAY = 86_400_000;
const GIT_TIMEOUT_MS = 5_000;

export interface LocalWorktreeCollectorOptions {
  readonly reposRoot?: string;
  readonly host?: string;
  readonly staleDays?: number;
  readonly auditIntervalCycles?: number;
  readonly maxStatusChecksPerRepo?: number;
  readonly nowMs?: () => number;
  readonly runGit?: (cwd: string, args: readonly string[]) => string;
  readonly resolveGhqRoot?: () => string | null;
  readonly getMtimeMs?: (targetPath: string) => number | null;
  readonly pathExists?: (targetPath: string) => boolean;
}

export interface LocalWorktreeAuditInput {
  readonly targets: readonly MonitoredRepoConfig[];
  readonly cycleCount: number;
  readonly observedAt: string;
}

export interface LocalWorktreeCollector {
  readonly auditIfDue: (input: LocalWorktreeAuditInput) => WorktreeAuditReport | null;
  readonly getLastReport: () => WorktreeAuditReport | null;
  readonly getResolvedReposRoot: () => string | null;
}

function defaultRunGit(cwd: string, args: readonly string[]): string {
  return execFileSync(
    "git",
    [
      "--no-optional-locks",
      "-c",
      "core.preloadindex=false",
      "-c",
      "core.fsmonitor=false",
      "-C",
      cwd,
      ...args,
    ],
    {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: GIT_TIMEOUT_MS,
    },
  );
}

function defaultResolveGhqRoot(): string | null {
  try {
    const out = execFileSync(
      "git",
      ["--no-optional-locks", "config", "--path", "--get", "ghq.root"],
      {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: GIT_TIMEOUT_MS,
      },
    ).trim();
    return out === "" ? null : out;
  } catch {
    return null;
  }
}

function defaultGetMtimeMs(targetPath: string): number | null {
  try {
    return existsSync(targetPath) ? statSync(targetPath).mtimeMs : null;
  } catch {
    return null;
  }
}

function isSafePathSegment(segment: string): boolean {
  return (
    segment.trim() !== "" &&
    !segment.includes("/") &&
    !segment.includes("\\") &&
    !segment.includes("..") &&
    !segment.includes("\0")
  );
}

export function resolveLocalRepoCloneDir(
  reposRoot: string,
  target: MonitoredRepoConfig,
  pathExists: (targetPath: string) => boolean = existsSync,
  host = "github.com",
): string | null {
  if (!isSafePathSegment(target.owner) || !isSafePathSegment(target.repo)) {
    return null;
  }
  const resolvedHost = (target.host ?? host).trim() || "github.com";
  const candidates = [
    ...(isSafePathSegment(resolvedHost)
      ? [path.join(reposRoot, resolvedHost, target.owner, target.repo)]
      : []),
    path.join(reposRoot, target.owner, target.repo),
    path.join(reposRoot, target.repo),
  ];
  for (const candidate of candidates) {
    if (pathExists(path.join(candidate, ".git"))) {
      return candidate;
    }
  }
  return null;
}

interface AuditedWorktree {
  readonly entry: WorktreeAuditEntry;
  readonly prunable: boolean;
}

function entryIssuePriority({ entry, prunable }: AuditedWorktree): number {
  let score = 0;
  if (entry.dirty) score += 100;
  if (entry.locked) score += 50;
  if (prunable) score += 30;
  if (entry.stale) score += 20;
  if (entry.detached) score += 10;
  return score;
}

type WorktreeStatusRead = "clean" | "dirty" | "unreadable" | "not-read";

function readWorktreeStatus(
  worktreePath: string,
  runGit: (cwd: string, args: readonly string[]) => string,
): WorktreeStatusRead {
  try {
    const out = runGit(worktreePath, ["status", "--porcelain", "--ignore-submodules=dirty"]);
    return out.trim() === "" ? "clean" : "dirty";
  } catch {
    return "unreadable";
  }
}

interface InspectedWorktree {
  readonly item: ReturnType<typeof parseWorktreeListPorcelain>[number];
  readonly mtimeMs: number | null;
  readonly missingOrPrunable: boolean;
}

function selectMostRecentlyActive(
  rows: readonly InspectedWorktree[],
  limit: number,
): ReadonlySet<InspectedWorktree> {
  return new Set(
    rows
      .filter((row) => !row.missingOrPrunable)
      .sort(
        (a, b) => (b.mtimeMs ?? -1) - (a.mtimeMs ?? -1) || a.item.path.localeCompare(b.item.path),
      )
      .slice(0, limit),
  );
}

function describeWorktree(
  { item, mtimeMs, missingOrPrunable }: InspectedWorktree,
  context: {
    readonly repository: string;
    readonly status: WorktreeStatusRead;
    readonly currentNowMs: number;
    readonly staleDays: number;
  },
): AuditedWorktree {
  const { repository, status, currentNowMs, staleDays } = context;
  const dirty = status === "dirty";
  const ageDays = mtimeMs === null ? 0 : Math.floor((currentNowMs - mtimeMs) / MS_PER_DAY);
  const stale = missingOrPrunable || ageDays >= staleDays;
  const reasons = [
    { applies: missingOrPrunable, reason: "missing or prunable worktree directory" },
    { applies: dirty, reason: "uncommitted changes" },
    { applies: status === "unreadable", reason: "git status unreadable" },
    { applies: stale, reason: `stale (>=${staleDays}d or missing)` },
    { applies: item.detached, reason: "detached HEAD" },
    { applies: item.locked, reason: "locked" },
  ];
  return {
    prunable: missingOrPrunable,
    entry: Object.freeze({
      path: item.path,
      repository,
      statusChecked: status === "clean" || dirty,
      branch: item.branch || "(detached)",
      headSha: item.headSha,
      dirty,
      detached: item.detached,
      locked: item.locked,
      stale,
      reasons: Object.freeze(reasons.filter(({ applies }) => applies).map(({ reason }) => reason)),
    }),
  };
}

function buildAuditReport(
  audited: readonly AuditedWorktree[],
  observedAt: string,
): WorktreeAuditReport {
  const entries = Object.freeze(
    [...audited]
      .sort(
        (a, b) =>
          entryIssuePriority(b) - entryIssuePriority(a) || a.entry.path.localeCompare(b.entry.path),
      )
      .map((item) => item.entry),
  );
  return Object.freeze({
    schemaVersion: 1 as const,
    observedAt,
    readOnly: true as const,
    totalWorktrees: entries.length,
    dirtyCount: entries.filter((entry) => entry.dirty).length,
    staleCount: entries.filter((entry) => entry.stale).length,
    lockedCount: entries.filter((entry) => entry.locked).length,
    entries,
  });
}

export function createLocalWorktreeCollector(
  options: LocalWorktreeCollectorOptions = {},
): LocalWorktreeCollector {
  const staleDays = Math.max(1, options.staleDays ?? DEFAULT_STALE_DAYS);
  const auditIntervalCycles = Math.max(
    1,
    options.auditIntervalCycles ?? DEFAULT_AUDIT_INTERVAL_CYCLES,
  );
  const maxStatusChecksPerRepo = Math.max(
    1,
    options.maxStatusChecksPerRepo ?? DEFAULT_MAX_STATUS_CHECKS_PER_REPO,
  );
  const nowMs = options.nowMs ?? Date.now;
  const runGit = options.runGit ?? defaultRunGit;
  const resolveGhqRoot = options.resolveGhqRoot ?? defaultResolveGhqRoot;
  const getMtimeMs = options.getMtimeMs ?? defaultGetMtimeMs;
  const pathExists = options.pathExists ?? existsSync;
  const host = options.host?.trim() || "github.com";

  let reposRootResolved = false;
  let cachedReposRoot: string | null = null;
  let lastReport: WorktreeAuditReport | null = null;

  function getReposRoot(): string | null {
    if (reposRootResolved) return cachedReposRoot;
    reposRootResolved = true;
    if (options.reposRoot && options.reposRoot.trim() !== "") {
      cachedReposRoot = path.resolve(options.reposRoot.trim());
    } else {
      const ghqRoot = resolveGhqRoot();
      cachedReposRoot = ghqRoot ? path.resolve(ghqRoot) : null;
    }
    return cachedReposRoot;
  }

  function auditSingleRepo(
    repoDir: string,
    currentNowMs: number,
    repository: string,
  ): AuditedWorktree[] {
    const rawPorcelain = runGit(repoDir, ["worktree", "list", "--porcelain"]);
    const parsed = parseWorktreeListPorcelain(rawPorcelain);

    const inspected = parsed.map((item) => {
      const exists = pathExists(item.path) || getMtimeMs(item.path) !== null;
      const missingOrPrunable = item.prunable || !exists;
      const mtimeMs = missingOrPrunable
        ? getMtimeMs(item.path)
        : resolveWorktreeActivityMs(item.path, runGit, getMtimeMs, pathExists);
      return { item, mtimeMs, missingOrPrunable };
    });

    const statusCheckRows = selectMostRecentlyActive(inspected, maxStatusChecksPerRepo);
    return inspected.map((row) =>
      describeWorktree(row, {
        repository,
        status: statusCheckRows.has(row) ? readWorktreeStatus(row.item.path, runGit) : "not-read",
        currentNowMs,
        staleDays,
      }),
    );
  }

  function auditClonedRepos(
    reposRoot: string,
    targets: readonly MonitoredRepoConfig[],
  ): readonly AuditedWorktree[] | null {
    const currentNowMs = nowMs();
    const seenRepoDirs = new Set<string>();
    const audited: AuditedWorktree[] = [];
    let auditedRepoCount = 0;

    for (const target of targets) {
      const repoDir = resolveLocalRepoCloneDir(reposRoot, target, pathExists, host);
      if (!repoDir || seenRepoDirs.has(repoDir)) continue;
      seenRepoDirs.add(repoDir);
      try {
        audited.push(...auditSingleRepo(repoDir, currentNowMs, `${target.owner}/${target.repo}`));
        auditedRepoCount += 1;
      } catch {}
    }
    return auditedRepoCount === 0 ? null : audited;
  }

  function auditIfDue(input: LocalWorktreeAuditInput): WorktreeAuditReport | null {
    const isDue = input.cycleCount === 1 || (input.cycleCount - 1) % auditIntervalCycles === 0;
    if (!isDue) return lastReport;

    const reposRoot = getReposRoot();
    const audited = reposRoot ? auditClonedRepos(reposRoot, input.targets) : null;
    lastReport = audited === null ? null : buildAuditReport(audited, input.observedAt);
    return lastReport;
  }

  return Object.freeze({
    auditIfDue,
    getLastReport: () => lastReport,
    getResolvedReposRoot: () => getReposRoot(),
  });
}

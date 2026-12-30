import { execFileSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import path from "node:path";

import type {
  MonitoredRepoConfig,
  WorktreeAuditEntry,
  WorktreeAuditReport,
} from "../../shared/types.ts";
import { isUnreadRepo, WORKTREES_NOT_READ } from "../../shared/worktree-reasons.ts";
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

interface CollectorRuntime {
  readonly staleDays: number;
  readonly auditIntervalCycles: number;
  readonly maxStatusChecksPerRepo: number;
  readonly nowMs: () => number;
  readonly runGit: (cwd: string, args: readonly string[]) => string;
  readonly resolveGhqRoot: () => string | null;
  readonly getMtimeMs: (targetPath: string) => number | null;
  readonly pathExists: (targetPath: string) => boolean;
  readonly host: string;
}

interface AuditedWorktree {
  readonly entry: WorktreeAuditEntry;
  readonly prunable: boolean;
}

interface InspectedWorktreeRow {
  readonly item: ReturnType<typeof parseWorktreeListPorcelain>[number];
  readonly mtimeMs: number | null;
  readonly missingOrPrunable: boolean;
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

function entryIssuePriority({ entry, prunable }: AuditedWorktree): number {
  let score = 0;
  if (isUnreadRepo(entry)) score += 200;
  if (entry.dirty) score += 100;
  if (entry.locked) score += 50;
  if (prunable) score += 30;
  if (entry.stale) score += 20;
  if (entry.detached) score += 10;
  return score;
}

function probeWorktreeStatus(
  row: InspectedWorktreeRow,
  shouldCheck: boolean,
  runGit: CollectorRuntime["runGit"],
): {
  readonly dirty: boolean;
  readonly statusChecked: boolean;
  readonly reasons: string[];
} {
  if (row.missingOrPrunable) {
    return {
      dirty: false,
      statusChecked: false,
      reasons: ["missing or prunable worktree directory"],
    };
  }
  if (!shouldCheck) {
    return {
      dirty: false,
      statusChecked: false,
      reasons: ["git status skipped (per-repo cap)"],
    };
  }
  try {
    const statusOut = runGit(row.item.path, ["status", "--porcelain", "--ignore-submodules=dirty"]);
    const dirty = statusOut.trim() !== "";
    return {
      dirty,
      statusChecked: true,
      reasons: dirty ? ["uncommitted changes"] : [],
    };
  } catch {
    return {
      dirty: false,
      statusChecked: false,
      reasons: ["git status unreadable"],
    };
  }
}

function buildAuditedWorktree(
  row: InspectedWorktreeRow,
  shouldCheck: boolean,
  ctx: {
    readonly runtime: CollectorRuntime;
    readonly currentNowMs: number;
    readonly repository: string;
  },
): AuditedWorktree {
  const { item, mtimeMs, missingOrPrunable } = row;
  const status = probeWorktreeStatus(row, shouldCheck, ctx.runtime.runGit);
  const reasons = [...status.reasons];
  const ageDays = mtimeMs === null ? 0 : Math.floor((ctx.currentNowMs - mtimeMs) / MS_PER_DAY);
  const stale = missingOrPrunable || ageDays >= ctx.runtime.staleDays;
  if (stale) reasons.push(`stale (>=${ctx.runtime.staleDays}d or missing)`);
  if (item.detached) reasons.push("detached HEAD");
  if (item.locked) reasons.push("locked");

  return {
    prunable: missingOrPrunable,
    entry: Object.freeze({
      path: item.path,
      repository: ctx.repository,
      statusChecked: status.statusChecked,
      branch: item.branch || "(detached)",
      headSha: item.headSha,
      dirty: status.dirty,
      detached: item.detached,
      locked: item.locked,
      stale,
      reasons: Object.freeze(reasons),
    }),
  };
}

function auditSingleRepo(
  repoDir: string,
  currentNowMs: number,
  repository: string,
  runtime: CollectorRuntime,
): AuditedWorktree[] {
  const rawPorcelain = runtime.runGit(repoDir, ["worktree", "list", "--porcelain"]);
  const parsed = parseWorktreeListPorcelain(rawPorcelain);
  const inspected: InspectedWorktreeRow[] = parsed.map((item) => {
    const exists = runtime.pathExists(item.path) || runtime.getMtimeMs(item.path) !== null;
    const missingOrPrunable = item.prunable || !exists;
    const mtimeMs = missingOrPrunable
      ? runtime.getMtimeMs(item.path)
      : resolveWorktreeActivityMs(
          item.path,
          runtime.runGit,
          runtime.getMtimeMs,
          runtime.pathExists,
        );
    return { item, mtimeMs, missingOrPrunable };
  });

  const statusCheckRows = new Set(
    inspected
      .filter((row) => !row.missingOrPrunable)
      .sort(
        (a, b) => (b.mtimeMs ?? -1) - (a.mtimeMs ?? -1) || a.item.path.localeCompare(b.item.path),
      )
      .slice(0, runtime.maxStatusChecksPerRepo),
  );

  return inspected.map((row) =>
    buildAuditedWorktree(row, statusCheckRows.has(row), {
      runtime,
      currentNowMs,
      repository,
    }),
  );
}

function buildAuditReport(allItems: AuditedWorktree[], observedAt: string): WorktreeAuditReport {
  allItems.sort(
    (a, b) =>
      entryIssuePriority(b) - entryIssuePriority(a) || a.entry.path.localeCompare(b.entry.path),
  );
  const entries = Object.freeze(allItems.map((item) => item.entry));
  return Object.freeze({
    schemaVersion: 1 as const,
    observedAt,
    readOnly: true as const,
    totalWorktrees: entries.length,
    dirtyCount: entries.filter((entry) => entry.dirty).length,
    staleCount: entries.filter((entry) => entry.stale).length,
    lockedCount: entries.filter((entry) => entry.locked).length,
    uncheckedCount: entries.filter((entry) => !entry.statusChecked).length,
    entries,
  });
}

function describeUnreadRepo(repoDir: string, repository: string, error: unknown): AuditedWorktree {
  const cause = error instanceof Error ? error.message : String(error);
  return {
    prunable: false,
    entry: Object.freeze({
      path: repoDir,
      repository,
      statusChecked: false,
      branch: "(unknown)",
      headSha: "",
      dirty: false,
      detached: false,
      locked: false,
      stale: false,
      reasons: Object.freeze([`${WORKTREES_NOT_READ}: ${cause}`]),
    }),
  };
}

function collectAuditedItems(
  targets: readonly MonitoredRepoConfig[],
  reposRoot: string,
  currentNowMs: number,
  runtime: CollectorRuntime,
): { readonly items: AuditedWorktree[]; readonly auditedRepoCount: number } {
  const seenRepoDirs = new Set<string>();
  const items: AuditedWorktree[] = [];

  for (const target of targets) {
    const repoDir = resolveLocalRepoCloneDir(reposRoot, target, runtime.pathExists, runtime.host);
    if (!repoDir || seenRepoDirs.has(repoDir)) continue;
    seenRepoDirs.add(repoDir);
    const repository = `${target.owner}/${target.repo}`;
    try {
      items.push(...auditSingleRepo(repoDir, currentNowMs, repository, runtime));
    } catch (error) {
      items.push(describeUnreadRepo(repoDir, repository, error));
    }
  }
  return { items, auditedRepoCount: seenRepoDirs.size };
}

export function createLocalWorktreeCollector(
  options: LocalWorktreeCollectorOptions = {},
): LocalWorktreeCollector {
  const runtime: CollectorRuntime = {
    staleDays: Math.max(1, options.staleDays ?? DEFAULT_STALE_DAYS),
    auditIntervalCycles: Math.max(1, options.auditIntervalCycles ?? DEFAULT_AUDIT_INTERVAL_CYCLES),
    maxStatusChecksPerRepo: Math.max(
      1,
      options.maxStatusChecksPerRepo ?? DEFAULT_MAX_STATUS_CHECKS_PER_REPO,
    ),
    nowMs: options.nowMs ?? Date.now,
    runGit: options.runGit ?? defaultRunGit,
    resolveGhqRoot: options.resolveGhqRoot ?? defaultResolveGhqRoot,
    getMtimeMs: options.getMtimeMs ?? defaultGetMtimeMs,
    pathExists: options.pathExists ?? existsSync,
    host: options.host?.trim() || "github.com",
  };

  let reposRootResolved = false;
  let cachedReposRoot: string | null = null;
  let lastReport: WorktreeAuditReport | null = null;

  function getReposRoot(): string | null {
    if (reposRootResolved) return cachedReposRoot;
    reposRootResolved = true;
    const explicit = options.reposRoot?.trim();
    const raw = explicit || runtime.resolveGhqRoot();
    cachedReposRoot = raw ? path.resolve(raw) : null;
    return cachedReposRoot;
  }

  function auditIfDue(input: LocalWorktreeAuditInput): WorktreeAuditReport | null {
    const isDue =
      input.cycleCount === 1 || (input.cycleCount - 1) % runtime.auditIntervalCycles === 0;
    if (!isDue) return lastReport;
    const reposRoot = getReposRoot();
    if (!reposRoot) {
      lastReport = null;
      return null;
    }
    const { items, auditedRepoCount } = collectAuditedItems(
      input.targets,
      reposRoot,
      runtime.nowMs(),
      runtime,
    );
    lastReport = auditedRepoCount > 0 ? buildAuditReport(items, input.observedAt) : null;
    return lastReport;
  }

  return Object.freeze({
    auditIfDue,
    getLastReport: () => lastReport,
    getResolvedReposRoot: () => getReposRoot(),
  });
}

/**
 * Strictly read-only git worktree auditor.
 * Inspects `git worktree list --porcelain` and `git status --porcelain` without modifying any files or git state.
 */

import { execFileSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import path from "node:path";

import { escapeTableCell, formatSchemaJson } from "../../shared/ndjson-format.ts";
import type { WorktreeAuditEntry, WorktreeAuditReport } from "../../shared/types.ts";

const DEFAULT_STALE_DAYS = 7;
const MS_PER_DAY = 86_400_000;

export interface RawWorktreeRecord {
  path: string;
  headSha: string;
  branch: string;
  detached: boolean;
  locked: boolean;
  prunable: boolean;
  bare: boolean;
}

function applyPorcelainAttribute(current: RawWorktreeRecord, line: string): void {
  if (line.startsWith("HEAD ")) {
    current.headSha = line.slice("HEAD ".length).trim();
  } else if (line.startsWith("branch ")) {
    current.branch = line
      .slice("branch ".length)
      .trim()
      .replace(/^refs\/heads\//u, "");
  } else if (line === "detached") {
    current.detached = true;
  } else if (line === "locked" || line.startsWith("locked ")) {
    current.locked = true;
  } else if (line === "prunable" || line.startsWith("prunable ")) {
    current.prunable = true;
  } else if (line === "bare") {
    current.bare = true;
  }
}

/**
 * Parse `git worktree list --porcelain` output into raw worktree records.
 */
export function parseWorktreeListPorcelain(porcelainText: string): RawWorktreeRecord[] {
  const entries: RawWorktreeRecord[] = [];
  let current: RawWorktreeRecord | null = null;

  const flush = (): void => {
    if (current?.path && !current.bare) entries.push(current);
    current = null;
  };

  for (const rawLine of porcelainText.split("\n")) {
    const line = rawLine.trimEnd();
    if (line === "") {
      flush();
    } else if (line.startsWith("worktree ")) {
      flush();
      current = {
        path: line.slice("worktree ".length).trim(),
        headSha: "",
        branch: "",
        detached: false,
        locked: false,
        prunable: false,
        bare: false,
      };
    } else if (current) {
      applyPorcelainAttribute(current, line);
    }
  }
  flush();
  return entries;
}

function defaultGitRunner(cwd: string, args: readonly string[]): string {
  return execFileSync("git", ["--no-optional-locks", "-C", cwd, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function maxNullableMs(a: number | null, b: number | null): number | null {
  const aValid = a !== null && Number.isFinite(a);
  const bValid = b !== null && Number.isFinite(b);
  if (aValid && bValid) return Math.max(a, b);
  if (aValid) return a;
  return bValid ? b : null;
}

function readGitMetadataActivityMs(
  worktreePath: string,
  runGit: (cwd: string, args: readonly string[]) => string,
): number | null {
  let latest: number | null = null;
  const note = (ms: number | null): void => {
    if (ms !== null && Number.isFinite(ms) && (latest === null || ms > latest)) {
      latest = ms;
    }
  };
  try {
    const rawSec = runGit(worktreePath, ["log", "-1", "--format=%ct"]).trim();
    if (/^\d+$/u.test(rawSec)) note(Number(rawSec) * 1000);
  } catch {}
  for (const gitFile of ["index", "HEAD"] as const) {
    try {
      const relOrAbs = runGit(worktreePath, ["rev-parse", "--git-path", gitFile]).trim();
      if (!relOrAbs) continue;
      const fullPath = path.isAbsolute(relOrAbs) ? relOrAbs : path.resolve(worktreePath, relOrAbs);
      if (existsSync(fullPath)) note(statSync(fullPath).mtimeMs);
    } catch {}
  }
  return latest;
}

export interface AuditWorktreesOptions {
  readonly repoDir: string;
  readonly staleDays?: number;
  readonly nowMs?: number;
  readonly observedAt?: string;
  readonly runGit?: (cwd: string, args: readonly string[]) => string;
  readonly getMtimeMs?: (targetPath: string) => number | null;
}

function defaultGetMtimeMs(targetPath: string): number | null {
  try {
    return existsSync(targetPath) ? statSync(targetPath).mtimeMs : null;
  } catch {
    return null;
  }
}

function inspectWorktreeDirty(
  worktreePath: string,
  runGit: (cwd: string, args: readonly string[]) => string,
  reasons: string[],
): boolean {
  try {
    const dirty = runGit(worktreePath, ["status", "--porcelain"]).trim() !== "";
    if (dirty) reasons.push("uncommitted changes");
    return dirty;
  } catch {
    reasons.push("git status unreadable");
    return false;
  }
}

function auditSingleWorktree(
  item: RawWorktreeRecord,
  ctx: {
    readonly staleDays: number;
    readonly nowMs: number;
    readonly runGit: (cwd: string, args: readonly string[]) => string;
    readonly getMtimeMs: (targetPath: string) => number | null;
  },
): WorktreeAuditEntry {
  const reasons: string[] = [];
  const dirMtimeMs = ctx.getMtimeMs(item.path);
  const exists = existsSync(item.path) || dirMtimeMs !== null;
  let dirty = false;
  if (!exists || item.prunable) {
    reasons.push("missing or prunable worktree directory");
  } else {
    dirty = inspectWorktreeDirty(item.path, ctx.runGit, reasons);
  }
  const gitActivityMs = exists ? readGitMetadataActivityMs(item.path, ctx.runGit) : null;
  const mtimeMs = maxNullableMs(gitActivityMs, dirMtimeMs);
  const ageDays = mtimeMs === null ? 0 : Math.floor((ctx.nowMs - mtimeMs) / MS_PER_DAY);
  const stale = item.prunable || !exists || ageDays >= ctx.staleDays;
  if (stale) reasons.push(`stale (>=${ctx.staleDays}d or missing)`);
  if (item.detached) reasons.push("detached HEAD");
  if (item.locked) reasons.push("locked");
  return Object.freeze({
    path: item.path,
    branch: item.branch || "(detached)",
    headSha: item.headSha,
    dirty,
    detached: item.detached,
    locked: item.locked,
    stale,
    reasons: Object.freeze(reasons),
  });
}

/**
 * Audit worktrees in read-only mode (`readOnly: true`). Never mutates git state or disk.
 */
export function auditWorktrees(options: AuditWorktreesOptions): WorktreeAuditReport {
  const staleDays = Math.max(1, options.staleDays ?? DEFAULT_STALE_DAYS);
  const nowMs = options.nowMs ?? Date.now();
  const observedAt = options.observedAt ?? new Date(nowMs).toISOString();
  const runGit = options.runGit ?? defaultGitRunner;
  const getMtimeMs = options.getMtimeMs ?? defaultGetMtimeMs;

  const rawPorcelain = runGit(options.repoDir, ["worktree", "list", "--porcelain"]);
  const parsed = parseWorktreeListPorcelain(rawPorcelain);
  const ctx = { staleDays, nowMs, runGit, getMtimeMs };

  const entries = parsed.map((item) => auditSingleWorktree(item, ctx));
  const dirtyCount = entries.filter((e) => e.dirty).length;
  const staleCount = entries.filter((e) => e.stale).length;
  const lockedCount = entries.filter((e) => e.locked).length;

  return Object.freeze({
    schemaVersion: 1 as const,
    observedAt,
    readOnly: true as const,
    totalWorktrees: entries.length,
    dirtyCount,
    staleCount,
    lockedCount,
    entries: Object.freeze(entries),
  });
}

/**
 * Render `WorktreeAuditReport` as schema-versioned JSON/NDJSON or `--pretty` Markdown.
 */
export function renderWorktreeAuditOutput(
  report: WorktreeAuditReport,
  options: { readonly pretty?: boolean; readonly ndjson?: boolean } = {},
): string {
  if (!options.pretty) {
    return formatSchemaJson(
      { kind: "worktree-audit", ...report },
      { ndjson: Boolean(options.ndjson) },
    );
  }
  const lines = [
    "### Read-Only Worktree Audit",
    "",
    `Observed: \`${report.observedAt}\` | Total: \`${report.totalWorktrees}\` | Dirty: \`${report.dirtyCount}\` | Stale: \`${report.staleCount}\` | Locked: \`${report.lockedCount}\``,
    "",
    "| Path | Branch | Dirty | Detached | Locked | Stale | Notes |",
    "| --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const entry of report.entries) {
    lines.push(
      `| \`${escapeTableCell(entry.path)}\` | \`${escapeTableCell(entry.branch)}\` | ${entry.dirty} | ${entry.detached} | ${entry.locked} | ${entry.stale} | ${escapeTableCell(entry.reasons.join("; ") || "clean")} |`,
    );
  }
  if (report.entries.length === 0) {
    lines.push("| _none_ | - | false | false | false | false | none |");
  }
  return `${lines.join("\n")}\n`;
}

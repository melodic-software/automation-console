import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { isPlainObject } from "../terminal-shared.ts";

const MAX_BROWSE_ENTRIES = 200;
const MAX_RECENT_CWDS = 8;

/** HTTP-status-annotated error thrown by workspace browser containment guards. */
export class WorkspaceBrowserError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "WorkspaceBrowserError";
    this.status = status;
  }
}

interface WorkspacePlaybook {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly category: string;
  readonly defaultHarness: string;
  readonly promptTemplate: string;
}

interface WorkspaceLocationEntry {
  readonly id?: string | undefined;
  readonly label?: string | undefined;
  readonly name?: string | undefined;
  readonly root?: string | undefined;
  readonly path: string;
  readonly isGitRepo: boolean;
}

interface WorkspaceLocationsResponse {
  readonly schemaVersion: 1;
  readonly homeDir: string;
  readonly defaultWorkspace: string;
  readonly common: readonly WorkspaceLocationEntry[];
  readonly repos: readonly WorkspaceLocationEntry[];
  readonly recent: readonly WorkspaceLocationEntry[];
}

interface WorkspaceBrowseResponse {
  readonly schemaVersion: 1;
  readonly currentPath: string;
  readonly parentPath: string | null;
  readonly breadcrumbs: readonly { readonly name: string; readonly path: string }[];
  readonly entries: readonly {
    readonly name: string;
    readonly path: string;
    readonly isGitRepo: boolean;
  }[];
  readonly truncated: boolean;
}

/** Options configuring the $HOME-contained workspace browser and playbooks reader. */
export interface WorkspaceBrowserOptions {
  readonly configDir?: string | undefined;
  readonly homeDir?: string | undefined;
  readonly defaultWorkspace?: string | undefined;
  readonly repoRoots?: readonly string[] | undefined;
  readonly playbooks?: readonly WorkspacePlaybook[] | undefined;
}

/** Workspace locations, $HOME-contained directory explorer, and playbooks provider. */
export interface WorkspaceBrowser {
  readonly getLocations: (recentCwds?: readonly string[]) => WorkspaceLocationsResponse;
  readonly browseDirectory: (
    rawPath: string,
    opts?: { readonly showHidden?: boolean },
  ) => WorkspaceBrowseResponse;
  readonly readPlaybooks: () => {
    readonly schemaVersion: 1;
    readonly playbooks: readonly WorkspacePlaybook[];
  };
}

const DEFAULT_PLAYBOOKS: readonly WorkspacePlaybook[] = Object.freeze([
  Object.freeze({
    id: "audit-worktrees",
    title: "Audit & clean up worktrees",
    description: "Inspect local git worktrees for stale, dirty, or merged branches.",
    category: "maintenance",
    defaultHarness: "claude",
    promptTemplate: "Audit local git worktrees and recommend safe cleanup commands.",
  }),
  Object.freeze({
    id: "disk-space",
    title: "Inspect disk & /tmp space",
    description: "Check free filesystem headroom, /tmp usage, and top cache directories.",
    category: "maintenance",
    defaultHarness: "shell",
    promptTemplate: "df -h / /tmp ~ && du -sh /tmp ~/.cache 2>/dev/null | sort -hr | head -n 12",
  }),
  Object.freeze({
    id: "triage-blockers",
    title: "Triage active PR & CI blockers",
    description: "Summarize failing checks, merge conflicts, and review threads.",
    category: "hil",
    defaultHarness: "claude",
    promptTemplate: "Inspect open pull requests, failing CI checks, and unresolved review threads.",
  }),
  Object.freeze({
    id: "repo-drift",
    title: "Check repo config & convention drift",
    description: "Audit automation.json, workflows, and repo conventions for drift.",
    category: "audit",
    defaultHarness: "claude",
    promptTemplate: "Audit automation.json and workflow configuration for drift.",
  }),
]);

function resolveHomeReal(rawHome: string): string {
  try {
    return realpathSync(rawHome);
  } catch {
    return path.resolve(rawHome);
  }
}

function expandTilde(rawPath: string, homeReal: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed === "~") return homeReal;
  if (trimmed.startsWith("~/")) return path.join(homeReal, trimmed.slice(2));
  return path.resolve(trimmed);
}

function isInsideHome(candidateReal: string, homeReal: string): boolean {
  return candidateReal === homeReal || candidateReal.startsWith(`${homeReal}${path.sep}`);
}

function resolveContainedDirectory(rawPath: string, homeReal: string): string {
  const expanded = expandTilde(rawPath, homeReal);
  if (!existsSync(expanded)) {
    throw new WorkspaceBrowserError(`Directory not found: ${expanded}`, 404);
  }
  const real = realpathSync(expanded);
  if (!isInsideHome(real, homeReal)) {
    throw new WorkspaceBrowserError("Directory browsing is restricted to your home directory", 403);
  }
  if (!statSync(real).isDirectory()) {
    throw new WorkspaceBrowserError(`Path is not a directory: ${real}`, 400);
  }
  return real;
}

function isGitRepoDir(dirPath: string): boolean {
  return existsSync(path.join(dirPath, ".git"));
}

function readJsonRecord(filePath: string | null): Record<string, unknown> {
  if (!filePath || !existsSync(filePath)) return {};
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
    return isPlainObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function buildBreadcrumbs(
  currentReal: string,
  homeReal: string,
): readonly { readonly name: string; readonly path: string }[] {
  const crumbs: Array<{ readonly name: string; readonly path: string }> = [
    { name: "~", path: homeReal },
  ];
  if (currentReal === homeReal) return crumbs;
  let acc = homeReal;
  for (const part of path.relative(homeReal, currentReal).split(path.sep).filter(Boolean)) {
    acc = path.join(acc, part);
    crumbs.push({ name: part, path: acc });
  }
  return Object.freeze(crumbs);
}

function collectCommonBookmarks(
  rawCommon: unknown,
  homeReal: string,
): readonly WorkspaceLocationEntry[] {
  const list = Array.isArray(rawCommon) ? rawCommon : [{ id: "home", label: "Home", path: "~" }];
  const out: WorkspaceLocationEntry[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (!isPlainObject(item) || typeof item.path !== "string") continue;
    try {
      const resolved = resolveContainedDirectory(item.path, homeReal);
      if (seen.has(resolved)) continue;
      seen.add(resolved);
      out.push({
        id: String(item.id || path.basename(resolved)).trim(),
        label: String(item.label || path.basename(resolved)).trim(),
        path: resolved,
        isGitRepo: isGitRepoDir(resolved),
      });
    } catch {
      void 0;
    }
  }
  return Object.freeze(out);
}

function resolveContainedSubdirEntry(
  parentPath: string,
  name: string,
  homeReal: string,
): { readonly name: string; readonly path: string; readonly isGitRepo: boolean } | null {
  try {
    const real = realpathSync(path.join(parentPath, name));
    if (!isInsideHome(real, homeReal) || !statSync(real).isDirectory()) return null;
    return { name, path: real, isGitRepo: isGitRepoDir(real) };
  } catch {
    return null;
  }
}

function listContainedSubdirs(currentPath: string, homeReal: string, showHidden: boolean) {
  let dirEntries: import("node:fs").Dirent[];
  try {
    dirEntries = readdirSync(currentPath, { withFileTypes: true });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    throw new WorkspaceBrowserError(`Unable to read directory: ${msg}`, 403);
  }
  const dirs: Array<{ readonly name: string; readonly path: string; readonly isGitRepo: boolean }> =
    [];
  for (const entry of dirEntries) {
    if (!showHidden && entry.name.startsWith(".")) continue;
    const resolved = resolveContainedSubdirEntry(currentPath, entry.name, homeReal);
    if (resolved) dirs.push(resolved);
  }
  dirs.sort((a, b) => a.name.localeCompare(b.name));
  return dirs;
}

function collectDiscoveredRepos(
  rawRoots: readonly string[],
  homeReal: string,
): readonly WorkspaceLocationEntry[] {
  const repos: WorkspaceLocationEntry[] = [];
  const seen = new Set<string>();
  for (const rawRoot of rawRoots) {
    try {
      const rootReal = resolveContainedDirectory(rawRoot, homeReal);
      for (const dir of listContainedSubdirs(rootReal, homeReal, false)) {
        if (!dir.isGitRepo || seen.has(dir.path)) continue;
        seen.add(dir.path);
        repos.push({
          name: dir.name,
          path: dir.path,
          root: path.basename(rootReal),
          isGitRepo: true,
        });
      }
    } catch {
      void 0;
    }
  }
  repos.sort((a, b) => (a.name ?? "").localeCompare(b.name ?? ""));
  return Object.freeze(repos);
}

function collectRecentCwds(
  recentCwds: readonly string[],
  homeReal: string,
): readonly WorkspaceLocationEntry[] {
  const recent: WorkspaceLocationEntry[] = [];
  const seen = new Set<string>();
  for (const rawCwd of recentCwds) {
    if (!rawCwd.trim()) continue;
    try {
      const real = resolveContainedDirectory(rawCwd, homeReal);
      if (seen.has(real)) continue;
      seen.add(real);
      recent.push({ name: path.basename(real) || "~", path: real, isGitRepo: isGitRepoDir(real) });
      if (recent.length >= MAX_RECENT_CWDS) break;
    } catch {
      void 0;
    }
  }
  return Object.freeze(recent);
}

/** Create a $HOME-contained workspace locations, directory explorer, and playbooks provider. */
export function createWorkspaceBrowser(options: WorkspaceBrowserOptions = {}): WorkspaceBrowser {
  const locationsConfigPath = options.configDir
    ? path.join(options.configDir, "locations.json")
    : null;
  const playbooksConfigPath = options.configDir
    ? path.join(options.configDir, "playbooks.json")
    : null;
  const resolveHome = () => resolveHomeReal(options.homeDir ?? os.homedir());

  function getLocations(recentCwds: readonly string[] = []): WorkspaceLocationsResponse {
    const homeReal = resolveHome();
    const cfg = readJsonRecord(locationsConfigPath);
    const cfgRoots = Array.isArray(cfg.repoRoots)
      ? cfg.repoRoots.filter((r): r is string => typeof r === "string")
      : [];
    const repoRoots = [...new Set([...(options.repoRoots ?? []), ...cfgRoots])];
    const preferredDefault =
      options.defaultWorkspace?.trim() ||
      (typeof cfg.defaultWorkspace === "string" ? cfg.defaultWorkspace.trim() : "");

    let defaultWorkspace = homeReal;
    if (preferredDefault) {
      try {
        defaultWorkspace = resolveContainedDirectory(preferredDefault, homeReal);
      } catch {
        defaultWorkspace = homeReal;
      }
    }
    return Object.freeze({
      schemaVersion: 1 as const,
      homeDir: homeReal,
      defaultWorkspace,
      common: collectCommonBookmarks(cfg.common, homeReal),
      repos: collectDiscoveredRepos(repoRoots, homeReal),
      recent: collectRecentCwds(recentCwds, homeReal),
    });
  }

  function browseDirectory(
    rawPath: string,
    opts: { readonly showHidden?: boolean } = {},
  ): WorkspaceBrowseResponse {
    const homeReal = resolveHome();
    const currentPath = resolveContainedDirectory(rawPath || homeReal, homeReal);
    const parentCandidate = path.dirname(currentPath);
    const parentPath =
      currentPath !== homeReal && isInsideHome(parentCandidate, homeReal) ? parentCandidate : null;
    const dirs = listContainedSubdirs(currentPath, homeReal, Boolean(opts.showHidden));
    const truncated = dirs.length > MAX_BROWSE_ENTRIES;
    return Object.freeze({
      schemaVersion: 1 as const,
      currentPath,
      parentPath,
      breadcrumbs: buildBreadcrumbs(currentPath, homeReal),
      entries: Object.freeze(truncated ? dirs.slice(0, MAX_BROWSE_ENTRIES) : dirs),
      truncated,
    });
  }

  function readPlaybooks() {
    if (options.playbooks) {
      return Object.freeze({
        schemaVersion: 1 as const,
        playbooks: Object.freeze(options.playbooks),
      });
    }
    const cfg = readJsonRecord(playbooksConfigPath);
    const rawList = Array.isArray(cfg.playbooks) ? cfg.playbooks : null;
    if (!rawList) return Object.freeze({ schemaVersion: 1 as const, playbooks: DEFAULT_PLAYBOOKS });
    const playbooks = rawList
      .filter(
        (p): p is Record<string, unknown> =>
          isPlainObject(p) && typeof p.id === "string" && typeof p.title === "string",
      )
      .map((p) =>
        Object.freeze({
          id: String(p.id).trim(),
          title: String(p.title).trim(),
          description: typeof p.description === "string" ? p.description.trim() : "",
          category: typeof p.category === "string" ? p.category.trim() : "general",
          defaultHarness: typeof p.defaultHarness === "string" ? p.defaultHarness.trim() : "claude",
          promptTemplate: typeof p.promptTemplate === "string" ? p.promptTemplate : "",
        }),
      );
    return Object.freeze({ schemaVersion: 1 as const, playbooks: Object.freeze(playbooks) });
  }

  return Object.freeze({ getLocations, browseDirectory, readPlaybooks });
}

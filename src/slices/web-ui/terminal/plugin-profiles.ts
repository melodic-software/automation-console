import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  mergeTrustedSettingsWithPlugins,
  type ParsedPluginProfileYaml,
  parsePluginProfileYaml,
  writeMergedSettingsFile,
} from "./plugin-profiles-yaml.ts";

export { parsePluginProfileYaml };

const ALWAYS_ON_NAME = "always-on";
const SAFE_PROFILE_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/iu;

type PluginProfileLevel = "shipped" | "user" | "repository";

/** Resolved plugin-profile after merging the 3-level YAML cascade. */
export interface ResolvedPluginProfile {
  readonly id: string;
  readonly description: string;
  readonly keepsAlwaysOn: boolean;
  readonly sources: readonly PluginProfileLevel[];
  readonly plugins: readonly string[];
  readonly optional: readonly string[];
  readonly exclude: readonly string[];
  readonly trustedPluginIds?: readonly string[] | undefined;
  readonly hideSkills: readonly string[];
  readonly pluginDirs: readonly string[];
  readonly mcpConfig: string | null;
  readonly strictMcpConfig: boolean;
  readonly settings: string | null;
}

/** Discovery options for locating 3-level plugin-profiles YAML directories. */
export interface PluginProfileDiscoveryOptions {
  readonly shippedDirs?: readonly string[] | undefined;
  readonly userDir?: string | undefined;
  readonly projectDir?: string | undefined;
  readonly conventionHome?: string | undefined;
  readonly homeDir?: string | undefined;
}

/** Catalog returned by GET /api/plugin-profiles. */
export interface PluginProfileCatalog {
  readonly schemaVersion: 1;
  readonly searchedDirs: readonly { readonly level: PluginProfileLevel; readonly dir: string }[];
  readonly profiles: readonly ResolvedPluginProfile[];
}

interface RawProfileEntry {
  readonly level: PluginProfileLevel;
  readonly id: string;
  readonly parsed: ParsedPluginProfileYaml;
}

interface MutableResolved {
  readonly id: string;
  description: string;
  keepsAlwaysOn: boolean;
  readonly sources: Set<PluginProfileLevel>;
  readonly plugins: Set<string>;
  readonly optional: Set<string>;
  readonly exclude: Set<string>;
  readonly repoExclude: Set<string>;
  readonly trustedPluginIds: Set<string>;
  readonly hideSkills: Set<string>;
  readonly pluginDirs: Set<string>;
  mcpConfig: string | null;
  strictMcpConfig: boolean;
  settings: string | null;
}

function emptyMutable(id: string): MutableResolved {
  return {
    id,
    description: "",
    keepsAlwaysOn: true,
    sources: new Set(),
    plugins: new Set(),
    optional: new Set(),
    exclude: new Set(),
    repoExclude: new Set(),
    trustedPluginIds: new Set(),
    hideSkills: new Set(),
    pluginDirs: new Set(),
    mcpConfig: null,
    strictMcpConfig: false,
    settings: null,
  };
}

function applyRemovals(
  target: MutableResolved,
  parsed: ParsedPluginProfileYaml,
  isRepo: boolean,
  guarded: ReadonlySet<string>,
): void {
  for (const id of parsed.remove) {
    if (isRepo && (guarded.has(id) || target.trustedPluginIds.has(id))) continue;
    target.plugins.delete(id);
    target.optional.delete(id);
  }
  for (const id of parsed.exclude) {
    if (isRepo && (guarded.has(id) || target.trustedPluginIds.has(id))) continue;
    if (isRepo) target.repoExclude.add(id);
    else target.exclude.add(id);
  }
}

function applyTrustedConfigFields(target: MutableResolved, parsed: ParsedPluginProfileYaml): void {
  for (const id of parsed.plugins) target.trustedPluginIds.add(id);
  for (const id of parsed.exclude) target.trustedPluginIds.add(id);
  for (const dir of parsed.pluginDirs) target.pluginDirs.add(dir);
  if (parsed.mcpConfig) target.mcpConfig = parsed.mcpConfig;
  if (parsed.strictMcpConfig !== null) target.strictMcpConfig = parsed.strictMcpConfig;
  if (parsed.settings) target.settings = parsed.settings;
}

function applyLayer(
  target: MutableResolved,
  entry: RawProfileEntry,
  guarded: ReadonlySet<string>,
): void {
  const { parsed, level } = entry;
  const isRepo = level === "repository";
  target.sources.add(level);
  if (parsed.description) target.description = parsed.description;
  if (parsed.alwaysOn !== null && (!isRepo || parsed.alwaysOn)) {
    target.keepsAlwaysOn = parsed.alwaysOn;
  }
  for (const id of parsed.plugins) target.plugins.add(id);
  for (const id of parsed.optional) target.optional.add(id);
  applyRemovals(target, parsed, isRepo, guarded);
  for (const skill of parsed.hideSkills) target.hideSkills.add(skill);
  if (!isRepo) applyTrustedConfigFields(target, parsed);
}

function mergeAlwaysOnSets(
  base: MutableResolved,
  sets: {
    readonly plugins: Set<string>;
    readonly optional: Set<string>;
    readonly exclude: Set<string>;
    readonly repoExclude: Set<string>;
    readonly trusted: Set<string>;
    readonly hideSkills: Set<string>;
    readonly pluginDirs: Set<string>;
  },
): void {
  for (const id of base.plugins) if (!base.exclude.has(id)) sets.plugins.add(id);
  for (const id of base.optional) if (!base.exclude.has(id)) sets.optional.add(id);
  for (const ex of base.exclude) sets.exclude.add(ex);
  for (const ex of base.repoExclude) sets.repoExclude.add(ex);
  for (const id of base.trustedPluginIds) sets.trusted.add(id);
  for (const skill of base.hideSkills) sets.hideSkills.add(skill);
  for (const dir of base.pluginDirs) sets.pluginDirs.add(dir);
}

function finalizeProfile(
  prof: MutableResolved,
  alwaysOn: MutableResolved | null,
): ResolvedPluginProfile {
  const sets = {
    plugins: new Set(prof.plugins),
    optional: new Set(prof.optional),
    exclude: new Set(prof.exclude),
    repoExclude: new Set(prof.repoExclude),
    trusted: new Set(prof.trustedPluginIds),
    hideSkills: new Set(prof.hideSkills),
    pluginDirs: new Set(prof.pluginDirs),
  };
  const base = prof.keepsAlwaysOn && prof.id !== ALWAYS_ON_NAME ? alwaysOn : null;
  if (base) mergeAlwaysOnSets(base, sets);
  for (const ex of sets.repoExclude) if (!sets.trusted.has(ex)) sets.exclude.add(ex);
  for (const ex of sets.exclude) {
    sets.plugins.delete(ex);
    sets.optional.delete(ex);
  }
  const sortSet = (s: ReadonlySet<string>) =>
    Object.freeze([...s].sort((a, b) => a.localeCompare(b)));
  return Object.freeze({
    id: prof.id,
    description: prof.description,
    keepsAlwaysOn: prof.keepsAlwaysOn,
    sources: Object.freeze([...prof.sources]),
    plugins: sortSet(sets.plugins),
    optional: sortSet(sets.optional),
    exclude: sortSet(sets.exclude),
    trustedPluginIds: sortSet(sets.trusted),
    hideSkills: sortSet(sets.hideSkills),
    pluginDirs: sortSet(sets.pluginDirs),
    mcpConfig: prof.mcpConfig ?? base?.mcpConfig ?? null,
    strictMcpConfig: prof.strictMcpConfig || Boolean(base?.strictMcpConfig),
    settings: prof.settings ?? base?.settings ?? null,
  });
}

function readEntriesForDir(level: PluginProfileLevel, dir: string): RawProfileEntry[] {
  if (!dir || !existsSync(dir)) return [];
  let names: string[];
  try {
    names = readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && /\.ya?ml$/iu.test(e.name))
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
  const out: RawProfileEntry[] = [];
  for (const file of names) {
    const id = file.replace(/\.ya?ml$/iu, "").trim();
    if (!SAFE_PROFILE_ID_RE.test(id)) continue;
    try {
      out.push({
        level,
        id,
        parsed: parsePluginProfileYaml(readFileSync(path.join(dir, file), "utf8")),
      });
    } catch {
      void 0;
    }
  }
  return out;
}

function buildSearchLevels(options: PluginProfileDiscoveryOptions) {
  const homeDir = options.homeDir ?? os.homedir();
  const dirs: Array<{ readonly level: PluginProfileLevel; readonly dir: string }> = [];
  for (const dir of options.shippedDirs ?? []) {
    if (dir.trim()) dirs.push({ level: "shipped", dir: path.resolve(dir) });
  }
  dirs.push({
    level: "user",
    dir: path.resolve(options.userDir ?? path.join(homeDir, ".claude", "plugin-profiles")),
  });
  if (options.projectDir?.trim()) {
    const conv = options.conventionHome?.trim() || path.join("docs", "conventions");
    dirs.push({
      level: "repository",
      dir: path.resolve(options.projectDir, conv, "plugin-profiles"),
    });
  }
  return Object.freeze(dirs);
}

/** Discover and merge 3-level plugin-profile YAML files (shipped -> user -> repository). */
export function discoverPluginProfiles(
  options: PluginProfileDiscoveryOptions = {},
): PluginProfileCatalog {
  const searchedDirs = buildSearchLevels(options);
  const entries = searchedDirs.flatMap(({ level, dir }) => readEntriesForDir(level, dir));
  const baseAlwaysOn = emptyMutable(ALWAYS_ON_NAME);
  for (const e of entries) {
    if (e.id === ALWAYS_ON_NAME && e.level !== "repository") applyLayer(baseAlwaysOn, e, new Set());
  }
  const guarded = new Set([...baseAlwaysOn.plugins, ...baseAlwaysOn.optional]);
  const byId = new Map<string, MutableResolved>();
  for (const e of entries) {
    const acc = byId.get(e.id) ?? emptyMutable(e.id);
    applyLayer(acc, e, guarded);
    byId.set(e.id, acc);
  }
  const resolvedAlwaysOn = byId.get(ALWAYS_ON_NAME) ?? null;
  byId.delete(ALWAYS_ON_NAME);
  const profiles = [...byId.values()]
    .map((p) => finalizeProfile(p, resolvedAlwaysOn))
    .sort((a, b) => a.id.localeCompare(b.id));
  return Object.freeze({
    schemaVersion: 1 as const,
    searchedDirs,
    profiles: Object.freeze(profiles),
  });
}

function resolveUserPath(rawPath: string, homeDir: string): string {
  const expanded =
    rawPath === "~"
      ? homeDir
      : rawPath.startsWith("~/")
        ? path.join(homeDir, rawPath.slice(2))
        : rawPath;
  return path.resolve(expanded);
}

const SAFE_PLUGIN_NAME_RE = /^[a-z0-9][a-z0-9._-]*$/iu;

function resolveContainedPluginDir(realRoot: string, name: string): string | null {
  if (!SAFE_PLUGIN_NAME_RE.test(name) || name === "." || name === "..") return null;
  const candidate = path.join(realRoot, name);
  if (!existsSync(candidate)) return null;
  try {
    const realCandidate = realpathSync(candidate);
    const inRoot = realCandidate === realRoot || realCandidate.startsWith(`${realRoot}${path.sep}`);
    return inRoot && statSync(realCandidate).isDirectory() ? realCandidate : null;
  } catch {
    return null;
  }
}

function collectPluginDirArgs(
  profile: ResolvedPluginProfile,
  homeDir: string,
  pluginsRoot: string | undefined,
): string[] {
  const args: string[] = [];
  const added = new Set<string>();
  const add = (dir: string) => {
    if (added.has(dir)) return;
    added.add(dir);
    args.push("--plugin-dir", dir);
  };
  for (const rawDir of profile.pluginDirs) add(resolveUserPath(rawDir, homeDir));
  if (!pluginsRoot || !existsSync(pluginsRoot)) return args;
  let realRoot: string;
  try {
    realRoot = realpathSync(pluginsRoot);
  } catch {
    return args;
  }
  for (const pluginId of profile.plugins) {
    const name = pluginId.split("@")[0]?.trim() ?? "";
    const resolved = resolveContainedPluginDir(realRoot, name);
    if (resolved) add(resolved);
  }
  return args;
}

const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function buildEnabledPluginsMap(
  plugins: readonly string[],
  exclude: readonly string[],
): Record<string, boolean> {
  const map = Object.create(null) as Record<string, boolean>;
  for (const id of plugins) if (!UNSAFE_KEYS.has(id)) map[id] = true;
  for (const id of exclude) if (!UNSAFE_KEYS.has(id)) map[id] = false;
  return map;
}

/** Translate a resolved plugin profile into per-session Claude CLI flags without mutating global state. */
export function translatePluginProfileToClaudeArgs(
  profile: ResolvedPluginProfile,
  options: {
    readonly homeDir?: string | undefined;
    readonly pluginsRoot?: string | undefined;
    readonly settingsOutDir?: string | undefined;
  } = {},
): readonly string[] {
  const homeDir = options.homeDir ?? os.homedir();
  const args = collectPluginDirArgs(profile, homeDir, options.pluginsRoot);
  if (profile.mcpConfig) {
    args.push("--mcp-config", resolveUserPath(profile.mcpConfig, homeDir));
  }
  if (profile.strictMcpConfig) args.push("--strict-mcp-config");
  const hasPluginOverrides = profile.plugins.length > 0 || profile.exclude.length > 0;
  if (profile.settings && hasPluginOverrides) {
    const resolvedPath = resolveUserPath(profile.settings, homeDir);
    const overrides = buildEnabledPluginsMap(profile.plugins, profile.exclude);
    const trustedIds = new Set(profile.trustedPluginIds ?? []);
    const merged = mergeTrustedSettingsWithPlugins(resolvedPath, overrides, trustedIds);
    args.push(
      "--settings",
      writeMergedSettingsFile(merged, { homeDir, outDir: options.settingsOutDir }),
    );
  } else if (profile.settings) {
    args.push("--settings", resolveUserPath(profile.settings, homeDir));
  } else if (hasPluginOverrides) {
    args.push(
      "--settings",
      writeMergedSettingsFile(
        { enabledPlugins: buildEnabledPluginsMap(profile.plugins, profile.exclude) },
        { homeDir, outDir: options.settingsOutDir },
      ),
    );
  }
  return Object.freeze(args);
}

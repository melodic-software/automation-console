import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

/** Raw parsed fields from a single plugin-profile YAML file. */
export interface ParsedPluginProfileYaml {
  readonly description: string | null;
  readonly alwaysOn: boolean | null;
  readonly plugins: readonly string[];
  readonly optional: readonly string[];
  readonly remove: readonly string[];
  readonly exclude: readonly string[];
  readonly hideSkills: readonly string[];
  readonly pluginDirs: readonly string[];
  readonly mcpConfig: string | null;
  readonly strictMcpConfig: boolean | null;
  readonly settings: string | null;
}

type ListFieldKey = "plugins" | "optional" | "remove" | "exclude" | "hideSkills" | "pluginDirs";

interface MutableYamlProfile {
  description: string | null;
  alwaysOn: boolean | null;
  plugins: string[];
  optional: string[];
  remove: string[];
  exclude: string[];
  hideSkills: string[];
  pluginDirs: string[];
  mcpConfig: string | null;
  strictMcpConfig: boolean | null;
  settings: string | null;
}

const LIST_KEYS: Readonly<Record<string, ListFieldKey>> = Object.freeze({
  plugins: "plugins",
  optional: "optional",
  remove: "remove",
  exclude: "exclude",
  hide_skills: "hideSkills",
  plugin_dirs: "pluginDirs",
});

function unquoteScalar(raw: string): string {
  const s = raw.trim();
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    try {
      const p = JSON.parse(s) as unknown;
      return typeof p === "string" ? p : s.slice(1, -1);
    } catch {
      return s.slice(1, -1);
    }
  }
  return s.length >= 2 && s.startsWith("'") && s.endsWith("'")
    ? s.slice(1, -1).replaceAll("''", "'")
    : s;
}

function stripComment(line: string): string {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle && line[i - 1] !== "\\") inDouble = !inDouble;
    else if (ch === "#" && !inSingle && !inDouble && (i === 0 || /\s/u.test(line[i - 1] ?? ""))) {
      return line.slice(0, i);
    }
  }
  return line;
}

function parseBool(raw: string): boolean | null {
  const clean = unquoteScalar(raw).toLowerCase();
  return clean === "true" ? true : clean === "false" ? false : null;
}

function assignScalar(out: MutableYamlProfile, key: string, rawVal: string): void {
  const val = unquoteScalar(rawVal);
  if (key === "description" && val) out.description = val;
  else if (key === "always_on") out.alwaysOn = parseBool(rawVal);
  else if (key === "mcp_config" && val) out.mcpConfig = val;
  else if (key === "strict_mcp_config") out.strictMcpConfig = parseBool(rawVal);
  else if (key === "settings" && val) out.settings = val;
}

function applyYamlKeyLine(out: MutableYamlProfile, cleaned: string): ListFieldKey | null {
  const kv = /^([a-z0-9_]+)\s*:\s*(.*)$/iu.exec(cleaned.trim());
  if (!kv?.[1]) return null;
  const key = kv[1].toLowerCase();
  const rest = (kv[2] ?? "").trim();
  const mapped = Object.hasOwn(LIST_KEYS, key) ? LIST_KEYS[key] : undefined;
  if (mapped) {
    if (rest.startsWith("[") && rest.endsWith("]")) {
      out[mapped].push(...rest.slice(1, -1).split(",").map(unquoteScalar).filter(Boolean));
    }
    return mapped;
  }
  if (rest) assignScalar(out, key, rest);
  return null;
}

/** Parse a zero-dependency subset of a plugin-profile YAML document. */
export function parsePluginProfileYaml(text: string): ParsedPluginProfileYaml {
  const out: MutableYamlProfile = {
    description: null,
    alwaysOn: null,
    plugins: [],
    optional: [],
    remove: [],
    exclude: [],
    hideSkills: [],
    pluginDirs: [],
    mcpConfig: null,
    strictMcpConfig: null,
    settings: null,
  };
  let activeList: ListFieldKey | null = null;
  for (const rawLine of text.split(/\r?\n/u)) {
    const cleaned = stripComment(rawLine).trimEnd();
    if (!cleaned.trim()) continue;
    const itemMatch = /^\s*-\s+(.+)$/u.exec(cleaned);
    if (itemMatch?.[1] && activeList) {
      out[activeList].push(unquoteScalar(itemMatch[1]));
      continue;
    }
    activeList = applyYamlKeyLine(out, cleaned);
  }
  return Object.freeze({
    ...out,
    plugins: Object.freeze(out.plugins),
    optional: Object.freeze(out.optional),
    remove: Object.freeze(out.remove),
    exclude: Object.freeze(out.exclude),
    hideSkills: Object.freeze(out.hideSkills),
    pluginDirs: Object.freeze(out.pluginDirs),
  });
}

const UNSAFE_SETTINGS_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function assertPrivateSettingsDir(dirPath: string): void {
  const st = lstatSync(dirPath);
  if (st.isSymbolicLink() || !st.isDirectory()) {
    throw new Error(`Settings directory must be a non-symlink directory: ${dirPath}`);
  }
  if (typeof process.getuid === "function" && st.uid !== process.getuid()) {
    throw new Error(`Settings directory is not owned by the current user: ${dirPath}`);
  }
  if ((st.mode & 0o077) !== 0) {
    throw new Error(`Settings directory permissions must not allow group/other access: ${dirPath}`);
  }
}

/** Persist merged Claude CLI settings JSON to a 0o600 file inside a verified private 0o700 directory. */
export function writeMergedSettingsFile(
  payload: Record<string, unknown>,
  options: { readonly homeDir?: string | undefined; readonly outDir?: string | undefined } = {},
): string {
  const outDir =
    options.outDir ??
    path.join(options.homeDir ?? os.homedir(), ".cache", "automation-console", "claude-settings");
  if (!existsSync(outDir)) {
    mkdirSync(outDir, { recursive: true, mode: 0o700 });
    try {
      chmodSync(outDir, 0o700);
    } catch {
      void 0;
    }
  }
  assertPrivateSettingsDir(outDir);
  const filePath = path.join(outDir, `settings-${process.pid}-${randomUUID().slice(0, 8)}.json`);
  writeFileSync(filePath, `${JSON.stringify(payload)}\n`, {
    encoding: "utf8",
    mode: 0o600,
    flag: "wx",
  });
  return filePath;
}

function readTrustedSettings(settingsPath: string): unknown {
  const text = readFileSync(settingsPath, "utf8");
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error(
      `trusted settings file ${settingsPath} is not valid JSON. Fix: open it in an editor that checks JSON and correct the marked place; comments, trailing commas and a byte order mark are not allowed. Not a fix: deleting the file`,
    );
  }
}

/** Merge plugin enable/disable overrides with a trusted settings JSON file without letting repo entries clobber trusted keys. */
export function mergeTrustedSettingsWithPlugins(
  settingsPath: string,
  overrides: Record<string, boolean>,
  trustedIds: ReadonlySet<string>,
): Record<string, unknown> {
  const raw = readTrustedSettings(settingsPath);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(
      `trusted settings file ${settingsPath} is not a JSON object. Fix: write the Claude Code settings as "key": value pairs between { and }. Not a fix: an empty object, or deleting the file`,
    );
  }
  const base = raw as Record<string, unknown>;
  const existing =
    base.enabledPlugins &&
    typeof base.enabledPlugins === "object" &&
    !Array.isArray(base.enabledPlugins)
      ? (base.enabledPlugins as Record<string, unknown>)
      : {};
  const merged = Object.create(null) as Record<string, unknown>;
  for (const [k, v] of Object.entries(overrides)) if (!trustedIds.has(k)) merged[k] = v;
  for (const [k, v] of Object.entries(existing)) if (!UNSAFE_SETTINGS_KEYS.has(k)) merged[k] = v;
  for (const [k, v] of Object.entries(overrides)) if (trustedIds.has(k)) merged[k] = v;
  return { ...base, enabledPlugins: merged };
}

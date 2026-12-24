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

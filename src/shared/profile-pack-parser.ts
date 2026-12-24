import type { CapacityPolicyThresholds } from "./capacity-policy.ts";
import { isPlainObject } from "./guards.ts";
import { errPortResult, okPortResult, type PortResult } from "./ports/index.ts";

/** Precedence layers in the declarative profile merge cascade (lowest to highest). */
export type ProfileLayerSource =
  "defaults" | "orgRegistry" | "profile" | "config" | "repoAutomation";

/** Workspace directory layout configured by a console profile pack. */
export interface ProfileWorkspaceConfig {
  readonly defaultWorkspace?: string;
  readonly repoRoots: readonly string[];
  readonly worktreeRoot?: string;
}

/** Declarative operator playbook attached to a console profile pack. */
export interface ConsolePlaybook {
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly trigger?: string;
  readonly lane?: "local" | "cloud-actions" | "auto";
  readonly requiresApproval?: boolean;
  readonly steps: readonly string[];
}

/** Reference to a declarative YAML plugin profile file. */
export interface PluginProfileRef {
  readonly id: string;
  readonly yamlPath: string;
  readonly enabled: boolean;
  readonly scope?: "global" | "org" | "repo";
}

/** Label classification overrides supplied by a profile pack. */
export interface ProfileLabelConventions {
  readonly workStatusField?: string;
  readonly humanGateTokens?: readonly string[];
}

/** Declarative partial capacity overrides in a profile pack. */
export type ProfileCapacityOverrides = Partial<
  Pick<
    CapacityPolicyThresholds,
    | "maxConcurrentLocalAgents"
    | "maxCpuUtilizationRatio"
    | "minMemAvailableBytes"
    | "minMemAvailableRatio"
    | "minWorktreesFreeBytes"
    | "minTmpFreeBytes"
  >
>;

/** Partial declarative layer merged into a resolved ConsoleProfilePack. */
export interface ConsoleProfileLayer {
  readonly schemaVersion?: 1;
  readonly profileId?: string;
  readonly description?: string;
  readonly workspaces?: Partial<ProfileWorkspaceConfig>;
  readonly playbooks?: readonly ConsolePlaybook[];
  readonly pluginProfiles?: readonly PluginProfileRef[];
  readonly capacity?: ProfileCapacityOverrides;
  readonly labels?: ProfileLabelConventions;
}

const KNOWN_LAYER_KEYS: ReadonlySet<string> = new Set([
  "$schema",
  "schemaVersion",
  "profileId",
  "description",
  "workspaces",
  "playbooks",
  "pluginProfiles",
  "capacity",
  "labels",
]);

const VALID_LANES = new Set<NonNullable<ConsolePlaybook["lane"]>>([
  "local",
  "cloud-actions",
  "auto",
]);
const VALID_SCOPES = new Set<NonNullable<PluginProfileRef["scope"]>>(["global", "org", "repo"]);

function readOptTrimmed(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseStringArray(raw: unknown, field: string): PortResult<readonly string[]> {
  if (!Array.isArray(raw)) {
    return errPortResult({ code: "INVALID_PROFILE", message: `${field} must be an array` });
  }
  const out: string[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const val = readOptTrimmed(raw[i]);
    if (!val || val.includes("\0")) {
      return errPortResult({
        code: "INVALID_PROFILE",
        message: `${field}[${i}] must be a non-empty string without NUL bytes`,
      });
    }
    out.push(val);
  }
  return okPortResult(Object.freeze(out));
}

function parseWorkspaces(raw: unknown): PortResult<Partial<ProfileWorkspaceConfig>> {
  if (!isPlainObject(raw)) {
    return errPortResult({ code: "INVALID_PROFILE", message: "workspaces must be an object" });
  }
  const defaultWorkspace = readOptTrimmed(raw.defaultWorkspace);
  const worktreeRoot = readOptTrimmed(raw.worktreeRoot);
  if (defaultWorkspace?.includes("\0") || worktreeRoot?.includes("\0")) {
    return errPortResult({
      code: "INVALID_PROFILE",
      message: "workspace path must not contain NUL bytes",
    });
  }
  let repoRoots: readonly string[] | undefined;
  if (raw.repoRoots !== undefined) {
    const parsed = parseStringArray(raw.repoRoots, "workspaces.repoRoots");
    if (!parsed.ok) return parsed;
    repoRoots = parsed.value;
  }
  return okPortResult(
    Object.freeze({
      ...(defaultWorkspace ? { defaultWorkspace } : {}),
      ...(worktreeRoot ? { worktreeRoot } : {}),
      ...(repoRoots ? { repoRoots } : {}),
    }),
  );
}

function parsePlaybookEntry(entry: unknown, idx: number): PortResult<ConsolePlaybook> {
  if (!isPlainObject(entry)) {
    return errPortResult({
      code: "INVALID_PROFILE",
      message: `playbooks[${idx}] must be an object`,
    });
  }
  const id = readOptTrimmed(entry.id);
  const title = readOptTrimmed(entry.title);
  if (!id || !title) {
    return errPortResult({
      code: "INVALID_PROFILE",
      message: `playbooks[${idx}] requires non-empty id and title`,
    });
  }
  const steps = parseStringArray(entry.steps, `playbooks[${idx}].steps`);
  if (!steps.ok) return steps;
  const rawLane = readOptTrimmed(entry.lane);
  if (rawLane && !VALID_LANES.has(rawLane as NonNullable<ConsolePlaybook["lane"]>)) {
    return errPortResult({
      code: "INVALID_PROFILE",
      message: `playbooks[${idx}].lane must be local, cloud-actions, or auto`,
    });
  }
  const lane = rawLane as NonNullable<ConsolePlaybook["lane"]> | undefined;
  const description = readOptTrimmed(entry.description);
  const trigger = readOptTrimmed(entry.trigger);
  return okPortResult(
    Object.freeze({
      id,
      title,
      steps: steps.value,
      ...(description ? { description } : {}),
      ...(trigger ? { trigger } : {}),
      ...(lane ? { lane } : {}),
      ...(typeof entry.requiresApproval === "boolean"
        ? { requiresApproval: entry.requiresApproval }
        : {}),
    }),
  );
}

function parsePluginProfileEntry(entry: unknown, idx: number): PortResult<PluginProfileRef> {
  if (!isPlainObject(entry)) {
    return errPortResult({
      code: "INVALID_PROFILE",
      message: `pluginProfiles[${idx}] must be an object`,
    });
  }
  const id = readOptTrimmed(entry.id);
  const yamlPath = readOptTrimmed(entry.yamlPath);
  if (!id || !yamlPath || yamlPath.includes("\0") || !/\.ya?ml$/iu.test(yamlPath)) {
    return errPortResult({
      code: "INVALID_PROFILE",
      message: `pluginProfiles[${idx}] requires id and a .yaml/.yml yamlPath`,
    });
  }
  const rawScope = readOptTrimmed(entry.scope);
  if (rawScope && !VALID_SCOPES.has(rawScope as NonNullable<PluginProfileRef["scope"]>)) {
    return errPortResult({
      code: "INVALID_PROFILE",
      message: `pluginProfiles[${idx}].scope must be global, org, or repo`,
    });
  }
  const scope = rawScope as NonNullable<PluginProfileRef["scope"]> | undefined;
  return okPortResult(
    Object.freeze({
      id,
      yamlPath,
      enabled: typeof entry.enabled === "boolean" ? entry.enabled : true,
      ...(scope ? { scope } : {}),
    }),
  );
}

function validateCapacityField(field: keyof ProfileCapacityOverrides, val: unknown): string | null {
  if (typeof val !== "number" || !Number.isFinite(val)) {
    return `capacity.${field} must be a finite number`;
  }
  if (field === "maxConcurrentLocalAgents") {
    return Number.isInteger(val) && val >= 1
      ? null
      : "capacity.maxConcurrentLocalAgents must be an integer >= 1";
  }
  if (field === "maxCpuUtilizationRatio" || field === "minMemAvailableRatio") {
    return val >= 0 && val <= 1 ? null : `capacity.${field} must be between 0 and 1`;
  }
  return Number.isInteger(val) && val >= 0
    ? null
    : `capacity.${field} must be a non-negative integer`;
}

function parseCapacity(raw: unknown): PortResult<ProfileCapacityOverrides> {
  if (!isPlainObject(raw)) {
    return errPortResult({ code: "INVALID_PROFILE", message: "capacity must be an object" });
  }
  const out: Record<string, number> = {};
  const numericFields: readonly (keyof ProfileCapacityOverrides)[] = [
    "maxConcurrentLocalAgents",
    "maxCpuUtilizationRatio",
    "minMemAvailableBytes",
    "minMemAvailableRatio",
    "minWorktreesFreeBytes",
    "minTmpFreeBytes",
  ];
  for (const field of numericFields) {
    const val = raw[field];
    if (val === undefined) continue;
    const err = validateCapacityField(field, val);
    if (err) return errPortResult({ code: "INVALID_PROFILE", message: err });
    out[field] = val as number;
  }
  return okPortResult(Object.freeze(out as ProfileCapacityOverrides));
}

function parseLabels(raw: unknown): PortResult<ProfileLabelConventions> {
  if (!isPlainObject(raw)) {
    return errPortResult({ code: "INVALID_PROFILE", message: "labels must be an object" });
  }
  const workStatusField = readOptTrimmed(raw.workStatusField);
  let humanGateTokens: readonly string[] | undefined;
  if (raw.humanGateTokens !== undefined) {
    const parsed = parseStringArray(raw.humanGateTokens, "labels.humanGateTokens");
    if (!parsed.ok) return parsed;
    humanGateTokens = parsed.value;
  }
  return okPortResult(
    Object.freeze({
      ...(workStatusField ? { workStatusField } : {}),
      ...(humanGateTokens ? { humanGateTokens } : {}),
    }),
  );
}

function parseList<T>(
  raw: unknown,
  field: string,
  parseItem: (entry: unknown, idx: number) => PortResult<T>,
): PortResult<readonly T[]> {
  if (!Array.isArray(raw)) {
    return errPortResult({ code: "INVALID_PROFILE", message: `${field} must be an array` });
  }
  const out: T[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const item = parseItem(raw[i], i);
    if (!item.ok) return item;
    out.push(item.value);
  }
  return okPortResult(Object.freeze(out));
}

function validateLayerEnvelope(
  raw: unknown,
  layerName: ProfileLayerSource,
): PortResult<Record<string, unknown>> {
  if (!isPlainObject(raw)) {
    return errPortResult({
      code: "INVALID_PROFILE",
      message: `${layerName} profile layer must be a JSON object`,
    });
  }
  for (const key of Object.keys(raw)) {
    if (!KNOWN_LAYER_KEYS.has(key)) {
      return errPortResult({
        code: "INVALID_PROFILE",
        message: `Unknown key "${key}" in ${layerName} profile layer`,
      });
    }
  }
  if (raw.schemaVersion !== undefined && raw.schemaVersion !== 1) {
    return errPortResult({
      code: "INVALID_PROFILE",
      message: `${layerName} schemaVersion must be 1`,
    });
  }
  if (
    layerName === "repoAutomation" &&
    (raw.workspaces !== undefined || raw.pluginProfiles !== undefined)
  ) {
    return errPortResult({
      code: "FORBIDDEN_REPO_OVERRIDE",
      message: "repoAutomation layer may not override host workspaces or pluginProfiles",
    });
  }
  return okPortResult(raw);
}

function parseOptionalSection<T>(
  value: unknown,
  parser: (raw: unknown) => PortResult<T>,
): PortResult<T | undefined> {
  return value === undefined ? okPortResult(undefined) : parser(value);
}

/** Validate and parse an untrusted declarative console profile layer object. */
export function parseConsoleProfileLayer(
  raw: unknown,
  layerName: ProfileLayerSource,
): PortResult<ConsoleProfileLayer> {
  const env = validateLayerEnvelope(raw, layerName);
  if (!env.ok) return env;
  const obj = env.value;

  const workspaces = parseOptionalSection(obj.workspaces, parseWorkspaces);
  if (!workspaces.ok) return workspaces;
  const playbooks = parseOptionalSection(obj.playbooks, (v) =>
    parseList(v, "playbooks", parsePlaybookEntry),
  );
  if (!playbooks.ok) return playbooks;
  const pluginProfiles = parseOptionalSection(obj.pluginProfiles, (v) =>
    parseList(v, "pluginProfiles", parsePluginProfileEntry),
  );
  if (!pluginProfiles.ok) return pluginProfiles;
  const capacity = parseOptionalSection(obj.capacity, parseCapacity);
  if (!capacity.ok) return capacity;
  const labels = parseOptionalSection(obj.labels, parseLabels);
  if (!labels.ok) return labels;

  const profileId = readOptTrimmed(obj.profileId);
  const description = readOptTrimmed(obj.description);
  return okPortResult(
    Object.freeze({
      ...(obj.schemaVersion === 1 ? { schemaVersion: 1 as const } : {}),
      ...(profileId ? { profileId } : {}),
      ...(description ? { description } : {}),
      ...(workspaces.value ? { workspaces: workspaces.value } : {}),
      ...(playbooks.value ? { playbooks: playbooks.value } : {}),
      ...(pluginProfiles.value ? { pluginProfiles: pluginProfiles.value } : {}),
      ...(capacity.value ? { capacity: capacity.value } : {}),
      ...(labels.value ? { labels: labels.value } : {}),
    }),
  );
}

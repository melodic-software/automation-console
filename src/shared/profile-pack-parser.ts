import type { CapacityPolicyThresholds } from "./capacity-policy.ts";
import { isPlainObject } from "./guards.ts";
import { errPortResult, okPortResult, type PortResult } from "./ports/index.ts";
import { readTrimmedStr } from "./telemetry-usage.ts";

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

function invalidProfile(message: string): PortResult<never> {
  return errPortResult({ code: "INVALID_PROFILE", message });
}

function parseStringArray(raw: unknown, field: string): PortResult<readonly string[]> {
  return parseList(raw, field, (entry, idx) => {
    const val = readTrimmedStr(entry);
    return !val || val.includes("\0")
      ? invalidProfile(`${field}[${idx}] must be a non-empty string without NUL bytes`)
      : okPortResult(val);
  });
}

function parseWorkspaces(raw: unknown): PortResult<Partial<ProfileWorkspaceConfig>> {
  if (!isPlainObject(raw)) {
    return invalidProfile("workspaces must be an object");
  }
  const defaultWorkspace = readTrimmedStr(raw.defaultWorkspace);
  const worktreeRoot = readTrimmedStr(raw.worktreeRoot);
  if (defaultWorkspace?.includes("\0") || worktreeRoot?.includes("\0")) {
    return invalidProfile("workspace path must not contain NUL bytes");
  }
  const repoRoots = parseOptionalSection(raw.repoRoots, (v) =>
    parseStringArray(v, "workspaces.repoRoots"),
  );
  if (!repoRoots.ok) return repoRoots;
  return okPortResult(
    Object.freeze({
      ...(defaultWorkspace ? { defaultWorkspace } : {}),
      ...(worktreeRoot ? { worktreeRoot } : {}),
      ...(repoRoots.value ? { repoRoots: repoRoots.value } : {}),
    }),
  );
}

function parsePlaybookEntry(entry: unknown, idx: number): PortResult<ConsolePlaybook> {
  if (!isPlainObject(entry)) {
    return invalidProfile(`playbooks[${idx}] must be an object`);
  }
  const id = readTrimmedStr(entry.id);
  const title = readTrimmedStr(entry.title);
  if (!id || !title) {
    return invalidProfile(`playbooks[${idx}] requires non-empty id and title`);
  }
  const steps = parseStringArray(entry.steps, `playbooks[${idx}].steps`);
  if (!steps.ok) return steps;
  const rawLane = readTrimmedStr(entry.lane);
  if (rawLane && !VALID_LANES.has(rawLane as NonNullable<ConsolePlaybook["lane"]>)) {
    return invalidProfile(`playbooks[${idx}].lane must be local, cloud-actions, or auto`);
  }
  const lane = rawLane as NonNullable<ConsolePlaybook["lane"]> | undefined;
  const description = readTrimmedStr(entry.description);
  const trigger = readTrimmedStr(entry.trigger);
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
    return invalidProfile(`pluginProfiles[${idx}] must be an object`);
  }
  const id = readTrimmedStr(entry.id);
  const yamlPath = readTrimmedStr(entry.yamlPath);
  if (!id || !yamlPath || yamlPath.includes("\0") || !/\.ya?ml$/iu.test(yamlPath)) {
    return invalidProfile(`pluginProfiles[${idx}] requires id and a .yaml/.yml yamlPath`);
  }
  const rawScope = readTrimmedStr(entry.scope);
  if (rawScope && !VALID_SCOPES.has(rawScope as NonNullable<PluginProfileRef["scope"]>)) {
    return invalidProfile(`pluginProfiles[${idx}].scope must be global, org, or repo`);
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

interface CapacityFieldRule {
  readonly kind: "positive-int" | "ratio" | "non-negative-int";
  readonly tighten: "min" | "max";
}

export const CAPACITY_FIELD_RULES: Readonly<
  Record<keyof ProfileCapacityOverrides, CapacityFieldRule>
> = Object.freeze({
  maxConcurrentLocalAgents: { kind: "positive-int", tighten: "min" },
  maxCpuUtilizationRatio: { kind: "ratio", tighten: "min" },
  minMemAvailableBytes: { kind: "non-negative-int", tighten: "max" },
  minMemAvailableRatio: { kind: "ratio", tighten: "max" },
  minWorktreesFreeBytes: { kind: "non-negative-int", tighten: "max" },
  minTmpFreeBytes: { kind: "non-negative-int", tighten: "max" },
});

function validateCapacityField(field: keyof ProfileCapacityOverrides, val: unknown): string | null {
  if (typeof val !== "number" || !Number.isFinite(val)) {
    return `capacity.${field} must be a finite number`;
  }
  const { kind } = CAPACITY_FIELD_RULES[field];
  if (kind === "ratio") {
    return val >= 0 && val <= 1 ? null : `capacity.${field} must be between 0 and 1`;
  }
  if (kind === "positive-int") {
    return Number.isInteger(val) && val >= 1 ? null : `capacity.${field} must be an integer >= 1`;
  }
  return Number.isInteger(val) && val >= 0
    ? null
    : `capacity.${field} must be a non-negative integer`;
}

function parseCapacity(raw: unknown): PortResult<ProfileCapacityOverrides> {
  if (!isPlainObject(raw)) return invalidProfile("capacity must be an object");
  const out: Record<string, number> = {};
  for (const field of Object.keys(CAPACITY_FIELD_RULES) as (keyof ProfileCapacityOverrides)[]) {
    const val = raw[field];
    if (val === undefined) continue;
    const err = validateCapacityField(field, val);
    if (err) return invalidProfile(err);
    out[field] = val as number;
  }
  return okPortResult(Object.freeze(out as ProfileCapacityOverrides));
}

function parseLabels(raw: unknown): PortResult<ProfileLabelConventions> {
  if (!isPlainObject(raw)) {
    return invalidProfile("labels must be an object");
  }
  const workStatusField = readTrimmedStr(raw.workStatusField);
  const humanGateTokens = parseOptionalSection(raw.humanGateTokens, (v) =>
    parseStringArray(v, "labels.humanGateTokens"),
  );
  if (!humanGateTokens.ok) return humanGateTokens;
  return okPortResult(
    Object.freeze({
      ...(workStatusField ? { workStatusField } : {}),
      ...(humanGateTokens.value ? { humanGateTokens: humanGateTokens.value } : {}),
    }),
  );
}

function parseList<T>(
  raw: unknown,
  field: string,
  parseItem: (entry: unknown, idx: number) => PortResult<T>,
): PortResult<readonly T[]> {
  if (!Array.isArray(raw)) {
    return invalidProfile(`${field} must be an array`);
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
    return invalidProfile(`${layerName} profile layer must be a JSON object`);
  }
  for (const key of Object.keys(raw)) {
    if (!KNOWN_LAYER_KEYS.has(key)) {
      return invalidProfile(`Unknown key "${key}" in ${layerName} profile layer`);
    }
  }
  if (raw.schemaVersion !== undefined && raw.schemaVersion !== 1) {
    return invalidProfile(`${layerName} schemaVersion must be 1`);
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

  const profileId = readTrimmedStr(obj.profileId);
  const description = readTrimmedStr(obj.description);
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

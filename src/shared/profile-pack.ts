import { DEFAULT_CAPACITY_POLICY_THRESHOLDS } from "./capacity-policy.ts";
import {
  type ConsolePlaybook,
  type ConsoleProfileLayer,
  type PluginProfileRef,
  type ProfileCapacityOverrides,
  type ProfileLabelConventions,
  type ProfileLayerSource,
  type ProfileWorkspaceConfig,
  parseConsoleProfileLayer,
} from "./profile-pack-parser.ts";

export {
  type ConsolePlaybook,
  type ConsoleProfileLayer,
  type PluginProfileRef,
  type ProfileCapacityOverrides,
  type ProfileLabelConventions,
  type ProfileLayerSource,
  type ProfileWorkspaceConfig,
  parseConsoleProfileLayer,
};

/** Complete resolved declarative console profile pack after layered merge. */
export interface ConsoleProfilePack {
  readonly schemaVersion: 1;
  readonly profileId: string;
  readonly description?: string;
  readonly workspaces: ProfileWorkspaceConfig;
  readonly playbooks: readonly ConsolePlaybook[];
  readonly pluginProfiles: readonly PluginProfileRef[];
  readonly capacity: ProfileCapacityOverrides;
  readonly labels: ProfileLabelConventions;
  readonly appliedLayers: readonly ProfileLayerSource[];
  readonly fieldSources: Readonly<Record<string, ProfileLayerSource>>;
}

/** Cascade inputs ordered from lowest precedence (defaults) to highest (repoAutomation). */
export interface ConsoleProfileCascadeInput {
  readonly defaults?: ConsoleProfileLayer | undefined;
  readonly orgRegistry?: ConsoleProfileLayer | undefined;
  readonly profile?: ConsoleProfileLayer | undefined;
  readonly config?: ConsoleProfileLayer | undefined;
  readonly repoAutomation?: ConsoleProfileLayer | undefined;
}

const LAYER_ORDER: readonly ProfileLayerSource[] = Object.freeze([
  "defaults",
  "orgRegistry",
  "profile",
  "config",
  "repoAutomation",
]);

/** Built-in baseline defaults for the declarative profile cascade. */
export const DEFAULT_CONSOLE_PROFILE_LAYER: ConsoleProfileLayer = Object.freeze({
  schemaVersion: 1 as const,
  profileId: "default",
  workspaces: Object.freeze({ repoRoots: Object.freeze([]) }),
  playbooks: Object.freeze([]),
  pluginProfiles: Object.freeze([]),
  capacity: Object.freeze({}),
  labels: Object.freeze({ workStatusField: "Work status" }),
});

function mergeById<T extends { readonly id: string }>(
  base: readonly T[],
  incoming: readonly T[],
): readonly T[] {
  const byId = new Map<string, T>();
  for (const item of base) byId.set(item.id, item);
  for (const item of incoming) byId.set(item.id, item);
  return Object.freeze([...byId.values()]);
}

function mergeUniqueStrings(
  base: readonly string[],
  incoming: readonly string[],
): readonly string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of [...base, ...incoming]) {
    if (!seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return Object.freeze(out);
}

interface MutableProfileAccumulator {
  profileId: string;
  description?: string;
  defaultWorkspace?: string;
  worktreeRoot?: string;
  repoRoots: readonly string[];
  playbooks: readonly ConsolePlaybook[];
  pluginProfiles: readonly PluginProfileRef[];
  capacity: Record<string, number>;
  workStatusField?: string;
  humanGateTokens: readonly string[];
  readonly appliedLayers: ProfileLayerSource[];
  readonly fieldSources: Record<string, ProfileLayerSource>;
}

const UPPER_CAP_FIELDS = new Set(["maxConcurrentLocalAgents", "maxCpuUtilizationRatio"]);

function mergePlaybooksForLayer(
  base: readonly ConsolePlaybook[],
  incoming: readonly ConsolePlaybook[],
  source: ProfileLayerSource,
): readonly ConsolePlaybook[] {
  if (source !== "repoAutomation") return mergeById(base, incoming);
  const existingIds = new Set(base.map((p) => p.id));
  const appended: ConsolePlaybook[] = [...base];
  for (const item of incoming) {
    if (existingIds.has(item.id)) continue;
    existingIds.add(item.id);
    appended.push(Object.freeze({ ...item, requiresApproval: true }));
  }
  return Object.freeze(appended);
}

function resolveTightenedCapacityValue(
  key: keyof ProfileCapacityOverrides,
  current: number | undefined,
  incoming: number,
): number {
  const baseline = current ?? DEFAULT_CAPACITY_POLICY_THRESHOLDS[key];
  return UPPER_CAP_FIELDS.has(key) ? Math.min(baseline, incoming) : Math.max(baseline, incoming);
}

function applyCapacityOverrides(
  acc: MutableProfileAccumulator,
  source: ProfileLayerSource,
  capacity: ProfileCapacityOverrides,
): void {
  for (const [rawKey, v] of Object.entries(capacity)) {
    if (typeof v !== "number") continue;
    const key = rawKey as keyof ProfileCapacityOverrides;
    const nextValue =
      source === "repoAutomation" ? resolveTightenedCapacityValue(key, acc.capacity[key], v) : v;
    if (source === "repoAutomation" && acc.capacity[key] === nextValue) continue;
    acc.capacity[key] = nextValue;
    acc.fieldSources[`capacity.${key}`] = source;
  }
}

function applyWorkspaceAndLabelFields(
  acc: MutableProfileAccumulator,
  source: ProfileLayerSource,
  layer: ConsoleProfileLayer,
): void {
  if (source !== "repoAutomation") {
    if (layer.workspaces?.defaultWorkspace) {
      acc.defaultWorkspace = layer.workspaces.defaultWorkspace;
      acc.fieldSources["workspaces.defaultWorkspace"] = source;
    }
    if (layer.workspaces?.worktreeRoot) {
      acc.worktreeRoot = layer.workspaces.worktreeRoot;
      acc.fieldSources["workspaces.worktreeRoot"] = source;
    }
    if (layer.workspaces?.repoRoots?.length) {
      acc.repoRoots = mergeUniqueStrings(acc.repoRoots, layer.workspaces.repoRoots);
      acc.fieldSources["workspaces.repoRoots"] = source;
    }
  }
  if (layer.labels?.workStatusField) {
    acc.workStatusField = layer.labels.workStatusField;
    acc.fieldSources["labels.workStatusField"] = source;
  }
  if (layer.labels?.humanGateTokens?.length) {
    acc.humanGateTokens = mergeUniqueStrings(acc.humanGateTokens, layer.labels.humanGateTokens);
    acc.fieldSources["labels.humanGateTokens"] = source;
  }
}

function applyLayer(
  acc: MutableProfileAccumulator,
  source: ProfileLayerSource,
  layer: ConsoleProfileLayer,
): void {
  acc.appliedLayers.push(source);
  if (layer.profileId && source !== "repoAutomation") {
    acc.profileId = layer.profileId;
    acc.fieldSources.profileId = source;
  }
  if (layer.description && source !== "repoAutomation") {
    acc.description = layer.description;
    acc.fieldSources.description = source;
  }
  applyWorkspaceAndLabelFields(acc, source, layer);
  if (layer.playbooks?.length) {
    const nextPlaybooks = mergePlaybooksForLayer(acc.playbooks, layer.playbooks, source);
    if (nextPlaybooks.length !== acc.playbooks.length || source !== "repoAutomation") {
      acc.playbooks = nextPlaybooks;
      acc.fieldSources.playbooks = source;
    }
  }
  if (layer.pluginProfiles?.length && source !== "repoAutomation") {
    acc.pluginProfiles = mergeById(acc.pluginProfiles, layer.pluginProfiles);
    acc.fieldSources.pluginProfiles = source;
  }
  if (layer.capacity) {
    applyCapacityOverrides(acc, source, layer.capacity);
  }
}

/** Merge console profile layers in strict cascade precedence (defaults <- orgRegistry <- profile <- config <- repoAutomation). */
export function resolveConsoleProfilePack(
  cascade: ConsoleProfileCascadeInput = {},
): ConsoleProfilePack {
  const acc: MutableProfileAccumulator = {
    profileId: "default",
    repoRoots: Object.freeze([]),
    playbooks: Object.freeze([]),
    pluginProfiles: Object.freeze([]),
    capacity: {},
    humanGateTokens: Object.freeze([]),
    appliedLayers: [],
    fieldSources: {},
  };

  applyLayer(acc, "defaults", DEFAULT_CONSOLE_PROFILE_LAYER);
  for (const source of LAYER_ORDER) {
    const layer = cascade[source];
    if (layer) applyLayer(acc, source, layer);
  }

  return Object.freeze({
    schemaVersion: 1 as const,
    profileId: acc.profileId,
    ...(acc.description ? { description: acc.description } : {}),
    workspaces: Object.freeze({
      ...(acc.defaultWorkspace ? { defaultWorkspace: acc.defaultWorkspace } : {}),
      ...(acc.worktreeRoot ? { worktreeRoot: acc.worktreeRoot } : {}),
      repoRoots: acc.repoRoots,
    }),
    playbooks: acc.playbooks,
    pluginProfiles: acc.pluginProfiles,
    capacity: Object.freeze(acc.capacity as ProfileCapacityOverrides),
    labels: Object.freeze({
      ...(acc.workStatusField ? { workStatusField: acc.workStatusField } : {}),
      ...(acc.humanGateTokens.length > 0 ? { humanGateTokens: acc.humanGateTokens } : {}),
    }),
    appliedLayers: Object.freeze([...new Set(acc.appliedLayers)]),
    fieldSources: Object.freeze(acc.fieldSources),
  });
}

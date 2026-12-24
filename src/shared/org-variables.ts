import { isPlainObject } from "./guards.ts";

const DEFAULT_ORG_VARIABLE_PREFIXES = Object.freeze([
  "RUNNER_ROLE_",
  "AUTOMATION_",
  "METERED_",
] as const);

const DEFAULT_RUNNER_ROLE_PREFIX = "RUNNER_ROLE_";
const DEFAULT_FAILOVER_ROLLBACK_TIER = "tier-0";

const SENSITIVE_VAR_NAME_RE =
  /(?:TOKEN|SECRET|PASSWORD|PASSPHRASE|PRIVATE_KEY|API_KEY|CREDENTIAL|AUTH_HEADER)/iu;
const SELF_HOSTED_RE = /\b(?:self[-_ ]?hosted|scale[-_ ]?set|arc[-_ ]?runner)\b/iu;
const SLIM_TIER_RE = /\bslim\b/iu;
const ARM_TIER_RE = /\barm(?:64)?\b/iu;
const HOSTED_X64_RE = /\b(?:ubuntu|linux|x64|github[-_ ]?hosted|standard)\b/iu;
const ACTIVE_SWITCH_VALUES = new Set([
  "1",
  "true",
  "on",
  "yes",
  "enabled",
  "active",
  "paused",
  "halted",
]);

export type RunnerFailoverTier =
  "hosted-x64" | "slim" | "arm" | "self-hosted" | "mixed" | "unknown";

export interface OrgActionVariable {
  readonly name: string;
  readonly value: string;
  readonly updatedAt?: string | undefined;
}

export interface RunnerRoleEntry {
  readonly name: string;
  readonly roleKey: string;
  readonly value: string;
  readonly tier: Exclude<RunnerFailoverTier, "mixed">;
  readonly updatedAt?: string | undefined;
}

export interface SafetyBrakeEntry {
  readonly name: string;
  readonly value: string;
  readonly active: boolean;
  readonly updatedAt?: string | undefined;
}

export interface OrgVariablesSummary {
  readonly org: string;
  readonly observedAt: string;
  readonly prefixes: readonly string[];
  readonly variables: readonly OrgActionVariable[];
  readonly runnerRoles: readonly RunnerRoleEntry[];
  readonly activeTier: RunnerFailoverTier;
  readonly safetyBrakes: readonly SafetyBrakeEntry[];
  readonly failoverWorkflow?: string | undefined;
  readonly failoverRepository?: string | undefined;
  readonly failoverTargetTiers?: readonly string[] | undefined;
  readonly failoverRollbackTier?: string | undefined;
  readonly fromCache?: boolean | undefined;
  readonly incomplete?: boolean | undefined;
}

export interface SummarizeOrgVariablesInput {
  readonly org: string;
  readonly observedAt: string;
  readonly rawVariables: readonly OrgActionVariable[];
  readonly prefixes?: readonly string[] | undefined;
  readonly runnerRolePrefix?: string | undefined;
  readonly failoverWorkflow?: string | undefined;
  readonly failoverRepository?: string | undefined;
  readonly failoverTargetTiers?: readonly string[] | undefined;
  readonly failoverRollbackTier?: string | undefined;
  readonly fromCache?: boolean | undefined;
  readonly incomplete?: boolean | undefined;
}

export function normalizeOrgVariablePrefixes(
  prefixes: readonly string[] | undefined,
): readonly string[] {
  const source = prefixes && prefixes.length > 0 ? prefixes : DEFAULT_ORG_VARIABLE_PREFIXES;
  const unique = new Set<string>();
  for (const item of source) {
    const clean = item.trim().toUpperCase();
    if (clean !== "") unique.add(clean);
  }
  return Object.freeze([...unique]);
}

export function isSensitiveVariableName(name: string): boolean {
  return SENSITIVE_VAR_NAME_RE.test(name);
}

export function classifyRunnerValueTier(value: string): Exclude<RunnerFailoverTier, "mixed"> {
  const clean = value.trim();
  if (SELF_HOSTED_RE.test(clean)) return "self-hosted";
  if (SLIM_TIER_RE.test(clean)) return "slim";
  if (ARM_TIER_RE.test(clean)) return "arm";
  if (HOSTED_X64_RE.test(clean)) return "hosted-x64";
  return "unknown";
}

export function resolveFailoverRollbackTier(raw: string | undefined): string {
  return raw?.trim() || DEFAULT_FAILOVER_ROLLBACK_TIER;
}

function deriveOverallActiveTier(roles: readonly RunnerRoleEntry[]): RunnerFailoverTier {
  const knownTiers = new Set<Exclude<RunnerFailoverTier, "mixed">>();
  for (const role of roles) {
    if (role.tier !== "unknown") knownTiers.add(role.tier);
  }
  if (knownTiers.size === 0) return "unknown";
  if (knownTiers.size === 1) return [...knownTiers][0] ?? "unknown";
  return "mixed";
}

function isSafetyBrakeActive(value: string): boolean {
  return ACTIVE_SWITCH_VALUES.has(value.trim().toLowerCase());
}

function readVariableTimestamp(entry: Record<string, unknown>): string {
  const raw = entry.updated_at ?? entry.updatedAt;
  return typeof raw === "string" ? raw.trim() : "";
}

function parseSingleOrgVariable(entry: unknown): OrgActionVariable | null {
  if (!isPlainObject(entry)) return null;
  const name = typeof entry.name === "string" ? entry.name.trim() : "";
  if (name === "" || isSensitiveVariableName(name)) return null;
  const value = typeof entry.value === "string" ? entry.value.trim() : "";
  const updatedAt = readVariableTimestamp(entry);
  return Object.freeze({ name, value, ...(updatedAt ? { updatedAt } : {}) });
}

export function parseOrgVariablesResponse(raw: unknown): readonly OrgActionVariable[] {
  if (!isPlainObject(raw)) return Object.freeze([]);
  const list = Array.isArray(raw.variables) ? raw.variables : [];
  const out: OrgActionVariable[] = [];
  for (const item of list) {
    const parsed = parseSingleOrgVariable(item);
    if (parsed) out.push(parsed);
  }
  return Object.freeze(out);
}

function toRunnerRoleEntry(variable: OrgActionVariable, rolePrefix: string): RunnerRoleEntry {
  const roleKey = variable.name.slice(rolePrefix.length).trim() || variable.name;
  return Object.freeze({
    name: variable.name,
    roleKey,
    value: variable.value,
    tier: classifyRunnerValueTier(variable.value),
    ...(variable.updatedAt ? { updatedAt: variable.updatedAt } : {}),
  });
}

function toSafetyBrakeEntry(variable: OrgActionVariable): SafetyBrakeEntry {
  return Object.freeze({
    name: variable.name,
    value: variable.value,
    active: isSafetyBrakeActive(variable.value),
    ...(variable.updatedAt ? { updatedAt: variable.updatedAt } : {}),
  });
}

export function summarizeOrgVariables(input: SummarizeOrgVariablesInput): OrgVariablesSummary {
  const prefixes = normalizeOrgVariablePrefixes(input.prefixes);
  const rolePrefix = (input.runnerRolePrefix?.trim() || DEFAULT_RUNNER_ROLE_PREFIX).toUpperCase();
  const matched: OrgActionVariable[] = [];
  const runnerRoles: RunnerRoleEntry[] = [];
  const safetyBrakes: SafetyBrakeEntry[] = [];

  for (const variable of input.rawVariables) {
    const upperName = variable.name.toUpperCase();
    const isIncluded =
      !isSensitiveVariableName(upperName) &&
      prefixes.some((prefix) => upperName.startsWith(prefix));
    if (!isIncluded) continue;
    matched.push(variable);
    if (upperName.startsWith(rolePrefix)) {
      runnerRoles.push(toRunnerRoleEntry(variable, rolePrefix));
    } else {
      safetyBrakes.push(toSafetyBrakeEntry(variable));
    }
  }

  matched.sort((a, b) => a.name.localeCompare(b.name));
  runnerRoles.sort((a, b) => a.name.localeCompare(b.name));
  safetyBrakes.sort((a, b) => a.name.localeCompare(b.name));

  return Object.freeze({
    org: input.org,
    observedAt: input.observedAt,
    prefixes,
    variables: Object.freeze(matched),
    runnerRoles: Object.freeze(runnerRoles),
    activeTier: deriveOverallActiveTier(runnerRoles),
    safetyBrakes: Object.freeze(safetyBrakes),
    ...(input.failoverWorkflow ? { failoverWorkflow: input.failoverWorkflow } : {}),
    ...(input.failoverRepository ? { failoverRepository: input.failoverRepository } : {}),
    ...(input.failoverTargetTiers?.length
      ? { failoverTargetTiers: Object.freeze([...input.failoverTargetTiers]) }
      : {}),
    ...(input.failoverRollbackTier ? { failoverRollbackTier: input.failoverRollbackTier } : {}),
    ...(input.incomplete ? { incomplete: true } : {}),
    ...(input.fromCache === undefined ? {} : { fromCache: input.fromCache }),
  });
}

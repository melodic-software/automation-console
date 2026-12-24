import {
  type CcarHealthSnapshot,
  createUnavailableCcarSnapshot,
  normalizeCcarStatusPayload,
} from "../../shared/ccar-types.ts";
import {
  type ActionsBudgetWarningLevel,
  type ActionsSkuSpendEntry,
  DEFAULT_ACTIONS_MONTHLY_BUDGET_USD,
  type EnterpriseActionsRepoSpend,
  type EnterpriseActionsSpendSummary,
  resolveBudgetWarningLevel,
} from "../../shared/enterprise-actions-spend.ts";
import { isPlainObject } from "../../shared/guards.ts";
import { roundUsd } from "../../shared/kpi-types.ts";
import {
  classifyRunnerValueTier,
  isSensitiveVariableName,
  normalizeOrgVariablePrefixes,
  type OrgActionVariable,
  type OrgVariablesSummary,
  type RunnerFailoverTier,
  type RunnerRoleEntry,
  type SafetyBrakeEntry,
} from "../../shared/org-variables.ts";
import {
  asRecord,
  collectRecords,
  isExplicitTrue,
  nonNegNum,
  optTrimmed,
  toStr,
  toStrArray,
} from "./coerce.ts";

const VALID_WARNING_LEVELS = new Set<ActionsBudgetWarningLevel>([
  "ok",
  "warn",
  "elevated",
  "critical",
]);
const VALID_TIERS = new Set<RunnerFailoverTier>([
  "hosted-x64",
  "slim",
  "arm",
  "self-hosted",
  "mixed",
  "unknown",
]);

function sanitizeSkuEntry(raw: unknown, fallbackLabel: string): ActionsSkuSpendEntry {
  const rec = asRecord(raw);
  return Object.freeze({
    label: optTrimmed(rec.label) ?? fallbackLabel,
    grossUsd: roundUsd(nonNegNum(rec.grossUsd)),
    netUsd: roundUsd(nonNegNum(rec.netUsd)),
    minutes: Math.round(nonNegNum(rec.minutes) * 100) / 100,
  });
}

function sanitizeTopRepos(raw: unknown): readonly EnterpriseActionsRepoSpend[] {
  return collectRecords(raw, (rec) => {
    const repository = optTrimmed(rec.repository);
    if (!repository) return null;
    return {
      repository,
      grossUsd: roundUsd(nonNegNum(rec.grossUsd)),
      netUsd: roundUsd(nonNegNum(rec.netUsd)),
      minutes: Math.round(nonNegNum(rec.minutes) * 100) / 100,
    };
  });
}

function resolveWarningLevelField(raw: unknown, fallbackPct: number): ActionsBudgetWarningLevel {
  return typeof raw === "string" && VALID_WARNING_LEVELS.has(raw as ActionsBudgetWarningLevel)
    ? (raw as ActionsBudgetWarningLevel)
    : resolveBudgetWarningLevel(fallbackPct);
}

export function sanitizeEnterpriseActionsSpend(
  raw: unknown,
  fallbackObservedAt: string,
): EnterpriseActionsSpendSummary | null {
  if (!isPlainObject(raw)) return null;
  const enterprise = optTrimmed(raw.enterprise);
  if (!enterprise) return null;
  const monthlyBudgetUsd = nonNegNum(raw.monthlyBudgetUsd) || DEFAULT_ACTIONS_MONTHLY_BUDGET_USD;
  const budgetUtilizationPct = nonNegNum(raw.budgetUtilizationPct);
  const projectedBudgetUtilizationPct = nonNegNum(raw.projectedBudgetUtilizationPct);
  const skuRaw = asRecord(raw.skuSplit);
  return Object.freeze({
    enterprise,
    year: Math.max(2000, Math.round(nonNegNum(raw.year) || new Date().getUTCFullYear())),
    month: Math.min(12, Math.max(1, Math.round(nonNegNum(raw.month) || 1))),
    observedAt: optTrimmed(raw.observedAt) ?? fallbackObservedAt,
    monthlyBudgetUsd,
    elapsedDays: Math.max(1, nonNegNum(raw.elapsedDays) || 1),
    privateMtdGrossUsd: roundUsd(nonNegNum(raw.privateMtdGrossUsd)),
    privateMtdNetOverageUsd: roundUsd(nonNegNum(raw.privateMtdNetOverageUsd)),
    privateMtdDiscountUsd: roundUsd(nonNegNum(raw.privateMtdDiscountUsd)),
    excludedPublicGrossUsd: roundUsd(nonNegNum(raw.excludedPublicGrossUsd)),
    unclassifiedGrossUsd: roundUsd(nonNegNum(raw.unclassifiedGrossUsd)),
    dailyBurnUsd: roundUsd(nonNegNum(raw.dailyBurnUsd)),
    extrapolated30DayUsd: roundUsd(nonNegNum(raw.extrapolated30DayUsd)),
    budgetUtilizationPct,
    projectedBudgetUtilizationPct,
    mtdWarningLevel: resolveWarningLevelField(raw.mtdWarningLevel, budgetUtilizationPct),
    projectedWarningLevel: resolveWarningLevelField(
      raw.projectedWarningLevel,
      projectedBudgetUtilizationPct,
    ),
    warningLevel: resolveWarningLevelField(
      raw.warningLevel,
      Math.max(budgetUtilizationPct, projectedBudgetUtilizationPct),
    ),
    skuSplit: Object.freeze({
      linuxX64: sanitizeSkuEntry(skuRaw.linuxX64, "Linux x64"),
      slim: sanitizeSkuEntry(skuRaw.slim, "Slim"),
      arm: sanitizeSkuEntry(skuRaw.arm, "ARM"),
      other: sanitizeSkuEntry(skuRaw.other, "Other"),
    }),
    topPrivateRepos: sanitizeTopRepos(raw.topPrivateRepos),
    ...(typeof raw.fromCache === "boolean" ? { fromCache: raw.fromCache } : {}),
  });
}

function readOrgVariable(rec: Record<string, unknown>): OrgActionVariable | null {
  const name = optTrimmed(rec.name);
  if (!name || isSensitiveVariableName(name)) return null;
  const updatedAt = optTrimmed(rec.updatedAt);
  return { name, value: toStr(rec.value), ...(updatedAt ? { updatedAt } : {}) };
}

function sanitizeRunnerRole(rec: Record<string, unknown>): RunnerRoleEntry | null {
  const variable = readOrgVariable(rec);
  if (!variable) return null;
  const { name, value, ...timestamp } = variable;
  return {
    name,
    roleKey: optTrimmed(rec.roleKey) ?? name,
    value,
    tier: classifyRunnerValueTier(value),
    ...timestamp,
  };
}

function sanitizeSafetyBrake(rec: Record<string, unknown>): SafetyBrakeEntry | null {
  const variable = readOrgVariable(rec);
  if (!variable) return null;
  const { name, value, ...timestamp } = variable;
  return { name, value, active: isExplicitTrue(rec.active), ...timestamp };
}

export function sanitizeOrgVariables(
  raw: unknown,
  fallbackObservedAt: string,
): OrgVariablesSummary | null {
  if (!isPlainObject(raw)) return null;
  const org = optTrimmed(raw.org);
  if (!org) return null;
  const activeTier =
    typeof raw.activeTier === "string" && VALID_TIERS.has(raw.activeTier as RunnerFailoverTier)
      ? (raw.activeTier as RunnerFailoverTier)
      : "unknown";
  const failoverWorkflow = optTrimmed(raw.failoverWorkflow);
  const failoverRepository = optTrimmed(raw.failoverRepository);
  const failoverTargetTiers = toStrArray(raw.failoverTargetTiers);
  const failoverRollbackTier = optTrimmed(raw.failoverRollbackTier);
  return Object.freeze({
    org,
    observedAt: optTrimmed(raw.observedAt) ?? fallbackObservedAt,
    prefixes: normalizeOrgVariablePrefixes(toStrArray(raw.prefixes)),
    variables: collectRecords(raw.variables, readOrgVariable),
    runnerRoles: collectRecords(raw.runnerRoles, sanitizeRunnerRole),
    activeTier,
    safetyBrakes: collectRecords(raw.safetyBrakes, sanitizeSafetyBrake),
    ...(failoverWorkflow ? { failoverWorkflow } : {}),
    ...(failoverRepository ? { failoverRepository } : {}),
    ...(failoverTargetTiers.length > 0 ? { failoverTargetTiers } : {}),
    ...(failoverRollbackTier ? { failoverRollbackTier } : {}),
    ...(isExplicitTrue(raw.incomplete) ? { incomplete: true } : {}),
    ...(typeof raw.fromCache === "boolean" ? { fromCache: raw.fromCache } : {}),
  });
}

export function sanitizeCcarHealth(
  raw: unknown,
  fallbackObservedAt: string,
): CcarHealthSnapshot | null {
  if (!isPlainObject(raw)) return null;
  const endpointUrl = optTrimmed(raw.endpointUrl);
  if (!endpointUrl) return null;
  const observedAt = optTrimmed(raw.observedAt) ?? fallbackObservedAt;
  if (!isExplicitTrue(raw.available)) {
    return createUnavailableCcarSnapshot({
      endpointUrl,
      observedAt,
      error: optTrimmed(raw.error) ?? "ccar unavailable",
    });
  }
  return normalizeCcarStatusPayload({
    raw: {
      ...raw,
      errors: {
        refresh: raw.refreshErrors,
        diagnosticsCount: raw.diagnosticsErrorCount,
      },
      refresh: {
        inProgress: raw.refreshInProgress,
        lockedUntil: raw.refreshLockedUntil,
      },
    },
    endpointUrl,
    observedAt,
    ...(typeof raw.fromCache === "boolean" ? { fromCache: raw.fromCache } : {}),
  });
}

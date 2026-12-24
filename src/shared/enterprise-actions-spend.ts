import { isPlainObject } from "./guards.ts";
import type { RepoVisibility } from "./registry-types.ts";

export const DEFAULT_ACTIONS_MONTHLY_BUDGET_USD = 300;
const EXTRAPOLATION_DAYS = 30;
const BUDGET_WARN_THRESHOLD_PCT = 75;
const BUDGET_ELEVATED_THRESHOLD_PCT = 85;
const BUDGET_CRITICAL_THRESHOLD_PCT = 92;

const MS_PER_DAY = 86_400_000;
const MAX_TOP_REPOS = 20;
const SLIM_SKU_RE = /\bslim\b/iu;
const ARM_SKU_RE = /\barm(?:64)?\b/iu;
const LINUX_X64_SKU_RE = /\b(?:linux|ubuntu|x64)\b/iu;

export type ActionsBudgetWarningLevel = "ok" | "warn" | "elevated" | "critical";
export type ActionsRunnerSkuBucket = "linuxX64" | "slim" | "arm" | "other";

export interface EnterpriseActionsUsageItem {
  readonly date?: string | undefined;
  readonly product?: string | undefined;
  readonly sku?: string | undefined;
  readonly quantity?: number | undefined;
  readonly unitType?: string | undefined;
  readonly pricePerUnit?: number | undefined;
  readonly grossAmount?: number | undefined;
  readonly discountAmount?: number | undefined;
  readonly netAmount?: number | undefined;
  readonly organizationName?: string | undefined;
  readonly repositoryName?: string | undefined;
  readonly visibility?: RepoVisibility | undefined;
}

export interface ActionsSkuSpendEntry {
  readonly label: string;
  readonly grossUsd: number;
  readonly netUsd: number;
  readonly minutes: number;
}

interface ActionsSkuSplit {
  readonly linuxX64: ActionsSkuSpendEntry;
  readonly slim: ActionsSkuSpendEntry;
  readonly arm: ActionsSkuSpendEntry;
  readonly other: ActionsSkuSpendEntry;
}

export interface EnterpriseActionsRepoSpend {
  readonly repository: string;
  readonly grossUsd: number;
  readonly netUsd: number;
  readonly minutes: number;
}

export interface EnterpriseActionsSpendSummary {
  readonly enterprise: string;
  readonly year: number;
  readonly month: number;
  readonly observedAt: string;
  readonly monthlyBudgetUsd: number;
  readonly elapsedDays: number;
  readonly privateMtdGrossUsd: number;
  readonly privateMtdNetOverageUsd: number;
  readonly privateMtdDiscountUsd: number;
  readonly excludedPublicGrossUsd: number;
  readonly unclassifiedGrossUsd: number;
  readonly dailyBurnUsd: number;
  readonly extrapolated30DayUsd: number;
  readonly budgetUtilizationPct: number;
  readonly projectedBudgetUtilizationPct: number;
  readonly mtdWarningLevel: ActionsBudgetWarningLevel;
  readonly projectedWarningLevel: ActionsBudgetWarningLevel;
  readonly warningLevel: ActionsBudgetWarningLevel;
  readonly skuSplit: ActionsSkuSplit;
  readonly topPrivateRepos: readonly EnterpriseActionsRepoSpend[];
  readonly fromCache?: boolean | undefined;
}

export interface ComputeEnterpriseActionsSpendInput {
  readonly enterprise: string;
  readonly year: number;
  readonly month: number;
  readonly observedAt: string;
  readonly items: readonly EnterpriseActionsUsageItem[];
  readonly repoVisibilityByKey?: ReadonlyMap<string, RepoVisibility | "unknown"> | undefined;
  readonly monthlyBudgetUsd?: number | undefined;
  readonly fromCache?: boolean | undefined;
}

function roundUsd(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function roundPct(value: number): number {
  return Math.round(value * 10) / 10;
}

function roundMinutes(value: number): number {
  return Math.round(value * 100) / 100;
}

function readNumField(obj: Record<string, unknown>, camel: string, snake = camel): number {
  const raw = obj[camel] ?? obj[snake];
  return typeof raw === "number" && Number.isFinite(raw) && raw >= 0 ? raw : 0;
}

function readStrField(obj: Record<string, unknown>, camel: string, snake = camel): string {
  const raw = obj[camel] ?? obj[snake];
  return typeof raw === "string" ? raw.trim() : "";
}

function parseSingleUsageItem(raw: unknown): EnterpriseActionsUsageItem | null {
  if (!isPlainObject(raw)) return null;
  const product = readStrField(raw, "product");
  if (product !== "" && product.toLowerCase() !== "actions") return null;
  const sku = readStrField(raw, "sku");
  const date = readStrField(raw, "date");
  const unitType = readStrField(raw, "unitType", "unit_type");
  const organizationName = readStrField(raw, "organizationName", "organization_name");
  const repositoryName = readStrField(raw, "repositoryName", "repository_name");
  const rawVis = readStrField(raw, "visibility").toLowerCase();
  const visibility: RepoVisibility | undefined =
    rawVis === "public" || rawVis === "private" || rawVis === "internal" ? rawVis : undefined;
  return Object.freeze({
    ...(date ? { date } : {}),
    ...(product ? { product } : {}),
    ...(sku ? { sku } : {}),
    quantity: readNumField(raw, "quantity"),
    ...(unitType ? { unitType } : {}),
    pricePerUnit: readNumField(raw, "pricePerUnit", "price_per_unit"),
    grossAmount: readNumField(raw, "grossAmount", "gross_amount"),
    discountAmount: readNumField(raw, "discountAmount", "discount_amount"),
    netAmount: readNumField(raw, "netAmount", "net_amount"),
    ...(organizationName ? { organizationName } : {}),
    ...(repositoryName ? { repositoryName } : {}),
    ...(visibility ? { visibility } : {}),
  });
}

export function parseEnterpriseBillingUsageResponse(
  raw: unknown,
): readonly EnterpriseActionsUsageItem[] {
  if (!isPlainObject(raw)) return Object.freeze([]);
  const list = Array.isArray(raw.usageItems)
    ? raw.usageItems
    : Array.isArray(raw.usage_items)
      ? raw.usage_items
      : [];
  const items: EnterpriseActionsUsageItem[] = [];
  for (const entry of list) {
    const parsed = parseSingleUsageItem(entry);
    if (parsed) items.push(parsed);
  }
  return Object.freeze(items);
}

export function classifyActionsRunnerSku(sku: string | undefined): ActionsRunnerSkuBucket {
  const clean = (sku ?? "").trim();
  if (SLIM_SKU_RE.test(clean)) return "slim";
  if (ARM_SKU_RE.test(clean)) return "arm";
  if (LINUX_X64_SKU_RE.test(clean)) return "linuxX64";
  return "other";
}

export function resolveBudgetWarningLevel(utilizationPct: number): ActionsBudgetWarningLevel {
  if (utilizationPct >= BUDGET_CRITICAL_THRESHOLD_PCT) return "critical";
  if (utilizationPct >= BUDGET_ELEVATED_THRESHOLD_PCT) return "elevated";
  if (utilizationPct >= BUDGET_WARN_THRESHOLD_PCT) return "warn";
  return "ok";
}

const WARNING_RANK: Readonly<Record<ActionsBudgetWarningLevel, number>> = Object.freeze({
  ok: 0,
  warn: 1,
  elevated: 2,
  critical: 3,
});

function resolveItemRepoKey(item: EnterpriseActionsUsageItem): string {
  const repo = (item.repositoryName ?? "").trim();
  if (repo.includes("/")) return repo;
  const org = (item.organizationName ?? "").trim();
  if (org && repo) return `${org}/${repo}`;
  return repo || org || "unknown";
}

function classifyItemVisibility(
  item: EnterpriseActionsUsageItem,
  repoKey: string,
  visibilityByKey: ReadonlyMap<string, RepoVisibility | "unknown"> | undefined,
): "private" | "public" | "unknown" {
  const visibility =
    item.visibility ??
    visibilityByKey?.get(repoKey.toLowerCase()) ??
    visibilityByKey?.get((item.repositoryName ?? "").trim().toLowerCase());
  if (visibility === "private" || visibility === "internal") return "private";
  return visibility === "public" ? "public" : "unknown";
}

function computeElapsedDaysInMonth(year: number, month: number, observedAt: string): number {
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const monthStartMs = Date.UTC(year, month - 1, 1);
  const monthEndMs = Date.UTC(year, month, 1);
  const observedMs = Date.parse(observedAt);
  if (!Number.isFinite(observedMs)) return 1;
  if (observedMs >= monthEndMs) return daysInMonth;
  if (observedMs <= monthStartMs) return 1;
  const elapsed = (observedMs - monthStartMs) / MS_PER_DAY;
  return Math.max(1, Math.min(daysInMonth, Math.round(elapsed * 100) / 100));
}

function isMinuteUnit(unitType: string | undefined): boolean {
  const norm = (unitType ?? "").trim().toLowerCase();
  return norm === "" || norm === "minutes" || norm === "minute";
}

interface MutableSkuTotals {
  grossUsd: number;
  netUsd: number;
  minutes: number;
}

function emptySkuTotals(): MutableSkuTotals {
  return { grossUsd: 0, netUsd: 0, minutes: 0 };
}

function addUsage(totals: MutableSkuTotals, gross: number, net: number, minutes: number): void {
  totals.grossUsd += gross;
  totals.netUsd += net;
  totals.minutes += minutes;
}

function roundTotals(totals: MutableSkuTotals): MutableSkuTotals {
  return {
    grossUsd: roundUsd(totals.grossUsd),
    netUsd: roundUsd(totals.netUsd),
    minutes: roundMinutes(totals.minutes),
  };
}

function freezeSkuEntry(label: string, bucket: MutableSkuTotals): ActionsSkuSpendEntry {
  return Object.freeze({ label, ...roundTotals(bucket) });
}

function resolveBudgetUsd(raw: number | undefined): number {
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0
    ? raw
    : DEFAULT_ACTIONS_MONTHLY_BUDGET_USD;
}

export function computeEnterpriseActionsSpend(
  input: ComputeEnterpriseActionsSpendInput,
): EnterpriseActionsSpendSummary {
  const monthlyBudgetUsd = resolveBudgetUsd(input.monthlyBudgetUsd);
  const elapsedDays = computeElapsedDaysInMonth(input.year, input.month, input.observedAt);
  const skuBuckets: Record<ActionsRunnerSkuBucket, MutableSkuTotals> = {
    linuxX64: emptySkuTotals(),
    slim: emptySkuTotals(),
    arm: emptySkuTotals(),
    other: emptySkuTotals(),
  };
  const byRepo = new Map<string, MutableSkuTotals>();
  let privateMtdGrossUsd = 0;
  let privateMtdNetOverageUsd = 0;
  let privateMtdDiscountUsd = 0;
  let excludedPublicGrossUsd = 0;
  let unclassifiedGrossUsd = 0;

  for (const item of input.items) {
    const gross = item.grossAmount ?? 0;
    const net = item.netAmount ?? 0;
    const discount = item.discountAmount ?? 0;
    const minutes = isMinuteUnit(item.unitType) ? (item.quantity ?? 0) : 0;
    const repoKey = resolveItemRepoKey(item);
    const vis = classifyItemVisibility(item, repoKey, input.repoVisibilityByKey);
    if (vis === "public") {
      excludedPublicGrossUsd += gross;
      continue;
    }
    if (vis === "unknown") {
      unclassifiedGrossUsd += gross;
      continue;
    }
    privateMtdGrossUsd += gross;
    privateMtdNetOverageUsd += net;
    privateMtdDiscountUsd += discount;
    const skuKey = classifyActionsRunnerSku(item.sku);
    addUsage(skuBuckets[skuKey], gross, net, minutes);
    const repoTotals = byRepo.get(repoKey) ?? emptySkuTotals();
    addUsage(repoTotals, gross, net, minutes);
    byRepo.set(repoKey, repoTotals);
  }

  const dailyBurnUsd = roundUsd(privateMtdGrossUsd / elapsedDays);
  const extrapolated30DayUsd = roundUsd(dailyBurnUsd * EXTRAPOLATION_DAYS);
  const budgetUtilizationPct = roundPct((privateMtdGrossUsd / monthlyBudgetUsd) * 100);
  const projectedBudgetUtilizationPct = roundPct((extrapolated30DayUsd / monthlyBudgetUsd) * 100);
  const mtdWarningLevel = resolveBudgetWarningLevel(budgetUtilizationPct);
  const projectedWarningLevel = resolveBudgetWarningLevel(projectedBudgetUtilizationPct);
  const warningLevel =
    WARNING_RANK[projectedWarningLevel] >= WARNING_RANK[mtdWarningLevel]
      ? projectedWarningLevel
      : mtdWarningLevel;
  const topPrivateRepos = Object.freeze(
    [...byRepo.entries()]
      .sort((a, b) => b[1].grossUsd - a[1].grossUsd || a[0].localeCompare(b[0]))
      .slice(0, MAX_TOP_REPOS)
      .map(([repository, totals]) => Object.freeze({ repository, ...roundTotals(totals) })),
  );

  return Object.freeze({
    enterprise: input.enterprise,
    year: input.year,
    month: input.month,
    observedAt: input.observedAt,
    monthlyBudgetUsd,
    elapsedDays,
    privateMtdGrossUsd: roundUsd(privateMtdGrossUsd),
    privateMtdNetOverageUsd: roundUsd(privateMtdNetOverageUsd),
    privateMtdDiscountUsd: roundUsd(privateMtdDiscountUsd),
    excludedPublicGrossUsd: roundUsd(excludedPublicGrossUsd),
    unclassifiedGrossUsd: roundUsd(unclassifiedGrossUsd),
    dailyBurnUsd,
    extrapolated30DayUsd,
    budgetUtilizationPct,
    projectedBudgetUtilizationPct,
    mtdWarningLevel,
    projectedWarningLevel,
    warningLevel,
    skuSplit: Object.freeze({
      linuxX64: freezeSkuEntry("Linux x64", skuBuckets.linuxX64),
      slim: freezeSkuEntry("Slim", skuBuckets.slim),
      arm: freezeSkuEntry("ARM", skuBuckets.arm),
      other: freezeSkuEntry("Other", skuBuckets.other),
    }),
    topPrivateRepos,
    ...(input.fromCache === undefined ? {} : { fromCache: input.fromCache }),
  });
}

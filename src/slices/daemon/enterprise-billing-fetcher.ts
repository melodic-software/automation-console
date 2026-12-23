import {
  computeEnterpriseActionsSpend,
  DEFAULT_ACTIONS_MONTHLY_BUDGET_USD,
  type EnterpriseActionsSpendSummary,
  parseEnterpriseBillingUsageResponse,
} from "../../shared/enterprise-actions-spend.ts";
import type { RepoVisibility } from "../../shared/types.ts";
import type { GitHubEtagClient } from "./github-etag-client.ts";

export const DEFAULT_ENTERPRISE_BILLING_POLL_MS = 3_600_000;
export const ENTERPRISE_BILLING_RETRY_MS = 300_000;

export interface EnterpriseBillingFetcherOptions {
  readonly client: GitHubEtagClient;
  readonly enterprise?: string | undefined;
  readonly monthlyBudgetUsd?: number | undefined;
  readonly pollIntervalMs?: number | undefined;
  readonly nowMs?: (() => number) | undefined;
  readonly onWarning?: ((repository: string, message: string) => void) | undefined;
}

export interface CollectEnterpriseBillingInput {
  readonly observedAt: string;
  readonly repoVisibilityByKey: ReadonlyMap<string, RepoVisibility | "unknown">;
}

export interface EnterpriseBillingFetcher {
  readonly collect: (
    input: CollectEnterpriseBillingInput,
  ) => Promise<EnterpriseActionsSpendSummary | null>;
  readonly getLastSummary: () => EnterpriseActionsSpendSummary | null;
}

function resolveYearMonthUtc(
  observedAt: string,
  nowMs: number,
): {
  readonly year: number;
  readonly month: number;
} {
  const parsed = Date.parse(observedAt);
  const date = new Date(Number.isFinite(parsed) ? parsed : nowMs);
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1 };
}

function buildEnterpriseBillingRoute(enterprise: string, year: number, month: number): string {
  const params = new URLSearchParams({
    year: String(year),
    month: String(month),
    product: "actions",
  });
  return `/enterprises/${encodeURIComponent(enterprise)}/settings/billing/usage?${params.toString()}`;
}

export function createEnterpriseBillingFetcher(
  options: EnterpriseBillingFetcherOptions,
): EnterpriseBillingFetcher | null {
  const enterprise = options.enterprise?.trim() ?? "";
  if (enterprise === "" || !options.client.hasToken) return null;

  const nowMs = options.nowMs ?? Date.now;
  const pollIntervalMs = Math.max(
    1000,
    options.pollIntervalMs ?? DEFAULT_ENTERPRISE_BILLING_POLL_MS,
  );
  const monthlyBudgetUsd = options.monthlyBudgetUsd ?? DEFAULT_ACTIONS_MONTHLY_BUDGET_USD;

  let lastAttemptMs = Number.NEGATIVE_INFINITY;
  let lastSummary: EnterpriseActionsSpendSummary | null = null;
  let lastPeriodKey = "";
  let lastFailure: string | null = null;

  async function collect(
    input: CollectEnterpriseBillingInput,
  ): Promise<EnterpriseActionsSpendSummary | null> {
    const currentMs = nowMs();
    const { year, month } = resolveYearMonthUtc(input.observedAt, currentMs);
    const periodKey = `${year}-${month}`;
    // A summary from another month must not be reported as current.
    if (periodKey !== lastPeriodKey) lastSummary = null;
    const waitMs = lastFailure
      ? Math.min(pollIntervalMs, ENTERPRISE_BILLING_RETRY_MS)
      : pollIntervalMs;
    if (periodKey === lastPeriodKey && currentMs - lastAttemptMs < waitMs) {
      if (lastFailure) options.onWarning?.(`enterprise:${enterprise}`, lastFailure);
      return lastSummary;
    }

    lastAttemptMs = currentMs;
    lastPeriodKey = periodKey;
    const route = buildEnterpriseBillingRoute(enterprise, year, month);

    try {
      const response = await options.client.getJson<unknown>(route);
      const items = parseEnterpriseBillingUsageResponse(response.data);
      lastSummary = computeEnterpriseActionsSpend({
        enterprise,
        year,
        month,
        observedAt: input.observedAt,
        items,
        repoVisibilityByKey: input.repoVisibilityByKey,
        monthlyBudgetUsd,
        fromCache: response.fromCache,
      });
      lastFailure = null;
      return lastSummary;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      lastFailure = `enterprise actions billing fetch failed: ${detail}`;
      options.onWarning?.(`enterprise:${enterprise}`, lastFailure);
      return lastSummary;
    }
  }

  return Object.freeze({
    collect,
    getLastSummary: () => lastSummary,
  });
}

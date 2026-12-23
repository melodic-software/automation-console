import type {
  ActionsBudgetWarningLevel,
  EnterpriseActionsSpendSummary,
} from "../../shared/enterprise-actions-spend.ts";
import { formatCompactUsd, formatUsd } from "./copy-vocabulary.ts";
import type { MetricTone } from "./formatters.ts";
import { renderDistributionBarSvg } from "./micro-viz.ts";
import { escapeHtml } from "./section-renderers.ts";
import { renderBadge } from "./ui-primitives.ts";

function warningLevelTone(level: ActionsBudgetWarningLevel): MetricTone {
  if (level === "critical") return "danger";
  if (level === "elevated" || level === "warn") return "warn";
  return "ok";
}

const MATERIAL_UNCLASSIFIED_BUDGET_SHARE = 0.1;

// "ok" would overstate confidence when a material amount is left out of the private total.
function spendTone(spend: EnterpriseActionsSpendSummary): MetricTone {
  const tone = warningLevelTone(spend.warningLevel);
  const material =
    spend.unclassifiedGrossUsd > 0 &&
    spend.unclassifiedGrossUsd >= spend.monthlyBudgetUsd * MATERIAL_UNCLASSIFIED_BUDGET_SHARE;
  return tone === "ok" && material ? "warn" : tone;
}

function warningLevelBadgeText(spend: EnterpriseActionsSpendSummary): string {
  const pct = spend.projectedBudgetUtilizationPct.toFixed(1);
  if (spend.warningLevel === "critical") return `Critical ${pct}% (30d)`;
  if (spend.warningLevel === "elevated") return `Elevated ${pct}% (30d)`;
  if (spend.warningLevel === "warn") return `Watch ${pct}% (30d)`;
  return `${pct}% of budget (30d)`;
}

function formatSkuLine(label: string, usd: number, minutes: number): string {
  return `${label}: ${formatCompactUsd(usd)} (${Math.round(minutes)}m)`;
}

export function renderEnterpriseActionsBadge(
  spend: EnterpriseActionsSpendSummary | undefined,
): string {
  if (!spend) return "";
  const label = `Actions 30d: ${formatCompactUsd(spend.extrapolated30DayUsd)} / ${formatCompactUsd(spend.monthlyBudgetUsd)}`;
  return renderBadge(label, spendTone(spend));
}

export function renderEnterpriseActionsSpendCard(
  spend: EnterpriseActionsSpendSummary | undefined,
): string {
  if (!spend) return "";
  const tone = spendTone(spend);
  const unclassifiedLine =
    spend.unclassifiedGrossUsd > 0
      ? `<div class="muted">Unclassified (visibility unknown): ${escapeHtml(formatUsd(spend.unclassifiedGrossUsd))}, excluded from budget</div>`
      : "";
  const { linuxX64, slim, arm, other } = spend.skuSplit;
  const skuBar = renderDistributionBarSvg({
    ariaLabel: "Private Actions spend split by runner SKU",
    showLegend: true,
    showZeroLegend: false,
    width: 240,
    height: 10,
    segments: [
      {
        label: linuxX64.label,
        value: linuxX64.grossUsd,
        tone: "warn",
        displayValue: formatCompactUsd(linuxX64.grossUsd),
      },
      {
        label: slim.label,
        value: slim.grossUsd,
        tone: "ok",
        displayValue: formatCompactUsd(slim.grossUsd),
      },
      {
        label: arm.label,
        value: arm.grossUsd,
        tone: "info",
        displayValue: formatCompactUsd(arm.grossUsd),
      },
      ...(other.grossUsd > 0
        ? [
            {
              label: other.label,
              value: other.grossUsd,
              tone: "neutral" as const,
              displayValue: formatCompactUsd(other.grossUsd),
            },
          ]
        : []),
    ],
  });

  const skuSummary = [
    formatSkuLine(linuxX64.label, linuxX64.grossUsd, linuxX64.minutes),
    formatSkuLine(slim.label, slim.grossUsd, slim.minutes),
    formatSkuLine(arm.label, arm.grossUsd, arm.minutes),
  ].join(" · ");
  const monthTag = `${spend.year}-${String(spend.month).padStart(2, "0")}`;
  const overageNote =
    spend.privateMtdNetOverageUsd > 0
      ? `Net overage: ${formatUsd(spend.privateMtdNetOverageUsd)}`
      : "Net overage: $0.00 (within included allowance)";

  return `<article class="check-card" data-spend-category="enterprise-actions" data-budget-warning="${escapeHtml(spend.warningLevel)}">
    <div class="card-head">
      <span class="card-title">Enterprise Actions Spend (Private ${escapeHtml(monthTag)})</span>
      ${renderBadge(warningLevelBadgeText(spend), tone)}
    </div>
    <div class="check-value">
      <span title="${escapeHtml(formatUsd(spend.privateMtdGrossUsd))}">${escapeHtml(formatCompactUsd(spend.privateMtdGrossUsd))}</span>
      <span class="muted">MTD gross / ${escapeHtml(formatCompactUsd(spend.monthlyBudgetUsd))} budget (${escapeHtml(spend.budgetUtilizationPct.toFixed(1))}%)</span>
    </div>
    <div class="muted">Burn ${escapeHtml(formatUsd(spend.dailyBurnUsd))}/day (${escapeHtml(spend.elapsedDays.toFixed(1))}d) · 30d projection: <strong>${escapeHtml(formatUsd(spend.extrapolated30DayUsd))}</strong></div>
    <div class="muted">${escapeHtml(overageNote)}</div>
    ${unclassifiedLine}
    ${skuBar}
    <div class="muted">${escapeHtml(skuSummary)}</div>
  </article>`;
}

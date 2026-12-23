import assert from "node:assert/strict";
import { test } from "node:test";

import {
  classifyActionsRunnerSku,
  computeEnterpriseActionsSpend,
  parseEnterpriseBillingUsageResponse,
  resolveBudgetWarningLevel,
} from "./enterprise-actions-spend.ts";
import type { RepoVisibility } from "./registry-types.ts";

test("parseEnterpriseBillingUsageResponse parses camelCase and snake_case Actions items and skips non-Actions products", () => {
  const items = parseEnterpriseBillingUsageResponse({
    usageItems: [
      {
        product: "actions",
        sku: "Actions Linux",
        quantity: 120,
        unitType: "Minutes",
        grossAmount: 0.96,
        discountAmount: 0.96,
        netAmount: 0,
        organizationName: "acme-org",
        repositoryName: "private-api",
      },
      {
        product: "actions",
        sku: "Actions Linux Slim",
        quantity: 60,
        unit_type: "Minutes",
        gross_amount: 0.24,
        discount_amount: 0,
        net_amount: 0.24,
        organization_name: "acme-org",
        repository_name: "private-worker",
      },
      {
        product: "packages",
        sku: "Packages Storage",
        quantity: 10,
        grossAmount: 5,
      },
    ],
  });

  assert.equal(items.length, 2);
  assert.equal(items[0]?.sku, "Actions Linux");
  assert.equal(items[1]?.netAmount, 0.24);
  assert.equal(items[1]?.repositoryName, "private-worker");
});

test("computeEnterpriseActionsSpend filters private repos, splits SKUs, tracks net overage, and computes 30-day extrapolation", () => {
  const repoVisibilityByKey = new Map<string, RepoVisibility | "unknown">([
    ["acme-org/private-api", "private"],
    ["acme-org/internal-svc", "internal"],
    ["acme-org/public-oss", "public"],
  ]);

  const summary = computeEnterpriseActionsSpend({
    enterprise: "acme-ent",
    year: 2026,
    month: 12,
    observedAt: "2026-12-11T00:00:00Z",
    monthlyBudgetUsd: 300,
    repoVisibilityByKey,
    items: [
      {
        product: "actions",
        sku: "Actions Linux",
        quantity: 1000,
        unitType: "Minutes",
        grossAmount: 60,
        discountAmount: 45,
        netAmount: 15,
        organizationName: "acme-org",
        repositoryName: "private-api",
      },
      {
        product: "actions",
        sku: "Actions Linux Slim",
        quantity: 500,
        unitType: "Minutes",
        grossAmount: 15,
        discountAmount: 15,
        netAmount: 0,
        organizationName: "acme-org",
        repositoryName: "private-api",
      },
      {
        product: "actions",
        sku: "Actions Linux ARM64",
        quantity: 250,
        unitType: "Minutes",
        grossAmount: 10,
        discountAmount: 10,
        netAmount: 0,
        organizationName: "acme-org",
        repositoryName: "internal-svc",
      },
      {
        product: "actions",
        sku: "Actions Linux",
        quantity: 5000,
        unitType: "Minutes",
        grossAmount: 400,
        discountAmount: 400,
        netAmount: 0,
        organizationName: "acme-org",
        repositoryName: "public-oss",
      },
      {
        product: "actions",
        sku: "Actions Linux",
        quantity: 100,
        unitType: "Minutes",
        grossAmount: 5,
        discountAmount: 5,
        netAmount: 0,
        organizationName: "acme-org",
        repositoryName: "untracked-repo",
      },
    ],
  });

  assert.equal(summary.elapsedDays, 10);
  assert.equal(summary.privateMtdGrossUsd, 85);
  assert.equal(summary.privateMtdNetOverageUsd, 15);
  assert.equal(summary.privateMtdDiscountUsd, 70);
  assert.equal(summary.excludedPublicGrossUsd, 400);
  assert.equal(summary.unclassifiedGrossUsd, 5);
  assert.equal(summary.dailyBurnUsd, 8.5);
  assert.equal(summary.extrapolated30DayUsd, 255);
  assert.equal(summary.budgetUtilizationPct, 28.3);
  assert.equal(summary.projectedBudgetUtilizationPct, 85);
  assert.equal(summary.mtdWarningLevel, "ok");
  assert.equal(summary.projectedWarningLevel, "elevated");
  assert.equal(summary.warningLevel, "elevated");
  assert.equal(summary.skuSplit.linuxX64.grossUsd, 60);
  assert.equal(summary.skuSplit.slim.grossUsd, 15);
  assert.equal(summary.skuSplit.arm.grossUsd, 10);
  assert.equal(summary.skuSplit.other.grossUsd, 0);
  assert.equal(summary.topPrivateRepos[0]?.repository, "acme-org/private-api");
});

test("computeEnterpriseActionsSpend routes items without known visibility into unclassifiedGrossUsd when visibility map is empty", () => {
  const summary = computeEnterpriseActionsSpend({
    enterprise: "acme-ent",
    year: 2026,
    month: 12,
    observedAt: "2026-12-11T00:00:00Z",
    monthlyBudgetUsd: 300,
    repoVisibilityByKey: new Map(),
    items: [
      {
        product: "actions",
        sku: "Actions Linux",
        quantity: 5000,
        unitType: "Minutes",
        grossAmount: 817,
        discountAmount: 817,
        netAmount: 0,
        organizationName: "acme-org",
        repositoryName: "unknown-public-repo",
      },
    ],
  });

  assert.equal(summary.privateMtdGrossUsd, 0);
  assert.equal(summary.unclassifiedGrossUsd, 817);
  assert.equal(summary.warningLevel, "ok");
});

test("resolveBudgetWarningLevel and classifyActionsRunnerSku honor >=75%, >=85%, and >=92% thresholds", () => {
  assert.equal(resolveBudgetWarningLevel(74.9), "ok");
  assert.equal(resolveBudgetWarningLevel(75), "warn");
  assert.equal(resolveBudgetWarningLevel(85), "elevated");
  assert.equal(resolveBudgetWarningLevel(92), "critical");

  assert.equal(classifyActionsRunnerSku("Actions Linux Slim"), "slim");
  assert.equal(classifyActionsRunnerSku("Actions Linux ARM"), "arm");
  assert.equal(classifyActionsRunnerSku("Actions Linux"), "linuxX64");
  assert.equal(classifyActionsRunnerSku("Actions macOS"), "other");
});

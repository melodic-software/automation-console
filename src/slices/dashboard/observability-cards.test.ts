import assert from "node:assert/strict";
import { test } from "node:test";

import { computeEnterpriseActionsSpend } from "../../shared/enterprise-actions-spend.ts";
import { summarizeOrgVariables } from "../../shared/org-variables.ts";
import { buildDashboardViewModel } from "./dashboard-model.ts";
import { renderEnterpriseActionsSpendCard } from "./enterprise-spend-card.ts";
import { renderMonitor } from "./monitor.ts";

test("dashboard renders enterprise Actions spend card, runner levers with 1-click failover, and read-only ccar health card", () => {
  const enterpriseActionsSpend = computeEnterpriseActionsSpend({
    enterprise: "acme-ent",
    year: 2026,
    month: 12,
    observedAt: "2026-12-16T00:00:00Z",
    monthlyBudgetUsd: 300,
    items: [
      {
        product: "actions",
        sku: "Actions Linux",
        quantity: 2000,
        unitType: "Minutes",
        grossAmount: 130,
        discountAmount: 120,
        netAmount: 10,
        organizationName: "acme-org",
        repositoryName: "private-app",
        visibility: "private",
      },
      {
        product: "actions",
        sku: "Actions Linux Slim",
        quantity: 500,
        unitType: "Minutes",
        grossAmount: 12.5,
        discountAmount: 12.5,
        netAmount: 0,
        organizationName: "acme-org",
        repositoryName: "private-app",
        visibility: "private",
      },
    ],
  });

  const orgVariables = summarizeOrgVariables({
    org: "acme-org",
    observedAt: "2026-12-16T00:00:00Z",
    failoverWorkflow: "on-ci-budget-failover.yml",
    failoverRepository: "acme-org/ci-control",
    incomplete: true,
    rawVariables: [
      { name: "RUNNER_ROLE_CHECKS", value: "ubuntu-slim" },
      { name: "AUTOMATION_FREEZE", value: "true" },
    ],
  });

  const vm = buildDashboardViewModel({
    enterpriseActionsSpend,
    orgVariables,
    ccarHealth: {
      available: true,
      endpointUrl: "http://127.0.0.1:4123/api/status",
      observedAt: "2026-12-16T00:00:00Z",
      fromCache: true,
      machineId: "local-box",
      machineLabel: "Dev Box",
      version: "3.12.0",
      activeLanes: [
        {
          machineId: "local-box",
          machineLabel: "Dev Box",
          side: "wsl",
          online: true,
          account: "a@example.test",
        },
      ],
      peers: [],
      alerts: [],
      burnNow: [],
      stale: [],
      refreshErrors: [],
      diagnosticsErrorCount: 0,
      notices: [],
      nextCiPick: "b@example.test",
      refreshInProgress: false,
      refreshLockedUntil: null,
    },
  });

  const spendHtml = renderMonitor(vm, new URLSearchParams("view=spend"));
  assert.match(spendHtml, /data-spend-category="enterprise-actions"/u);
  assert.match(spendHtml, /data-budget-warning="critical"/u);
  assert.match(spendHtml, /30d projection:/u);
  assert.match(spendHtml, /Net overage: \$10\.00/u);

  const liveHtml = renderMonitor(vm, new URLSearchParams("view=live"), { hilEnabled: true });
  assert.match(liveHtml, /data-section="runner-levers"/u);
  assert.match(liveHtml, /Active profile: Slim/u);
  assert.match(liveHtml, /Incomplete: page limit reached/u);
  assert.match(liveHtml, /data-hil-failover-action="failover"/u);
  assert.match(liveHtml, /data-hil-failover-action="rollback"/u);
  assert.match(liveHtml, /on-ci-budget-failover\.yml/u);

  const diagHtml = renderMonitor(vm, new URLSearchParams("view=diagnostics"));
  assert.match(diagHtml, /data-diagnostics-card="ccar-health"/u);
  assert.match(diagHtml, /Dev Box/u);
  assert.match(diagHtml, /ETag 304 cached/u);
});

test("enterprise spend card surfaces unclassified spend and withholds the ok tone", () => {
  const spend = computeEnterpriseActionsSpend({
    enterprise: "acme-ent",
    year: 2026,
    month: 12,
    observedAt: "2026-12-16T00:00:00Z",
    monthlyBudgetUsd: 300,
    items: [{ product: "actions", sku: "Actions Linux", grossAmount: 817 }],
  });
  const html = renderEnterpriseActionsSpendCard(spend);
  assert.match(html, /Unclassified \(visibility unknown\): \$817/u);
  assert.match(html, /badge-warn/u);
});

test("the collector web address loses the slashes at its end", () => {
  const webBaseUrlOf = (webBaseUrl: string) =>
    buildDashboardViewModel({ collector: { discoveryMode: "org", errors: [], webBaseUrl } })
      .snapshot.collector?.webBaseUrl;
  assert.equal(webBaseUrlOf("https://example.test///"), "https://example.test");
  assert.equal(webBaseUrlOf("https://example.test//a"), "https://example.test//a");
});

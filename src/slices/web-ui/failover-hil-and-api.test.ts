import assert from "node:assert/strict";
import { test } from "node:test";

import { computeEnterpriseActionsSpend } from "../../shared/enterprise-actions-spend.ts";
import { summarizeOrgVariables } from "../../shared/org-variables.ts";
import { analyzeBottlenecks } from "../bottlenecks/index.ts";
import { computeFleetStatus } from "../status/index.ts";
import { queryTraces } from "../trace/index.ts";
import { startDashboardServer } from "./index.ts";

interface FailoverDispatchRequest {
  readonly summary: string;
  readonly payload: {
    readonly repository: string;
    readonly workflow: string;
    readonly ref: string;
    readonly inputs: Record<string, string>;
  };
}

interface HilValidationClientMod {
  readonly buildFailoverDispatchRequest: (
    btn: { readonly getAttribute: (name: string) => string | null },
    sessionState: {
      readonly allowedRepositories: readonly string[];
      readonly failoverWorkflow: string;
      readonly failoverRepository: string;
    },
    fallbackRepo: string,
    selectedTier: string,
  ) => FailoverDispatchRequest | null;
}

test("web-ui exposes observability state on /api/state and /api/status and routes 1-click failover/rollback strictly via POST /api/hil/dispatch", async () => {
  const observedAt = "2026-12-16T00:00:00Z";
  const dispatched: Array<{
    repository: string;
    workflow: string;
    ref: string;
    inputs: Record<string, string>;
  }> = [];

  const server = await startDashboardServer({
    host: "127.0.0.1",
    port: 0,
    getSnapshot: () => ({
      status: computeFleetStatus([], { observedAt }),
      bottlenecks: analyzeBottlenecks({ observedAt }),
      traces: queryTraces([], { observedAt }),
      enterpriseActionsSpend: computeEnterpriseActionsSpend({
        enterprise: "acme-ent",
        year: 2026,
        month: 12,
        observedAt,
        monthlyBudgetUsd: 300,
        items: [
          {
            product: "actions",
            sku: "Actions Linux",
            quantity: 1000,
            unitType: "Minutes",
            grossAmount: 120,
            discountAmount: 120,
            netAmount: 0,
            organizationName: "acme-org",
            repositoryName: "private-api",
            visibility: "private",
          },
        ],
      }),
      orgVariables: summarizeOrgVariables({
        org: "acme-org",
        observedAt,
        failoverWorkflow: "on-ci-budget-failover.yml",
        failoverRepository: "acme-org/ci-control",
        rawVariables: [{ name: "RUNNER_ROLE_CHECKS", value: "ubuntu-latest" }],
      }),
      ccarHealth: {
        available: true,
        endpointUrl: "http://127.0.0.1:4123/api/status",
        observedAt,
        activeLanes: [],
        peers: [],
        alerts: [],
        burnNow: [],
        stale: [],
        refreshErrors: [],
        diagnosticsErrorCount: 0,
        notices: [],
        nextCiPick: null,
        refreshInProgress: false,
        refreshLockedUntil: null,
      },
    }),
    hil: {
      allowedRepositories: ["acme-org/ci-control"],
      failoverWorkflow: "on-ci-budget-failover.yml",
      failoverRepository: "acme-org/ci-control",
      mutationClient: {
        dispatchWorkflow: async (params) => {
          dispatched.push(params);
        },
        updateLabel: async () => undefined,
        setIssueField: async () => undefined,
      },
    },
  });

  try {
    const stateRes = await fetch(`${server.url}/api/state`);
    assert.equal(stateRes.status, 200);
    const stateBody = (await stateRes.json()) as Record<string, unknown>;
    const spend = stateBody.spendBreakdown as Record<string, unknown>;
    assert.ok(spend.enterpriseActionsSpend);

    const statusRes = await fetch(`${server.url}/api/status`);
    assert.equal(statusRes.status, 200);
    const statusBody = (await statusRes.json()) as Record<string, unknown>;
    assert.ok(statusBody.enterpriseActionsSpend);
    assert.ok(statusBody.orgVariables);
    assert.ok(statusBody.ccarHealth);

    const sessionRes = await fetch(`${server.url}/api/session`);
    assert.equal(sessionRes.status, 200);
    const sessionBody = (await sessionRes.json()) as Record<string, unknown>;
    assert.equal(sessionBody.failoverWorkflow, "on-ci-budget-failover.yml");
    assert.equal(sessionBody.failoverRepository, "acme-org/ci-control");
    assert.ok(
      Array.isArray(sessionBody.allowedWorkflows) &&
        sessionBody.allowedWorkflows.includes("on-ci-budget-failover.yml"),
    );

    const noCsrfRes = await fetch(`${server.url}/api/hil/dispatch`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: server.url },
      body: JSON.stringify({
        repository: "acme-org/ci-control",
        workflow: "on-ci-budget-failover.yml",
        ref: "main",
        inputs: { action: "failover", tier: "slim", reason: "budget-85pct" },
      }),
    });
    assert.equal(noCsrfRes.status, 403);

    const failoverRes = await fetch(`${server.url}/api/hil/dispatch`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: server.url,
        "x-console-token": server.csrfToken,
      },
      body: JSON.stringify({
        repository: "acme-org/ci-control",
        workflow: "on-ci-budget-failover.yml",
        ref: "main",
        inputs: { action: "failover", tier: "slim", reason: "budget-85pct" },
      }),
    });
    assert.equal(failoverRes.status, 202);
    assert.equal(dispatched.length, 1);
    assert.equal(dispatched[0]?.workflow, "on-ci-budget-failover.yml");
    assert.equal(dispatched[0]?.inputs.action, "failover");
    assert.equal(dispatched[0]?.inputs.tier, "slim");

    const rollbackRes = await fetch(`${server.url}/api/hil/dispatch`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: server.url,
        "x-console-token": server.csrfToken,
      },
      body: JSON.stringify({
        repository: "acme-org/ci-control",
        workflow: "on-ci-budget-failover.yml",
        ref: "main",
        inputs: { action: "rollback", tier: "hosted-x64", reason: "recovered" },
      }),
    });
    assert.equal(rollbackRes.status, 202);
    assert.equal(dispatched.length, 2);
    assert.equal(dispatched[1]?.inputs.action, "rollback");
  } finally {
    await server.close();
  }
});

test("buildFailoverDispatchRequest constructs failover and rollback payloads for POST /api/hil/dispatch", async () => {
  const modPath = "./client/hil-validation.js";
  const { buildFailoverDispatchRequest } = (await import(modPath)) as HilValidationClientMod;
  const fakeBtn = {
    getAttribute(name: string): string | null {
      const attrs: Record<string, string> = {
        "data-hil-failover-action": "failover",
        "data-hil-failover-workflow": "on-ci-budget-failover.yml",
        "data-hil-failover-repo": "acme-org/ci-control",
      };
      return attrs[name] ?? null;
    },
  };
  const session = {
    allowedRepositories: ["acme-org/ci-control"],
    failoverWorkflow: "on-ci-budget-failover.yml",
    failoverRepository: "acme-org/ci-control",
  };
  const req = buildFailoverDispatchRequest(fakeBtn, session, "", "arm");
  assert.ok(req);
  assert.equal(req.payload.repository, "acme-org/ci-control");
  assert.equal(req.payload.workflow, "on-ci-budget-failover.yml");
  assert.equal(req.payload.inputs.action, "failover");
  assert.equal(req.payload.inputs.tier, "arm");
});

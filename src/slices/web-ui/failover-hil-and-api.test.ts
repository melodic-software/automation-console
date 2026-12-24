import assert from "node:assert/strict";
import { test } from "node:test";

import { computeEnterpriseActionsSpend } from "../../shared/enterprise-actions-spend.ts";
import { summarizeOrgVariables } from "../../shared/org-variables.ts";
import { analyzeBottlenecks } from "../bottlenecks/index.ts";
import { computeFleetStatus } from "../status/index.ts";
import { queryTraces } from "../trace/index.ts";
import { checkFailoverInputPolicy } from "./hil-dispatch-inputs.ts";
import { ALLOWED_DISPATCH_INPUT_KEYS, buildHilCapabilities } from "./hil-validators.ts";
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
      readonly failoverTargetTiers?: readonly string[];
      readonly failoverRollbackTier?: string;
    },
    opts?: {
      readonly fallbackRepo?: string;
      readonly selectedTier?: string;
      readonly overrideReason?: string;
      readonly dryRun?: boolean;
    },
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
      failoverTargetTiers: ["tier-1", "tier-2"],
      failoverRollbackTier: "tier-0",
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
    assert.deepEqual(sessionBody.failoverTargetTiers, ["tier-1", "tier-2"]);
    assert.equal(sessionBody.failoverRollbackTier, "tier-0");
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
        inputs: {
          "target-tier": "tier-1",
          "override-reason": "budget-85pct",
          "dry-run": "false",
        },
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
        inputs: {
          "target-tier": "tier-1",
          "override-reason": "budget-85pct",
          "dry-run": "false",
        },
      }),
    });
    assert.equal(failoverRes.status, 202);
    assert.equal(dispatched.length, 1);
    assert.equal(dispatched[0]?.workflow, "on-ci-budget-failover.yml");
    assert.equal(dispatched[0]?.inputs["target-tier"], "tier-1");
    assert.equal(dispatched[0]?.inputs["override-reason"], "budget-85pct");
    assert.equal(dispatched[0]?.inputs["dry-run"], "false");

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
        inputs: {
          "target-tier": "tier-0",
          "override-reason": "recovered",
          "dry-run": "false",
        },
      }),
    });
    assert.equal(rollbackRes.status, 202);
    assert.equal(dispatched.length, 2);
    assert.equal(dispatched[1]?.inputs["target-tier"], "tier-0");
    assert.equal(dispatched[1]?.inputs["override-reason"], "recovered");
  } finally {
    await server.close();
  }
});

test("buildFailoverDispatchRequest constructs on-ci-budget-failover.yml inputs for POST /api/hil/dispatch", async () => {
  const modPath = "./client/hil-validation.js";
  const { buildFailoverDispatchRequest } = (await import(modPath)) as HilValidationClientMod;
  const fakeFailoverBtn = {
    getAttribute(name: string): string | null {
      const attrs: Record<string, string> = {
        "data-hil-failover-action": "failover",
        "data-hil-failover-workflow": "on-ci-budget-failover.yml",
        "data-hil-failover-repo": "acme-org/ci-control",
      };
      return attrs[name] ?? null;
    },
  };
  const fakeRollbackBtn = {
    getAttribute(name: string): string | null {
      const attrs: Record<string, string> = {
        "data-hil-failover-action": "rollback",
        "data-hil-failover-workflow": "on-ci-budget-failover.yml",
        "data-hil-failover-repo": "acme-org/ci-control",
        "data-hil-rollback-tier": "tier-0",
      };
      return attrs[name] ?? null;
    },
  };
  const session = {
    allowedRepositories: ["acme-org/ci-control"],
    failoverWorkflow: "on-ci-budget-failover.yml",
    failoverRepository: "acme-org/ci-control",
    failoverTargetTiers: ["tier-1", "tier-2"],
    failoverRollbackTier: "tier-0",
  };
  const failoverReq = buildFailoverDispatchRequest(fakeFailoverBtn, session, {
    selectedTier: "tier-2",
    overrideReason: "budget-watch",
    dryRun: true,
  });
  assert.ok(failoverReq);
  assert.equal(failoverReq.payload.repository, "acme-org/ci-control");
  assert.equal(failoverReq.payload.workflow, "on-ci-budget-failover.yml");
  assert.deepEqual(failoverReq.payload.inputs, {
    "target-tier": "tier-2",
    "override-reason": "budget-watch",
    "dry-run": "true",
  });

  const rollbackReq = buildFailoverDispatchRequest(fakeRollbackBtn, session, {
    overrideReason: "monthly-reset",
    dryRun: false,
  });
  assert.ok(rollbackReq);
  assert.deepEqual(rollbackReq.payload.inputs, {
    "target-tier": "tier-0",
    "override-reason": "monthly-reset",
    "dry-run": "false",
  });
});

test("failover policy limits the workflow to its repository and inputs to configured values", () => {
  const hil = {
    allowedRepositories: ["acme-org/ci-control", "acme-org/other"],
    failoverWorkflow: "on-ci-budget-failover.yml",
    failoverRepository: "Acme-Org/CI-Control",
    failoverTargetTiers: ["tier-1"],
  };
  const caps = buildHilCapabilities(hil);
  assert.ok(caps.allowedWorkflowsByRepo["acme-org/ci-control"]?.includes(hil.failoverWorkflow));
  assert.ok(!caps.allowedWorkflowsByRepo["acme-org/other"]?.includes(hil.failoverWorkflow));
  const explicit = buildHilCapabilities({ ...hil, allowedWorkflows: ["run-checks.yml"] });
  assert.deepEqual(explicit.allowedWorkflows, ["run-checks.yml"]);

  const check = (inputs: Record<string, string>, workflow = hil.failoverWorkflow) =>
    checkFailoverInputPolicy(workflow, inputs, hil);
  assert.equal(check({ "target-tier": "tier-1" }), null);
  assert.equal(check({ "target-tier": "tier-0" }), null);
  assert.match(check({ "target-tier": "tier-9" }) ?? "", /target-tier/u);
  assert.equal(check({ "simulated-spend": "1" }), null);
  assert.match(check({ "simulated-spend": "1" }, "run-checks.yml") ?? "", /simulated-spend/u);
  assert.ok(!(ALLOWED_DISPATCH_INPUT_KEYS as readonly string[]).includes("tier-usage-json"));
});

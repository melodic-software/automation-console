import assert from "node:assert/strict";
import { test } from "node:test";

import {
  type CapacityPolicyThresholds,
  createCapacityPolicy,
  DEFAULT_CAPACITY_POLICY_THRESHOLDS,
} from "./capacity-policy.ts";
import type { LocalCapacitySnapshot } from "./ports/index.ts";

const GIB = 1024 * 1024 * 1024;

function makeSnapshot(overrides: Partial<LocalCapacitySnapshot> = {}): LocalCapacitySnapshot {
  return {
    observedAt: "2026-12-24T00:00:00Z",
    cpuCount: 8,
    loadAvg1m: 1.6,
    cpuUtilizationRatio: 0.2,
    memTotalBytes: 32 * GIB,
    memAvailableBytes: 16 * GIB,
    memAvailableRatio: 0.5,
    worktreesPath: "/worktrees",
    worktreesFreeBytes: 40 * GIB,
    tmpFreeBytes: 10 * GIB,
    activeLocalAgents: 0,
    source: "injected",
    ...overrides,
  };
}

test("evaluateSingle allows local execution within default thresholds (max 3 local agents)", () => {
  const defaults: CapacityPolicyThresholds = DEFAULT_CAPACITY_POLICY_THRESHOLDS;
  assert.equal(defaults.maxConcurrentLocalAgents, 3);
  const policy = createCapacityPolicy();

  const res = policy.evaluateSingle(makeSnapshot({ activeLocalAgents: 2 }), {
    itemId: "issue-1",
    repository: "acme/private-app",
    repoVisibility: "private",
  });
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.value.decision, "allow-local");
    assert.equal(res.value.lane, "local");
    assert.equal(res.value.cloudActionsFreeEligible, false);
  }
});

test("evaluateSingle recommends free Cloud Actions for public repos when local host is saturated", () => {
  const policy = createCapacityPolicy();
  const saturated = makeSnapshot({ activeLocalAgents: 3, cpuUtilizationRatio: 0.92 });

  const res = policy.evaluateSingle(saturated, {
    itemId: "issue-2",
    repository: "acme/open-tool",
    repoVisibility: "public",
  });
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.value.decision, "recommend-cloud-actions");
    assert.equal(res.value.lane, "cloud-actions");
    assert.equal(res.value.cloudActionsFreeEligible, true);
    assert.ok(res.value.reasons.some((r) => /concurrency/iu.test(r)));
    assert.ok(res.value.reasons.some((r) => /free Cloud Actions/iu.test(r)));
  }
});

test("evaluateSingle enforces fail-closed $0 private-repo billing guard", () => {
  const policy = createCapacityPolicy();
  const constrained = makeSnapshot({ tmpFreeBytes: 256 * 1024 * 1024 });

  const overflowBlocked = policy.evaluateSingle(constrained, {
    itemId: "issue-3",
    repository: "acme/secret",
    repoVisibility: "private",
  });
  assert.equal(overflowBlocked.ok, true);
  if (overflowBlocked.ok) {
    assert.equal(overflowBlocked.value.decision, "block-capacity");
    assert.equal(overflowBlocked.value.lane, "none");
    assert.ok(overflowBlocked.value.reasons.some((r) => /\$0 private-repo billing guard/u.test(r)));
  }

  const explicitCloudBlocked = policy.evaluateSingle(makeSnapshot(), {
    itemId: "issue-4",
    repository: "acme/secret",
    repoVisibility: "unknown",
    preferredLane: "cloud-actions",
  });
  assert.equal(explicitCloudBlocked.ok, true);
  if (explicitCloudBlocked.ok) {
    assert.equal(explicitCloudBlocked.value.decision, "block-private-billing");
    assert.equal(explicitCloudBlocked.value.lane, "none");
  }

  const explicitlyPermitted = policy.evaluateSingle(constrained, {
    itemId: "issue-5",
    repository: "acme/secret",
    repoVisibility: "private",
    allowMeteredCloudBilling: true,
  });
  assert.equal(explicitlyPermitted.ok, true);
  if (explicitlyPermitted.ok) {
    assert.equal(explicitlyPermitted.value.decision, "recommend-cloud-actions");
    assert.equal(explicitlyPermitted.value.lane, "cloud-actions");
  }
});

test("evaluateSingle validates snapshot and respects disabled kill-switch", () => {
  const policy = createCapacityPolicy();
  const bad = policy.evaluateSingle(makeSnapshot({ cpuCount: 0 }), {
    itemId: "bad",
    repository: "acme/app",
    repoVisibility: "public",
  });
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.equal(bad.error.code, "INVALID_CAPACITY_SNAPSHOT");

  const bypassed = createCapacityPolicy({ disabled: true });
  const res = bypassed.evaluateSingle(
    makeSnapshot({ activeLocalAgents: 10, memAvailableBytes: 100, worktreesFreeBytes: 100 }),
    { itemId: "override", repository: "acme/private", repoVisibility: "private" },
  );
  assert.equal(res.ok, true);
  if (res.ok) assert.equal(res.value.decision, "allow-local");
});

test("evaluateSingle names the RAM ratio when only the ratio is below its threshold", () => {
  const res = createCapacityPolicy().evaluateSingle(
    makeSnapshot({ memAvailableBytes: 4 * GIB, memAvailableRatio: 0.125 }),
    {
      itemId: "ram-ratio",
      repository: "acme/priv",
      repoVisibility: "private",
      preferredLane: "local",
    },
  );
  assert.ok(res.ok);
  assert.deepEqual(res.value.reasons, ["Available RAM 12.5% of total below required 15.0%"]);
});

test("evaluateBatch atomically reserves local slots and RAM by priority without oversubscription", () => {
  const policy = createCapacityPolicy({ maxConcurrentLocalAgents: 3 });
  const snap = makeSnapshot({ activeLocalAgents: 1, memAvailableBytes: 10 * GIB });

  const planRes = policy.evaluateBatch(snap, [
    { itemId: "low-pub", repository: "acme/pub", repoVisibility: "public", priority: 1 },
    { itemId: "high-priv", repository: "acme/priv", repoVisibility: "private", priority: 10 },
    { itemId: "mid-priv", repository: "acme/priv", repoVisibility: "private", priority: 5 },
    { itemId: "extra-priv", repository: "acme/priv", repoVisibility: "private", priority: 2 },
  ]);

  assert.equal(planRes.ok, true);
  if (!planRes.ok) return;
  const plan = planRes.value;
  assert.equal(plan.localSlotsAvailable, 2);
  assert.equal(plan.localAssignedCount, 2);
  assert.equal(plan.cloudRecommendedCount, 1);
  assert.equal(plan.blockedCount, 1);
  assert.deepEqual(
    plan.evaluations.map((e) => [e.itemId, e.decision]),
    [
      ["high-priv", "allow-local"],
      ["mid-priv", "allow-local"],
      ["extra-priv", "block-capacity"],
      ["low-pub", "recommend-cloud-actions"],
    ],
  );

  const tightRamPlan = policy.evaluateBatch(
    makeSnapshot({ activeLocalAgents: 0, memTotalBytes: 32 * GIB, memAvailableBytes: 5 * GIB }),
    [
      { itemId: "first", repository: "acme/priv", repoVisibility: "private" },
      { itemId: "second", repository: "acme/priv", repoVisibility: "private" },
    ],
  );
  assert.equal(tightRamPlan.ok, true);
  if (tightRamPlan.ok) {
    assert.equal(tightRamPlan.value.localAssignedCount, 1);
    assert.equal(tightRamPlan.value.blockedCount, 1);
  }
});

test("evaluateSingle fails closed when worktrees or /tmp free disk metrics are null", () => {
  const policy = createCapacityPolicy();
  const missingWorktrees = policy.evaluateSingle(makeSnapshot({ worktreesFreeBytes: null }), {
    itemId: "disk-1",
    repository: "acme/priv",
    repoVisibility: "private",
  });
  assert.equal(missingWorktrees.ok, true);
  if (missingWorktrees.ok) {
    assert.equal(missingWorktrees.value.decision, "block-capacity");
    assert.ok(
      missingWorktrees.value.reasons.some((r) => /Worktrees free disk space unavailable/u.test(r)),
    );
  }

  const missingTmp = policy.evaluateSingle(makeSnapshot({ tmpFreeBytes: null }), {
    itemId: "disk-2",
    repository: "acme/pub",
    repoVisibility: "public",
  });
  assert.equal(missingTmp.ok, true);
  if (missingTmp.ok) {
    assert.equal(missingTmp.value.decision, "recommend-cloud-actions");
    assert.ok(missingTmp.value.reasons.some((r) => /\/tmp free disk space unavailable/u.test(r)));
  }
});

test("interactive-shell bypasses maxConcurrentLocalAgents while autonomous-agent enforces it", () => {
  const policy = createCapacityPolicy({ maxConcurrentLocalAgents: 3 });
  const fullHost = {
    observedAt: "2026-12-24T00:00:00Z",
    cpuCount: 8,
    loadAvg1m: 1.0,
    cpuUtilizationRatio: 0.2,
    memTotalBytes: 32 * 1024 ** 3,
    memAvailableBytes: 16 * 1024 ** 3,
    memAvailableRatio: 0.5,
    worktreesPath: "/tmp",
    worktreesFreeBytes: 50 * 1024 ** 3,
    tmpFreeBytes: 20 * 1024 ** 3,
    activeLocalAgents: 3,
    source: "injected" as const,
  };

  const shellEval = policy.evaluateSingle(fullHost, {
    itemId: "tab-4",
    repository: "local",
    repoVisibility: "private",
    preferredLane: "local",
    sessionCategory: "interactive-shell",
  });
  assert.equal(shellEval.ok, true);
  if (shellEval.ok) assert.equal(shellEval.value.decision, "allow-local");

  const agentEval = policy.evaluateSingle(fullHost, {
    itemId: "agent-4",
    repository: "local",
    repoVisibility: "private",
    preferredLane: "local",
    sessionCategory: "autonomous-agent",
  });
  assert.equal(agentEval.ok, true);
  if (agentEval.ok) assert.equal(agentEval.value.decision, "block-capacity");
});

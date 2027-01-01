import assert from "node:assert/strict";
import { test } from "node:test";

import { computeKpiRollup } from "./kpi-rollup.ts";
import { classifySpendCategory } from "./kpi-types.ts";
import { selectPerfBudgetEvents } from "./perf-budget-dedupe.ts";
import { prepareRawPrSnapshotPayload } from "./pr-normalization.ts";
import {
  buildOrgRegistrySnapshot,
  CANONICAL_LANE_BY_STEM,
  DEFAULT_ORG_REGISTRY,
  DETERMINISTIC_CHECK_EXACT,
  MAINTENANCE_EXACT,
  MAINTENANCE_PREFIXES,
  STAGE_EXACT_MAP,
} from "./registry-defaults.ts";
import {
  isDeterministicCheckWorkflow,
  isExcludedFromMainBranchCi,
  isNonGatingMergeQueueWorkflow,
  isPrOnlyGateWorkflow,
  resolveLifecycleStage,
  resolveSpendCategory,
  resolveWorkflowClassification,
} from "./taxonomy-resolver.ts";
import { normalizeConsoleTelemetryRecord } from "./telemetry-normalizer.ts";
import { reconcileTelemetryEvents } from "./telemetry-reconciler.ts";

test("taxonomy-resolver classifies on-* consumer callers, new stages, and vocabulary entries", () => {
  assert.equal(resolveLifecycleStage("", "on-issue-triage"), "intake");
  assert.equal(resolveLifecycleStage("", "on-pr-review"), "pr-pipeline");
  assert.equal(resolveLifecycleStage("", "on-pr-require-checks"), "pr-pipeline");
  assert.equal(resolveLifecycleStage("", "on-pr-unblock"), "unblock");
  assert.equal(resolveLifecycleStage("", "on-pr-merge"), "merge");
  assert.equal(resolveLifecycleStage("", "implementation"), "work");
  assert.equal(resolveLifecycleStage("", "simplification"), "sweep");
  assert.equal(resolveLifecycleStage("", "investigation"), "discovery");
  assert.equal(resolveLifecycleStage("", "discovery"), "discovery");
  assert.equal(resolveLifecycleStage("dossier", ""), "discovery");
  assert.equal(resolveLifecycleStage("", "dossier"), "discovery");
  assert.equal(
    resolveWorkflowClassification({ stem: "dossier-issue.yml" })?.lifecycleStage,
    "discovery",
  );

  const customRegistry = buildOrgRegistrySnapshot({
    source: "remote",
    loadedAt: "2026-04-15T00:00:00Z",
    vocabulary: {
      stages: [{ name: "intake" }, { name: "maintenance" }],
      functions: {
        intake: [{ name: "custom-intake-fn" }],
        maintenance: [{ name: "custom-janitor-fn" }],
      },
      capabilities: [],
      engines: ["claude"],
    },
  });
  assert.equal(resolveLifecycleStage("", "custom-intake-fn", customRegistry), "intake");
  assert.equal(resolveSpendCategory({ lane: "custom-janitor-fn" }, customRegistry), "maintenance");
  assert.equal(resolveLifecycleStage("", "custom-janitor-fn", customRegistry), null);
});

test("without a live registry, every function in the synced vocabulary classifies by its stage", () => {
  const automationStages: Readonly<Record<string, readonly string[]>> = {
    intake: ["intake"],
    work: ["work", "discovery", "unblock"],
    pr: ["pr-pipeline", "merge", "unblock"],
  };
  for (const [stage, functions] of Object.entries(DEFAULT_ORG_REGISTRY.vocabulary.functions)) {
    const expected = ["maintenance", "evals", ...(automationStages[stage] ?? [])];
    for (const { name } of functions) {
      const rawStage = resolveWorkflowClassification({ stem: name })?.rawStage ?? "unrecognized";
      assert.ok(expected.includes(rawStage), `${stage} function "${name}" is ${rawStage}`);
      assert.equal(isExcludedFromMainBranchCi(name), !isDeterministicCheckWorkflow(name), name);
    }
  }
});

test("recover-red-main stays maintenance after its removal from the vocabulary", () => {
  assert.equal(
    resolveWorkflowClassification({ stem: "recover-red-main" })?.rawStage,
    "maintenance",
  );
  assert.equal(isExcludedFromMainBranchCi("recover-red-main"), true);
});

test("workflow names that match Object.prototype members classify by the ordinary rules", () => {
  assert.equal(resolveLifecycleStage("", "constructor"), null);
  assert.equal(resolveWorkflowClassification({ stem: "constructor.yml" }), null);
  const classified = resolveWorkflowClassification({ stage: "work", lane: "constructor" });
  assert.equal(classified?.capability, "constructor");
});

test("every registry stem classifies the same with and without the on- caller prefix", () => {
  const stems = [
    ...DETERMINISTIC_CHECK_EXACT,
    ...MAINTENANCE_EXACT,
    ...MAINTENANCE_PREFIXES.map((prefix) => `${prefix}x`),
    ...Object.keys(CANONICAL_LANE_BY_STEM),
    ...Object.keys(STAGE_EXACT_MAP).filter((stem) => resolveLifecycleStage(stem, "") !== stem),
    "eval-review-pipeline",
    "recover-red-main",
  ];
  const classify = (stem: string) => [
    resolveWorkflowClassification({ stem }),
    isDeterministicCheckWorkflow(stem),
    resolveSpendCategory({ lane: stem }),
  ];
  assert.deepEqual(
    stems.map((stem) => classify(`on-${stem}`)),
    stems.map(classify),
  );
  assert.equal(
    resolveWorkflowClassification({ stem: "on-recover-red-main" })?.lane,
    "recover-red-main",
  );
  assert.equal(
    resolveWorkflowClassification({ stem: "eval-review-pipeline" })?.lane,
    "eval-review-pipeline",
  );
});

test("taxonomy-resolver prevents harness eval false positive and honors explicit spendCategory", () => {
  assert.equal(classifySpendCategory("harness-fix"), "automation");
  assert.equal(resolveSpendCategory({ lane: "harness-fix", stage: "work" }), "automation");
  assert.equal(resolveSpendCategory({ lane: "pr-run-evals" }), "evals");
  assert.equal(
    resolveSpendCategory({ lane: "pr-run-evals", explicitCategory: "automation" }),
    "automation",
  );

  const detCheck = resolveWorkflowClassification({ stem: "pr-require-checks.yml" });
  assert.equal(detCheck?.lifecycleStage, "pr-pipeline");
  assert.equal(detCheck?.isDeterministicCheck, true);
  assert.equal(detCheck?.usesAgentInference, false);
  assert.equal(isDeterministicCheckWorkflow("on-pr-check-managed-files.yml"), true);

  assert.equal(isNonGatingMergeQueueWorkflow("pr-automerge-enqueue.yml"), true);
  assert.equal(isNonGatingMergeQueueWorkflow("on-automerge.yml"), true);
  assert.equal(isNonGatingMergeQueueWorkflow("pr-require-checks.yml"), false);

  assert.equal(isExcludedFromMainBranchCi("pr-require-checks.yml"), false);
  assert.equal(isExcludedFromMainBranchCi("checks.yml"), false);
  assert.equal(isExcludedFromMainBranchCi("pr-run-evals.yml"), true);
  assert.equal(isExcludedFromMainBranchCi("maintenance-bump-pinned-versions.yml"), true);
  assert.equal(isExcludedFromMainBranchCi("pr-automerge-gate.yml"), true);
  assert.equal(isExcludedFromMainBranchCi("work-implement.yml"), true);
  assert.equal(isPrOnlyGateWorkflow("on-pr-check-contract.yml"), true);
  assert.equal(isPrOnlyGateWorkflow("pr-scan-dependencies.yml"), true);
  assert.equal(isPrOnlyGateWorkflow("pr-require-checks.yml"), false);
  assert.equal(isPrOnlyGateWorkflow("ci.yml"), false);
  assert.equal(DEFAULT_ORG_REGISTRY.trustedBotLogins.has("github-actions[bot]"), false);
  assert.equal(DEFAULT_ORG_REGISTRY.trustedBotLogins.has("chatgpt-codex-connector[bot]"), false);
});

test("perf-budget-dedupe deduplicates repo-attributed checks lane-outcomes against workflow-runs", () => {
  const events: Record<string, unknown>[] = [
    {
      kind: "workflow-run",
      repository: "acme/service",
      runId: 5001,
      runAttempt: 1,
      workflow: "pr-require-checks",
      durationMs: 42_000,
    },
    {
      kind: "lane-outcome",
      repository: "acme/service",
      runId: 5001,
      runAttempt: 1,
      lane: "pr-require-checks",
      stage: "checks",
      durationMs: 41_500,
    },
  ];
  const selected = selectPerfBudgetEvents(events);
  assert.equal(selected.length, 1);
  assert.equal(selected[0]?.kind, "workflow-run");

  const withPerfCheck = selectPerfBudgetEvents([
    {
      kind: "perf-check",
      repository: "acme/service",
      runId: 5002,
      runAttempt: 1,
      workflow: "pr-require-checks",
      durationMs: 30_000,
    },
    {
      kind: "lane-outcome",
      repository: "acme/service",
      runId: 5002,
      runAttempt: 1,
      lane: "pr-require-checks",
      stage: "checks",
      durationMs: 29_000,
    },
    {
      kind: "lane-outcome",
      repository: "acme/service",
      runId: 5002,
      runAttempt: 1,
      lane: "pull-request-review",
      stage: "pr-pipeline",
      durationMs: 420_000,
    },
    {
      kind: "lane-outcome",
      repository: "acme/service",
      runId: 5002,
      runAttempt: 2,
      lane: "pr-require-checks",
      stage: "checks",
      durationMs: 31_000,
    },
  ]);
  assert.equal(withPerfCheck.length, 2);
  assert.equal(withPerfCheck[0]?.kind, "perf-check");
  assert.equal(withPerfCheck[1]?.kind, "lane-outcome");
  assert.equal(withPerfCheck[1]?.runAttempt, 2);

  for (const token of [
    "release",
    "bump",
    "repin",
    "hygiene",
    "janitor",
    "housekeeping",
    "pr-bump-deps",
  ]) {
    assert.equal(
      classifySpendCategory(token),
      "maintenance",
      `expected "${token}" to classify as maintenance`,
    );
  }
});

test("telemetry normalization, reconciliation, and KPI rollup accuracy regressions", () => {
  const oauthOutcome = normalizeConsoleTelemetryRecord({
    kind: "lane-outcome",
    repository: "acme/app",
    runId: 7001,
    runAttempt: 1,
    lane: "work-implementation",
    stage: "work",
    harness: "claude-code",
    outcome: "success",
    credential: { secret: "CLAUDE_TOKEN_PRIMARY", kind: "oauth-token", role: "primary" },
    fallback: { reason: "credit-stop" },
    handoff: true,
    costUsd: 1.25,
    githubCalls: 14,
    shellFailed: 2,
    windows: [{ start: "2026-04-15T00:00:00Z" }],
    usage: { input: 1000, output: 500, cacheRead: 8000, cacheCreation: 500 },
  });
  assert.equal(oauthOutcome.credentialKind, "oauth-token");
  assert.equal(oauthOutcome.costSource, "subscription-included");
  assert.equal(oauthOutcome.handoffReason, "credit-stop");
  assert.equal(oauthOutcome.harness, "claude-code");
  assert.equal(oauthOutcome.githubCalls, 14);
  assert.equal(oauthOutcome.shellFailed, 2);
  assert.ok(Array.isArray(oauthOutcome.windows));

  const holdRunResult = normalizeConsoleTelemetryRecord({
    schemaVersion: 1,
    runId: "7002",
    repository: "acme/app",
    stage: "pr-review",
    capability: "pull-request-review",
    status: "hold",
    usage: { inputTokens: 200, outputTokens: 100, cacheReadTokens: 0 },
    cost: { amountUsd: 0.4, source: "metered" },
  });
  assert.equal(holdRunResult.outcome, "hold");

  const multiLegFailA: Record<string, unknown> = {
    kind: "lane-outcome",
    repository: "acme/app",
    runId: 7003,
    runAttempt: 1,
    lane: "pull-request-review",
    stage: "pr-pipeline",
    legId: "leg-a",
    outcome: "failure",
    costUsd: 0.3,
  };
  const multiLegFailB: Record<string, unknown> = { ...multiLegFailA, legId: "leg-b", costUsd: 0.2 };
  const syntheticFailureSpan = (traceId: string, spanId: string, lane: string) => ({
    traceId,
    spanId,
    status: { code: 2 },
    attributes: [
      { key: "automation.repository", value: { stringValue: "acme/app" } },
      { key: "automation.run_id", value: { stringValue: "7003" } },
      { key: "automation.run_attempt", value: { intValue: 1 } },
      { key: "automation.lane", value: { stringValue: lane } },
      { key: "automation.synthetic", value: { boolValue: true } },
      { key: "automation.status", value: { stringValue: "error" } },
    ],
  });
  const syntheticDupOtlp: Record<string, unknown> = {
    resourceSpans: [
      {
        resource: { attributes: [] },
        scopeSpans: [
          {
            spans: [
              syntheticFailureSpan(
                "a".repeat(32),
                "b".repeat(16),
                "pull-request-review:run-failure",
              ),
              syntheticFailureSpan("c".repeat(32), "d".repeat(16), "distinct-other-lane"),
            ],
          },
        ],
      },
    ],
  };

  const reconciled = reconcileTelemetryEvents([
    oauthOutcome,
    holdRunResult,
    multiLegFailA,
    multiLegFailB,
    syntheticDupOtlp,
  ]);
  assert.equal(
    reconciled.some((ev) => ev.lane === "pull-request-review:run-failure"),
    false,
    "synthetic failed OTLP span must be suppressed when a non-synthetic failed outcome exists for the same run and lane",
  );
  assert.equal(
    reconciled.some((ev) => ev.lane === "distinct-other-lane"),
    true,
    "failed outcome in lane A must not hide a synthetic failure span in distinct lane B",
  );

  const rollup = computeKpiRollup(reconciled, { preReconciled: true });
  assert.equal(rollup.tokenUsage.subscriptionIncludedCostUsd, 1.25);
  assert.equal(rollup.tokenUsage.meteredCostUsd, 0.9);
  assert.equal(rollup.tokenUsage.peakContextTokens, 10_000);
  assert.equal(rollup.wasteSummary.handoffReasons["credit-stop"], 1);
  assert.equal(rollup.wasteSummary.failedRunCostUsd, 0.5);

  const reviewLane = rollup.spendByLane.find((l) => l.lane === "pull-request-review");
  assert.ok(reviewLane);
  assert.equal(reviewLane.runs, 2);
  assert.equal(reviewLane.failedRuns, 1);
  assert.ok(reviewLane.failedRuns <= reviewLane.runs);
});

test("prepareRawPrSnapshotPayload supports custom ownerGateNames", () => {
  const payload = prepareRawPrSnapshotPayload(
    { checks: [{ name: "Custom Org Gate", status: "IN_PROGRESS", conclusion: null }] },
    new Set(["Custom Org Gate"]),
  );
  assert.equal(payload.ownerGatePending, true);
  const checks = payload.checks as Array<Record<string, unknown>>;
  assert.equal(checks[0]?.kind, "code-review-gate");
});

test("NON_AI_CAPABILITIES marks deterministic CI, maintenance, release, and automerge workflows as non-agentic", () => {
  for (const stem of [
    "pr-automerge.yml",
    "pr-check-spelling.yml",
    "pr-scan-dependencies.yml",
    "maintenance-sync-standards.yml",
    "maintenance-scan-codeql.yml",
    "maintenance-delete-stale-branches.yml",
    "release-tag.yml",
    "release-publish-binaries.yml",
    "post-merge-test-mutation.yml",
    "intake-label.yml",
  ]) {
    const cls = resolveWorkflowClassification({ stem });
    assert.ok(cls, `expected classification for ${stem}`);
    assert.equal(cls.usesAgentInference, false, `${stem} must not require AI agent inference`);
  }
  const { functions, capabilities } = DEFAULT_ORG_REGISTRY.vocabulary;
  const agentCapabilities = ["scan-architecture"];
  for (const { name } of functions.maintenance ?? []) {
    const usesAgent = agentCapabilities.includes(name) || name.endsWith("-evals");
    for (const stem of [name, `on-${name}`, `maintenance-${name}`]) {
      assert.equal(resolveWorkflowClassification({ stem })?.usesAgentInference, usesAgent, stem);
    }
  }
  assert.ok(agentCapabilities.every((name) => capabilities.some((entry) => entry.name === name)));
  const aiReview = resolveWorkflowClassification({ stem: "pr-review.yml" });
  assert.equal(aiReview?.usesAgentInference, true);
});

test("a past run of the retired PR Audit Workflows keeps its lane, in the pull request stage and without an agent", () => {
  assert.deepEqual(resolveWorkflowClassification({ stem: "pr-audit-workflows.yml" }), {
    lifecycleStage: "pr-pipeline",
    rawStage: "pr-pipeline",
    lane: "pr-audit-workflows",
    capability: "pr-audit-workflows",
    spendCategory: "automation",
    isDeterministicCheck: false,
    usesAgentInference: false,
  });
  assert.equal(isExcludedFromMainBranchCi("pr-audit-workflows.yml"), true);
});

test("a past run of the retired work admission keeps its lane, in the sweep stage and without an agent", () => {
  assert.deepEqual(resolveWorkflowClassification({ stem: "admit-work-items.yml" }), {
    lifecycleStage: "sweep",
    rawStage: "sweep",
    lane: "work-admission",
    capability: "work-admission",
    spendCategory: "automation",
    isDeterministicCheck: false,
    usesAgentInference: false,
  });
});

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  type BatchExecutionCoordinator,
  type BatchExecutionOutcome,
  type BatchPlacementItem,
  type BatchPlacementPlan,
  type CapacityGuardPort,
  type CleanupTerminalSessionsInput,
  type CleanupTerminalSessionsResult,
  createObservationEnvelope,
  type DataSourceCollectContext,
  type DataSourceCollector,
  type ExecutionCapability,
  type ExecutionLaneAdapter,
  type ExecutionLaneDescriptor,
  type ExecutionLaneKind,
  errPortResult,
  isTerminalSessionActive,
  type LaneExecutionReceipt,
  type LaneExecutionRequest,
  type ListTerminalSessionsFilter,
  type LocalCapacitySnapshot,
  laneSupportsCapabilities,
  type ObservationEnvelope,
  type ObservationFreshness,
  okPortResult,
  type PlacementDecision,
  type PlacementEvaluation,
  type PlacementInput,
  type PlacementRepoVisibility,
  type PortalModuleDescriptor,
  type PortalNavSection,
  type PortError,
  type PortResult,
  type SessionCategory,
  type SessionEnvironment,
  type SessionState,
  type SpawnTerminalSessionInput,
  type TerminalSessionOptions,
  type TerminalSessionPort,
  type TerminalSessionSummary,
  type UpdateTerminalSessionInput,
} from "./index.ts";

test("observation envelope and PortResult helpers produce frozen discriminated results", async () => {
  const ok: PortResult<number> = okPortResult(42);
  assert.equal(ok.ok, true);
  assert.equal(ok.value, 42);

  const errVal: PortError = { code: "UNAVAILABLE", message: "offline", retryable: true };
  const err: PortResult<number> = errPortResult(errVal);
  assert.equal(err.ok, false);
  assert.equal(err.error.code, "UNAVAILABLE");

  const freshness: ObservationFreshness = "fresh";
  const env: ObservationEnvelope<{ readonly count: number }> = createObservationEnvelope({
    source: "probe",
    observedAt: "2026-12-24T00:00:00Z",
    freshness,
    data: { count: 3 },
  });
  assert.equal(env.source, "probe");
  assert.equal(env.data.count, 3);

  const collector: DataSourceCollector<{ readonly count: number }> = {
    sourceId: "probe",
    collect: async (ctx: DataSourceCollectContext) =>
      okPortResult(
        createObservationEnvelope({
          source: "probe",
          observedAt: ctx.observedAt,
          freshness: "fresh",
          data: { count: 1 },
        }),
      ),
  };
  const collected = await collector.collect({ observedAt: "2026-12-24T01:00:00Z" });
  assert.equal(collected.ok, true);
  if (collected.ok) assert.equal(collected.value.data.count, 1);
});

test("TerminalSessionPort contract and isTerminalSessionActive classify live sessions", async () => {
  const options: TerminalSessionOptions = { cwd: "/workspace", cols: 120, rows: 40 };
  const env: SessionEnvironment = "worktree";
  const cat: SessionCategory = "agent";
  const state: SessionState = "running";
  const base: TerminalSessionSummary = {
    sessionId: "sess-1",
    hostId: "host-a",
    environment: env,
    category: cat,
    state,
    itemId: "owner/repo#10",
    itemTitle: "Fix lint",
    parked: false,
    archived: false,
    options,
    createdAt: "2026-12-24T00:00:00Z",
    updatedAt: "2026-12-24T00:01:00Z",
  };

  assert.equal(isTerminalSessionActive(base), true);
  assert.equal(isTerminalSessionActive({ ...base, parked: true, state: "parked" }), false);
  assert.equal(isTerminalSessionActive({ ...base, archived: true }), false);
  assert.equal(isTerminalSessionActive({ ...base, state: "stopped" }), false);

  let current = base;
  const port: TerminalSessionPort = {
    list: async (_filter?: ListTerminalSessionsFilter) => okPortResult([current]),
    spawn: async (input: SpawnTerminalSessionInput) => {
      current = {
        ...base,
        hostId: input.hostId,
        environment: input.environment,
        category: input.category,
        itemId: input.itemId ?? null,
        itemTitle: input.itemTitle ?? null,
      };
      return okPortResult(current);
    },
    park: async () => {
      current = { ...current, parked: true, state: "parked" };
      return okPortResult(current);
    },
    unpark: async () => {
      current = { ...current, parked: false, state: "running" };
      return okPortResult(current);
    },
    stop: async () => {
      current = { ...current, state: "stopped" };
      return okPortResult(current);
    },
    resume: async () => {
      current = { ...current, state: "running" };
      return okPortResult(current);
    },
    update: async (_id: string, patch: UpdateTerminalSessionInput) => {
      current = { ...current, itemTitle: patch.itemTitle ?? current.itemTitle };
      return okPortResult(current);
    },
    cleanup: async (_input?: CleanupTerminalSessionsInput) => {
      const res: CleanupTerminalSessionsResult = { removedIds: [], retainedCount: 1 };
      return okPortResult(res);
    },
    terminate: async () => {
      current = { ...current, state: "terminated", exitCode: 0 };
      return okPortResult(current);
    },
  };

  const spawned = await port.spawn({
    hostId: "host-a",
    environment: "local-shell",
    category: "shell",
    itemId: "item-1",
    itemTitle: "Inspect",
  });
  assert.equal(spawned.ok, true);
  assert.equal((await port.park("sess-1")).ok, true);
  assert.equal((await port.unpark("sess-1")).ok, true);
  assert.equal((await port.stop("sess-1")).ok, true);
  assert.equal((await port.resume("sess-1")).ok, true);
  assert.equal((await port.update("sess-1", { itemTitle: "Updated" })).ok, true);
  assert.equal((await port.list({ hostId: "host-a" })).ok, true);
  assert.equal((await port.cleanup({ includeArchived: true })).ok, true);
  assert.equal((await port.terminate("sess-1")).ok, true);
});

test("ExecutionLanePort, BatchExecutionCoordinator, PortalModuleDescriptor, and CapacityGuardPort contracts", async () => {
  const kind: ExecutionLaneKind = "local";
  const caps: readonly ExecutionCapability[] = ["local-pty", "worktree-isolation", "async-hil"];
  const descriptor: ExecutionLaneDescriptor = {
    laneId: "local-main",
    label: "Local Host",
    kind,
    capabilities: caps,
    maxConcurrency: 3,
    enabled: true,
  };
  assert.equal(laneSupportsCapabilities(descriptor, ["local-pty", "async-hil"]), true);
  assert.equal(laneSupportsCapabilities(descriptor, ["cloud-actions"]), false);
  assert.equal(laneSupportsCapabilities({ ...descriptor, enabled: false }, ["local-pty"]), false);

  const req: LaneExecutionRequest = {
    requestId: "req-1",
    repository: "org/app",
    itemId: "42",
    action: "start",
  };
  const adapter: ExecutionLaneAdapter = {
    descriptor,
    isAvailable: async () => okPortResult(true),
    submit: async (input) => {
      const receipt: LaneExecutionReceipt = {
        requestId: input.requestId,
        laneId: descriptor.laneId,
        status: "accepted",
        acceptedAt: "2026-12-24T00:00:00Z",
      };
      return okPortResult(receipt);
    },
    cancel: async () => okPortResult(true),
  };
  const coordinator: BatchExecutionCoordinator = {
    listLanes: () => [adapter.descriptor],
    submitBatch: async (batchId, requests) => {
      const receipts: LaneExecutionReceipt[] = [];
      for (const r of requests) {
        const res = await adapter.submit(r);
        if (res.ok) receipts.push(res.value);
      }
      const outcome: BatchExecutionOutcome = {
        batchId,
        receipts,
        acceptedCount: receipts.length,
        rejectedCount: 0,
      };
      return okPortResult(outcome);
    },
  };
  assert.equal(coordinator.listLanes().length, 1);
  const batchRes = await coordinator.submitBatch("batch-1", [req]);
  assert.equal(batchRes.ok, true);

  const section: PortalNavSection = "operations";
  const portalModule: PortalModuleDescriptor = {
    moduleId: "terminal-dock",
    title: "Terminal Dock",
    navSection: section,
    routePrefix: "/modules/terminals",
    requiredSwitch: "AUTOMATION_CONSOLE_TERMINAL_DOCK_ENABLED",
    capabilities: ["local-pty"],
    version: "1.0.0",
  };
  assert.equal(portalModule.moduleId, "terminal-dock");

  const vis: PlacementRepoVisibility = "public";
  const dec: PlacementDecision = "allow-local";
  const snap: LocalCapacitySnapshot = {
    observedAt: "2026-12-24T00:00:00Z",
    cpuCount: 8,
    loadAvg1m: 1.5,
    cpuUtilizationRatio: 0.1875,
    memTotalBytes: 16 * 1024 ** 3,
    memAvailableBytes: 8 * 1024 ** 3,
    memAvailableRatio: 0.5,
    worktreesPath: "/tmp/wt",
    worktreesFreeBytes: 50 * 1024 ** 3,
    tmpFreeBytes: 20 * 1024 ** 3,
    activeLocalAgents: 0,
    source: "injected",
  };
  const guard: CapacityGuardPort = {
    evaluateSingle: (_s: LocalCapacitySnapshot, input: PlacementInput) => {
      const ev: PlacementEvaluation = {
        itemId: input.itemId,
        repository: input.repository,
        decision: dec,
        lane: "local",
        reasons: ["ok"],
        cloudActionsFreeEligible: input.repoVisibility === "public",
      };
      return okPortResult(ev);
    },
    evaluateBatch: (s: LocalCapacitySnapshot, items: readonly BatchPlacementItem[]) => {
      const plan: BatchPlacementPlan = {
        observedAt: s.observedAt,
        localSlotsAvailable: 3,
        localAssignedCount: items.length,
        cloudRecommendedCount: 0,
        blockedCount: 0,
        evaluations: [],
      };
      return okPortResult(plan);
    },
  };
  assert.equal(
    guard.evaluateSingle(snap, { itemId: "1", repository: "o/r", repoVisibility: vis }).ok,
    true,
  );
  assert.equal(
    guard.evaluateBatch(snap, [{ itemId: "1", repository: "o/r", repoVisibility: vis }]).ok,
    true,
  );
});

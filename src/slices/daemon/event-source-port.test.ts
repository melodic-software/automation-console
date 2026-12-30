import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createCollectionControl } from "./collection-control.ts";
import { attachDaemonEventSource } from "./daemon-event-source.ts";
import {
  createEventRefreshCoordinator,
  type EventSourceHandlers,
  type EventSourcePort,
  type IncomingDaemonEvent,
  MAX_EVENT_BYTES,
  parseIncomingEventLine,
} from "./event-source-port.ts";
import { loadMonitorConfig } from "./monitor-config.ts";
import { createMonitorDaemon } from "./monitor-daemon.ts";
import {
  createNdjsonCommandEventSource,
  type EventProcessSpawnImpl,
} from "./ndjson-event-source.ts";

class FakeProcess extends EventEmitter {
  readonly stdout = new EventEmitter();
  readonly stderr = new EventEmitter();
  readonly signals: string[] = [];

  kill(signal?: NodeJS.Signals | number): boolean {
    this.signals.push(String(signal ?? "SIGTERM"));
    this.emit("exit", 0, signal ?? "SIGTERM");
    return true;
  }
}

test("parseIncomingEventLine trims slashes around a repository and reads the longest line fast", () => {
  const parse = (repository: string) =>
    parseIncomingEventLine(JSON.stringify({ type: "refresh", repository }))?.repository;
  assert.equal(parse(" //acme/widgets// "), "acme/widgets");
  const longest = `a${"/".repeat(MAX_EVENT_BYTES - 100)}b`;
  const started = performance.now();
  assert.equal(parse(longest), undefined);
  assert.ok(
    performance.now() - started < 250,
    "the longest event line must be read in linear time",
  );
});

test("parseIncomingEventLine normalizes gh event listen CloudEvents and rejects malformed/traversal inputs", () => {
  const cloudEvent = parseIncomingEventLine(
    JSON.stringify({
      specversion: "1.0",
      type: "com.github.pull_request.review.submitted.v1",
      source: "https://github.com",
      time: "2026-12-26T23:30:00Z",
      data: {
        api_url: "https://api.github.com/repos/acme/console/pulls/42/reviews/7",
        html_url: "https://github.com/acme/console/pull/42#pullrequestreview-7",
      },
    }),
  );
  assert.deepEqual(cloudEvent, {
    type: "com.github.pull_request.review.submitted.v1",
    repository: "acme/console",
    entityUrl: "https://github.com/acme/console/pull/42#pullrequestreview-7",
    observedAt: "2026-12-26T23:30:00.000Z",
    source: "https://github.com",
  });

  const invalidTime = parseIncomingEventLine(
    JSON.stringify({ type: "pr.review", time: "not-a-date", timestamp: "" }),
  );
  assert.equal(invalidTime?.observedAt, undefined);

  const ghesEvent = parseIncomingEventLine(
    JSON.stringify({
      type: "com.github.pull_request.review.submitted.v1",
      data: { api_url: "https://git.example/api/v3/repos/acme/app/pulls/1" },
    }),
  );
  assert.equal(ghesEvent?.repository, "acme/app");

  const ghesFallback = parseIncomingEventLine(
    JSON.stringify({
      type: "pr.comment",
      data: {
        api_url: "https://git.example/api/v3/user",
        html_url: "https://git.example/acme/app/pull/1",
      },
    }),
  );
  assert.equal(ghesFallback?.repository, "acme/app");

  const generic = parseIncomingEventLine(
    JSON.stringify({ type: "workflow.completed", repository: "acme/api" }),
    "custom-stream",
  );
  assert.equal(generic?.repository, "acme/api");
  assert.equal(generic?.source, "custom-stream");

  const traversal = parseIncomingEventLine(JSON.stringify({ type: "push", repository: "acme/.." }));
  assert.equal(traversal?.repository, undefined);

  assert.equal(parseIncomingEventLine(""), null);
  assert.equal(parseIncomingEventLine("not json {"), null);
  assert.equal(parseIncomingEventLine("[]"), null);
});

test("createNdjsonCommandEventSource parses chunked NDJSON with shell:false, drops oversized/bad lines, and stops cleanly", async () => {
  const spawned: Array<{ cmd: string; args: readonly string[]; shell: boolean }> = [];
  const proc = new FakeProcess();
  const spawnImpl: EventProcessSpawnImpl = (cmd, args, opts) => {
    spawned.push({ cmd, args, shell: opts.shell });
    return proc as unknown as ReturnType<EventProcessSpawnImpl>;
  };

  assert.throws(() => createNdjsonCommandEventSource({ command: "   ", spawnImpl }));
  assert.throws(() =>
    createNdjsonCommandEventSource({ command: 'gh event listen "unterminated', spawnImpl }),
  );

  const received: IncomingDaemonEvent[] = [];
  const activeChanges: boolean[] = [];
  const logs: string[] = [];
  const source = createNdjsonCommandEventSource({
    command: "gh event listen --follow --resource https://github.com/acme/app/pull/7",
    spawnImpl,
    maxLineBytes: 1024,
    token: "super_secret_token_999",
    log: (line) => logs.push(line),
  });

  assert.equal(source.isActive(), false);
  await source.start({
    onEvent: (ev) => received.push(ev),
    onActiveChange: (active) => activeChanges.push(active),
  });

  assert.equal(source.isActive(), false);
  assert.deepEqual(activeChanges, []);
  assert.equal(spawned.length, 1);
  assert.equal(spawned[0]?.cmd, "gh");
  assert.equal(spawned[0]?.shell, false);
  assert.deepEqual(spawned[0]?.args, [
    "event",
    "listen",
    "--follow",
    "--resource",
    "https://github.com/acme/app/pull/7",
  ]);

  proc.stdout.emit("data", Buffer.from('{"type":"pr.updated","repo":"acme/'));
  proc.stdout.emit("data", Buffer.from('app"}\nnot-valid-json\n'));
  proc.stdout.emit("data", Buffer.from(`{"type":"huge","pad":"${"x".repeat(2048)}"}\n`));
  const utf8Buf = Buffer.from('{"type":"check.done","repository":"acme/web","source":"café🚀"}\n');
  const splitAt = utf8Buf.indexOf(0xf0) + 2;
  proc.stdout.emit("data", utf8Buf.subarray(0, splitAt));
  proc.stdout.emit("data", utf8Buf.subarray(splitAt));

  assert.equal(source.isActive(), true);
  assert.deepEqual(activeChanges, [true]);
  assert.equal(received.length, 2);
  assert.equal(received[0]?.repository, "acme/app");
  assert.equal(received[1]?.repository, "acme/web");
  assert.equal(received[1]?.source, "café🚀");

  proc.stderr.emit("data", Buffer.from("auth failed super_secret_token_999\nforged=line"));
  assert.equal(logs.length, 1);
  assert.doesNotMatch(logs[0] ?? "", /super_secret_token_999/u);
  assert.doesNotMatch(logs[0] ?? "", /\n/u);
  assert.match(logs[0] ?? "", /\[REDACTED\]/u);

  await source.stop();
  assert.equal(source.isActive(), false);
  assert.deepEqual(proc.signals, ["SIGTERM"]);
  assert.deepEqual(activeChanges, [true, false]);
  assert.doesNotThrow(() => proc.emit("error", new Error("late ENOENT")));

  const proc2 = new FakeProcess();
  const source2 = createNdjsonCommandEventSource({
    command: "gh event listen --follow",
    spawnImpl: () => proc2 as unknown as ReturnType<EventProcessSpawnImpl>,
  });
  const changes2: boolean[] = [];
  await source2.start({
    onEvent: () => void 0,
    onActiveChange: (active) => changes2.push(active),
  });
  proc2.stdout.emit("data", '{"type":"event-source:ready"}\n');
  assert.equal(source2.isActive(), true);
  proc2.emit("close", 1);
  assert.equal(source2.isActive(), false);
  assert.deepEqual(changes2, [true, false]);
  await source2.stop();
});

test("createEventRefreshCoordinator debounces bursts into unique repo batches, enforces maxWaitMs, and cancels on stop", async () => {
  const targeted: Array<{ repos: readonly string[]; reason: string }> = [];
  let fullCount = 0;
  const coordinator = createEventRefreshCoordinator({
    debounceMs: 25,
    maxWaitMs: 60,
    onTargetedRefresh: (repos, reason) => targeted.push({ repos, reason }),
    onFullRefresh: () => {
      fullCount += 1;
    },
  });

  coordinator.push({ type: "pr.review", repository: "acme/app" });
  coordinator.push({ type: "pr.comment", repository: "acme/app" });
  coordinator.push({ type: "check.done", repository: "acme/api" });
  assert.equal(targeted.length, 0);

  await new Promise((r) => setTimeout(r, 45));
  assert.equal(targeted.length, 1);
  assert.deepEqual(targeted[0]?.repos, ["acme/app", "acme/api"]);
  assert.equal(fullCount, 0);

  for (let i = 0; i < 5; i += 1) {
    coordinator.push({ type: "busy.stream", repository: "acme/busy" });
    await new Promise((r) => setTimeout(r, 15));
  }
  assert.ok(targeted.length >= 2, "continuous traffic must still flush within maxWaitMs");

  coordinator.push({ type: "org.sync" });
  coordinator.flush();
  assert.equal(fullCount, 1);

  const countBeforeStop = targeted.length;
  coordinator.push({ type: "late.event", repository: "acme/web" });
  coordinator.stop();
  await new Promise((r) => setTimeout(r, 45));
  assert.equal(targeted.length, countBeforeStop);
});

test("createMonitorDaemon demotes polling to reconcileIntervalMs when EventSourcePort is active, refreshes targeted repos, and restores polling on disconnect", async () => {
  const portState: { handlers: EventSourceHandlers | null } = { handlers: null };
  let active = false;
  let stopCalls = 0;
  const fakePort: EventSourcePort = {
    name: "fake-events",
    start(h) {
      portState.handlers = h;
      active = true;
      h.onActiveChange?.(true);
    },
    stop() {
      stopCalls += 1;
      active = false;
    },
    isActive: () => active,
  };

  const fetchedRepos: string[] = [];
  let releaseBlockedApp: (() => void) | null = null;
  let blockNextApp = false;
  const daemon = createMonitorDaemon({
    repos: [
      { owner: "acme", repo: "app" },
      { owner: "acme", repo: "docs" },
    ],
    pollIntervalMs: 60_000,
    reconcileIntervalMs: 1_200_000,
    eventSource: fakePort,
    eventDebounceMs: 15,
    enableLiveTelemetry: false,
    enableWorktreeAudit: false,
    cacheFilePath: null,
    settingsFilePath: null,
    etagCacheFilePath: null,
    fetchRepo: async (target, observedAt) => {
      const slug = `${target.owner}/${target.repo}`;
      fetchedRepos.push(slug);
      if (blockNextApp && slug === "acme/app") {
        blockNextApp = false;
        await new Promise<void>((resolve) => {
          releaseBlockedApp = resolve;
        });
      }
      return {
        owner: target.owner,
        repo: target.repo,
        observedAt,
        prs: [],
      };
    },
  });

  const externalEvents: IncomingDaemonEvent[] = [];
  daemon.events.on("external-event", (ev: IncomingDaemonEvent) => externalEvents.push(ev));

  try {
    const initial = await daemon.start();
    assert.equal(initial.collector.collection?.pollIntervalMs, 60_000);
    assert.equal(initial.collector.collection?.effectivePollIntervalMs, 1_200_000);
    assert.match(initial.collector.collection?.message ?? "", /Event-driven mode/u);
    assert.deepEqual(fetchedRepos, ["acme/app", "acme/docs"]);

    const updatePromise = new Promise<void>((resolve) => {
      daemon.events.once("update", () => resolve());
    });
    portState.handlers?.onEvent({ type: "pr.review", repository: "acme/app" });
    portState.handlers?.onEvent({ type: "pr.comment", repository: "acme/docs" });
    await updatePromise;

    assert.equal(externalEvents.length, 2);
    assert.deepEqual(
      fetchedRepos.slice(2).sort((a, b) => a.localeCompare(b)),
      ["acme/app", "acme/docs"],
    );

    const beforeUnmonitored = fetchedRepos.length;
    for (let i = 0; i < 18; i += 1) {
      portState.handlers?.onEvent({ type: "pr.review", repository: `other/unmonitored-${i}` });
    }
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(
      fetchedRepos.length,
      beforeUnmonitored,
      "burst of 18 unmonitored repos must not promote to full-fleet cycle",
    );

    blockNextApp = true;
    const midCycleUpdates: number[] = [];
    const midDone = new Promise<void>((resolve) => {
      const onUpd = () => {
        midCycleUpdates.push(fetchedRepos.length);
        if (midCycleUpdates.length === 2) {
          daemon.events.off("update", onUpd);
          resolve();
        }
      };
      daemon.events.on("update", onUpd);
    });
    portState.handlers?.onEvent({ type: "pr.review", repository: "acme/app" });
    await new Promise((r) => setTimeout(r, 35));
    portState.handlers?.onEvent({ type: "pr.comment", repository: "acme/app" });
    await new Promise((r) => setTimeout(r, 35));
    portState.handlers?.onEvent({ type: "org.sync" });
    await new Promise((r) => setTimeout(r, 35));
    (releaseBlockedApp as (() => void) | null)?.();
    await midDone;
    assert.deepEqual(
      fetchedRepos.slice(beforeUnmonitored + 1).sort((a, b) => a.localeCompare(b)),
      ["acme/app", "acme/docs"],
    );

    active = false;
    portState.handlers?.onActiveChange?.(false);
    const restored = daemon.getState();
    assert.equal(restored.collector.collection?.pollIntervalMs, 60_000);
    assert.equal(restored.collector.collection?.effectivePollIntervalMs, undefined);
    assert.match(restored.collector.collection?.message ?? "", /Collecting every 60 s/u);
  } finally {
    daemon.stop();
  }
  assert.equal(stopCalls, 1);
});

test("loadMonitorConfig rejects eventCmd in config files and accepts reconcileIntervalMs", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ac-p4-cfg-"));
  try {
    const badPath = path.join(dir, "bad.json");
    writeFileSync(badPath, JSON.stringify({ eventCmd: "gh event listen --follow" }), "utf8");
    assert.throws(
      () => loadMonitorConfig(badPath),
      /eventCmd is not allowed in monitor config files/u,
    );

    const goodPath = path.join(dir, "good.json");
    writeFileSync(goodPath, JSON.stringify({ reconcileIntervalMs: 900_000 }), "utf8");
    const cfg = loadMonitorConfig(goodPath);
    assert.equal(cfg.reconcileIntervalMs, 900_000);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("createCollectionControl preserves reconciliation full-refresh intent and skips overlapping normal poll ticks", async () => {
  let runs = 0;
  let releaseFirst: (() => void) | null = null;
  const control = createCollectionControl({
    enabled: true,
    pollIntervalMs: 1000,
    reconcileIntervalMs: 1000,
    budgetReserve: 0,
    settingsFilePath: null,
    getReserveBreach: () => null,
    runCycle: async () => {
      runs += 1;
      if (runs === 1) {
        await new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
      }
    },
    onError: () => void 0,
    log: undefined,
    nowMs: Date.now,
  });

  const startPromise = control.start();
  control.wake();
  (releaseFirst as (() => void) | null)?.();
  await startPromise;
  await new Promise((r) => setTimeout(r, 20));
  control.stop();
  assert.equal(runs, 2, "explicit wake during in-flight cycle must run one follow-up cycle");

  let asyncStartDone: (() => void) | null = null;
  let asyncStopCalls = 0;
  let daemonFetches = 0;
  const slowStartDaemon = createMonitorDaemon({
    repos: [{ owner: "acme", repo: "app" }],
    pollIntervalMs: 1000,
    eventSource: {
      name: "slow-start",
      start: () =>
        new Promise<void>((resolve) => {
          asyncStartDone = resolve;
        }),
      stop: () => {
        asyncStopCalls += 1;
      },
      isActive: () => false,
    },
    enableLiveTelemetry: false,
    enableWorktreeAudit: false,
    cacheFilePath: null,
    settingsFilePath: null,
    etagCacheFilePath: null,
    fetchRepo: async (target, observedAt) => {
      daemonFetches += 1;
      return { owner: target.owner, repo: target.repo, observedAt, prs: [] };
    },
  });
  const starting = slowStartDaemon.start();
  slowStartDaemon.stop();
  (asyncStartDone as (() => void) | null)?.();
  await starting;
  assert.equal(daemonFetches, 0, "stop() during async eventSource.start() must cancel startup");
  assert.ok(asyncStopCalls >= 1);
});

test("disconnected NDJSON child immediately restores 300s polling from 900s reconciliation", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setInterval", "setTimeout"] });
  const proc = new FakeProcess();
  const source = createNdjsonCommandEventSource({
    command: "stream",
    spawnImpl: () => proc as unknown as ReturnType<EventProcessSpawnImpl>,
  });
  const cycle = t.mock.fn(async () => {});
  const control = createCollectionControl({
    enabled: true,
    pollIntervalMs: 300_000,
    budgetReserve: 0,
    settingsFilePath: null,
    getReserveBreach: () => null,
    runCycle: cycle,
    onError: (error) => assert.fail(String(error)),
    log: undefined,
    nowMs: Date.now,
  });
  const refreshes: IncomingDaemonEvent[] = [];
  const cadence = () =>
    control.describe().effectivePollIntervalMs ?? control.describe().pollIntervalMs;
  try {
    await control.start();
    await source.start({
      onEvent: (event) => refreshes.push(event),
      onActiveChange: control.setEventSourceActive,
    });
    proc.stdout.emit("data", '{"type":"event-source:ready"}\n');
    assert.equal(cadence(), 900_000);
    proc.stdout.emit("data", '{"type":"event-source:disconnected"}\n');
    assert.equal(cadence(), 300_000);
    assert.equal(source.isActive(), false);
    assert.deepEqual(refreshes, []);
    t.mock.timers.tick(299_999);
    assert.equal(cycle.mock.callCount(), 1);
    t.mock.timers.tick(1);
    assert.equal(cycle.mock.callCount(), 2);
  } finally {
    control.stop();
    await source.stop();
  }
});

test("a flapping event source cannot postpone the 300s poll", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setInterval", "setTimeout"] });
  const cycle = t.mock.fn(async () => {});
  const control = createCollectionControl({
    enabled: true,
    pollIntervalMs: 300_000,
    budgetReserve: 0,
    settingsFilePath: null,
    getReserveBreach: () => null,
    runCycle: cycle,
    onError: (error) => assert.fail(String(error)),
    log: undefined,
    nowMs: Date.now,
  });
  t.after(() => control.stop());
  await control.start();
  assert.equal(cycle.mock.callCount(), 1);
  for (let elapsedMs = 0; elapsedMs < 300_000; elapsedMs += 30_000) {
    control.setEventSourceActive(true);
    t.mock.timers.tick(15_000);
    control.setEventSourceActive(false);
    t.mock.timers.tick(15_000);
  }
  assert.equal(cycle.mock.callCount(), 2, "the poll stays due 300s after the last one");
});

test("event producer stderr never logs the event bridge token", async () => {
  const eventToken = "fixture-bridge-credential";
  const proc = new FakeProcess();
  const logs: string[] = [];
  const source = createNdjsonCommandEventSource({
    command: "stream",
    env: { AUTOMATION_CONSOLE_EVENT_TOKEN: eventToken },
    log: (line) => logs.push(line),
    spawnImpl: () => proc as unknown as ReturnType<EventProcessSpawnImpl>,
  });
  await source.start({ onEvent: () => void 0 });
  proc.stderr.emit("data", `handshake failed with ${eventToken}`);
  await source.stop();
  assert.deepEqual(logs, [
    'automation-console: event-source stderr="handshake failed with [REDACTED]"',
  ]);
});

test("NDJSON retries once across exit and close, fences late events and cancels timers on stop", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const children: FakeProcess[] = [];
  const source = createNdjsonCommandEventSource({
    command: "stream",
    readiness: "explicit",
    spawnImpl: () => {
      const child = new FakeProcess();
      children.push(child);
      return child as unknown as ReturnType<EventProcessSpawnImpl>;
    },
  });
  const onEvent = t.mock.fn();
  const onError = t.mock.fn();
  await source.start({ onEvent, onError });
  const first = children[0];
  assert.ok(first);
  first.stdout.emit("data", '{"type":"pr.updated"}\n');
  assert.equal(source.isActive(), false);
  assert.equal(onEvent.mock.callCount(), 0);
  first.stdout.emit("data", '{"type":"event-source:ready"}\n');
  assert.equal(source.isActive(), true);
  first.emit("exit", 1);
  assert.equal(source.isActive(), false);
  first.emit("close", 1);
  t.mock.timers.tick(499);
  assert.equal(children.length, 1);
  t.mock.timers.tick(501);
  const second = children[1];
  assert.ok(second);
  assert.equal(source.isActive(), false);
  second.stdout.emit("data", '{"type":"event-source:ready"}\n');
  first.stdout.emit("data", '{"type":"event-source:disconnected"}\n');
  assert.equal(source.isActive(), true);
  second.stdout.emit("data", '{"type":"event-source:disconnected"}\n');
  assert.equal(source.isActive(), false);
  t.mock.timers.tick(999);
  assert.equal(children.length, 2);
  t.mock.timers.tick(1001);
  assert.equal(children.length, 3);
  assert.deepEqual(second.signals, ["SIGTERM"]);
  children[2]?.stdout.emit("data", '{"type":"event-source:disconnected"}\n');
  children[2]?.emit("exit", 1);
  children[2]?.emit("close", 1);
  assert.equal(onError.mock.callCount(), 3, "a disconnect followed by exit schedules one retry");
  await source.stop();
  t.mock.timers.tick(60_000);
  assert.equal(children.length, 3);
});

test("a self-reconnecting stream must signal ready again before forwarding events", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const child = new FakeProcess();
  const source = createNdjsonCommandEventSource({
    command: "stream",
    spawnImpl: () => child as unknown as ReturnType<EventProcessSpawnImpl>,
  });
  const daemon = createMonitorDaemon({
    repos: [],
    enabled: false,
    token: null,
    eventSource: source,
    cacheFilePath: null,
    enableWorktreeAudit: false,
    enableLiveTelemetry: false,
    nowMs: () => 0,
  });
  t.after(() => daemon.stop());
  const initial = await daemon.start();
  assert.equal(initial.collector.eventSource?.state, "connecting");
  child.stdout.emit("data", "{}\nmalformed\n");
  assert.equal(source.isActive(), false);
  child.stdout.emit(
    "data",
    '{"type":"event-source:ready"}\n{"type":"push","repository":"acme/web"}\n',
  );
  assert.equal(daemon.getState().collector.eventSource?.state, "connected");
  child.stdout.emit(
    "data",
    '{"type":"event-source:disconnected","reconnecting":true}\n{"type":"push"}\n',
  );
  assert.equal(source.isActive(), false);
  assert.deepEqual(daemon.getState().collector.eventSource, {
    state: "reconnecting",
    reconnectCount: 1,
    lastEventAt: "1970-01-01T00:00:00.000Z",
    lastError: "Event stream disconnected",
  });
  t.mock.timers.tick(30_000);
  child.stdout.emit("data", '{"type":"event-source:ready"}\n');
  t.mock.timers.tick(60_000);
  assert.deepEqual(child.signals, []);
  assert.equal(source.isActive(), true);
});

test("activating event source during pending first cycle runs exactly one cycle", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = Date.parse("2026-12-28T03:00:00Z");
  let resolveFirst: () => void = () => {
    assert.fail("expected first cycle to start before resolving");
  };
  let cycles = 0;
  const control = createCollectionControl({
    enabled: true,
    pollIntervalMs: 300_000,
    budgetReserve: 0,
    settingsFilePath: null,
    getReserveBreach: () => null,
    runCycle: async () => {
      cycles += 1;
      if (cycles === 1) {
        await new Promise<void>((resolve) => {
          resolveFirst = resolve;
        });
      }
    },
    onError: (error) => assert.fail(String(error)),
    log: undefined,
    nowMs: () => now,
  });
  t.after(() => control.stop());
  const starting = control.start();
  now += 500;
  control.setEventSourceActive(true);
  t.mock.timers.tick(100);
  resolveFirst();
  await starting;
  await Promise.resolve();
  t.mock.timers.tick(1000);
  assert.equal(cycles, 1, "mid-first-cycle activation must not fire an extra immediate full cycle");
});

test("NDJSON child draining stdout between exit and close delivers trailing events", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const proc = new FakeProcess();
  const events: IncomingDaemonEvent[] = [];
  const source = createNdjsonCommandEventSource({
    command: "stream",
    spawnImpl: () => proc as unknown as ReturnType<EventProcessSpawnImpl>,
  });
  t.after(() => source.stop());
  await source.start({ onEvent: (ev) => events.push(ev) });
  proc.stdout.emit("data", '{"type":"event-source:ready"}\n');
  proc.emit("exit", 0);
  assert.equal(source.isActive(), false);
  proc.stdout.emit("data", '{"type":"push","repository":"acme/web"}\n');
  proc.emit("close", 0);
  assert.equal(events.length, 1);
  assert.equal(events[0]?.repository, "acme/web");
});

test("reconnecting event source requests one debounced full catch-up refresh with spacing", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = Date.parse("2026-12-28T03:00:00Z");
  let activeCb: ((active: boolean) => void) | undefined;
  let fullRefreshes = 0;
  let wakes = 0;
  const attached = attachDaemonEventSource({
    eventSource: {
      name: "stub",
      start(handlers) {
        activeCb = handlers.onActiveChange;
      },
      stop() {},
      isActive: () => false,
    },
    eventDebounceMs: 50,
    nowMs: () => now,
    onStatusChange: () => {},
    onActiveChange: () => {},
    tierScheduler: {
      enqueueRepoRefresh: () => {},
      requestFullRefresh: () => {
        fullRefreshes += 1;
      },
    },
    events: {
      emit: (name) => {
        if (name === "wake") wakes += 1;
        return true;
      },
    },
  });
  t.after(() => attached.stop());
  await attached.start();
  activeCb?.(true);
  t.mock.timers.tick(100);
  assert.equal(fullRefreshes, 0, "initial connect does not trigger catch-up refresh");
  activeCb?.(false);
  now += 1000;
  activeCb?.(true);
  t.mock.timers.tick(100);
  assert.equal(fullRefreshes, 1, "first reconnect triggers one debounced catch-up refresh");
  assert.equal(wakes, 1);
  activeCb?.(false);
  now += 5000;
  activeCb?.(true);
  t.mock.timers.tick(100);
  assert.equal(fullRefreshes, 1, "flapping reconnect inside spacing window is rate-limited");
  activeCb?.(false);
  now += 31_000;
  activeCb?.(true);
  t.mock.timers.tick(100);
  assert.equal(fullRefreshes, 2, "reconnect after spacing window triggers catch-up refresh");
});

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test, { type TestContext } from "node:test";

import { attachDaemonEventSource } from "./daemon-event-source.ts";
import { BRIDGE_WATCHDOG_MS, createReconnectBackoff } from "./event-reconnect.ts";
import { parseIncomingEventLine, parseStreamFrame } from "./event-source-port.ts";
import {
  createNdjsonCommandEventSource,
  type EventProcessSpawnImpl,
} from "./ndjson-event-source.ts";

class FakeProcess extends EventEmitter {
  readonly stdout = new EventEmitter();
  readonly stderr = new EventEmitter();
  kill(): boolean {
    return true;
  }
}

async function attachStub(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const counts = { full: 0 };
  let setActive: ((active: boolean) => void) | undefined;
  const attached = attachDaemonEventSource({
    eventSource: {
      name: "stub",
      start(handlers) {
        setActive = handlers.onActiveChange;
      },
      stop() {},
      isActive: () => false,
    },
    eventDebounceMs: 0,
    nowMs: Date.now,
    onStatusChange: () => {},
    onActiveChange: () => {},
    tierScheduler: {
      enqueueRepoRefresh: () => {},
      requestFullRefresh: () => {
        counts.full += 1;
      },
    },
    events: { emit: () => true },
  });
  t.after(() => attached.stop());
  await attached.start();
  const reconnect = () => {
    setActive?.(false);
    setActive?.(true);
  };
  setActive?.(true);
  reconnect();
  assert.equal(counts.full, 1);
  return { attached, counts, reconnect };
}

test("reconnects inside the spacing window coalesce into one trailing catch-up", async (t) => {
  const { counts, reconnect } = await attachStub(t);
  t.mock.timers.tick(5_000);
  reconnect();
  t.mock.timers.tick(5_000);
  reconnect();
  t.mock.timers.tick(19_999);
  assert.equal(counts.full, 1);
  t.mock.timers.tick(1);
  assert.equal(counts.full, 2);
  t.mock.timers.tick(120_000);
  assert.equal(counts.full, 2);
});

test("stop() clears a pending trailing catch-up timer", async (t) => {
  const { attached, counts, reconnect } = await attachStub(t);
  t.mock.timers.tick(5_000);
  const cleared = t.mock.method(globalThis, "clearTimeout");
  reconnect();
  attached.stop();
  assert.ok(cleared.mock.calls.some((call) => call.arguments[0] !== undefined));
  t.mock.timers.tick(60_000);
  assert.equal(counts.full, 1);
});

for (const readiness of ["auto", "explicit"] as const) {
  test(`${readiness} source forwards drained lines after exit without reactivating`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const proc = new FakeProcess();
    const source = createNdjsonCommandEventSource({
      command: "stream",
      readiness,
      spawnImpl: () => proc as unknown as ReturnType<EventProcessSpawnImpl>,
    });
    t.after(() => source.stop());
    const activeChanges: boolean[] = [];
    const repositories: (string | undefined)[] = [];
    const errors: unknown[] = [];
    await source.start({
      onEvent: (event) => repositories.push(event.repository),
      onActiveChange: (active) => activeChanges.push(active),
      onError: (error) => errors.push(error),
    });
    proc.stdout.emit("data", '{"type":"event-source:ready"}\n');
    proc.emit("exit", 0);
    proc.stdout.emit(
      "data",
      '{"type":"push","repository":"acme/web"}\n{"type":"event-source:ready"}\n',
    );
    proc.stdout.emit("data", '{"type":"push","repository":"acme/api"}');
    proc.emit("close", 0);
    assert.deepEqual(repositories, ["acme/web", "acme/api"]);
    assert.equal(source.isActive(), false);
    assert.deepEqual(activeChanges, [true, false]);
    assert.equal(errors.length, 1);
  });
}

test("webhook-shaped repository.full_name resolves at top level and under data", () => {
  const top = { type: "push", repository: { full_name: "acme/web" } };
  const nested = { type: "push", data: { repository: { full_name: "acme/api" } } };
  assert.equal(parseIncomingEventLine(JSON.stringify(top))?.repository, "acme/web");
  assert.equal(parseIncomingEventLine(JSON.stringify(nested))?.repository, "acme/api");
  assert.equal(parseStreamFrame(JSON.stringify(top))?.kind, "event");
  for (const fullName of ["../etc", "acme", "a/b/c", 7]) {
    const bad = JSON.stringify({ type: "push", repository: { full_name: fullName } });
    assert.equal(parseIncomingEventLine(bad)?.repository, undefined);
    assert.equal(parseStreamFrame(bad), null);
  }
});

test("reconnect backoff caps at 300s and resets after a stable connection", (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  t.mock.method(Math, "random", () => 1);
  const backoff = createReconnectBackoff();
  const delays = Array.from({ length: 11 }, () => backoff.nextDelay());
  assert.deepEqual(
    delays,
    [1, 2, 4, 8, 16, 32, 64, 128, 256, 300, 300].map((seconds) => seconds * 1_000),
  );
  backoff.connected();
  t.mock.timers.tick(59_999);
  assert.equal(backoff.nextDelay(), 300_000);
  backoff.connected();
  t.mock.timers.tick(60_000);
  assert.equal(backoff.nextDelay(), 1_000);
  assert.equal(BRIDGE_WATCHDOG_MS, 330_000);
});

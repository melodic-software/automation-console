import assert from "node:assert/strict";
import { test } from "node:test";

import { createDaemonObservabilityCollector } from "./daemon-observability.ts";
import { createGitHubEtagClient } from "./github-etag-client.ts";
import {
  createHostSystemdCollector,
  createLocalCapacityCollector,
  DEFAULT_SYSTEMD_UNITS,
  isAllowlistedSystemdUnit,
  parseProcMeminfo,
  parseSystemctlShowOutput,
} from "./index.ts";

test("parseProcMeminfo and createLocalCapacityCollector read Linux /proc/meminfo, statfs, and os fallback", async () => {
  const sampleMeminfo = [
    "MemTotal:       16384000 kB",
    "MemFree:         1024000 kB",
    "MemAvailable:    8192000 kB",
  ].join("\n");
  const parsed = parseProcMeminfo(sampleMeminfo);
  assert.deepEqual(parsed, {
    memTotalBytes: 16_384_000 * 1024,
    memAvailableBytes: 8_192_000 * 1024,
  });
  assert.equal(parseProcMeminfo("MemTotal: 100 kB"), null);

  const linuxCollector = createLocalCapacityCollector({
    worktreesPath: "/srv/worktrees",
    tmpPath: "/tmp",
    readCpus: () => [{}, {}, {}, {}],
    readLoadavg: () => [2.0, 1.5, 1.0],
    readTextFile: () => sampleMeminfo,
    readStatfs: (target) =>
      target === "/srv/worktrees"
        ? { bavail: 10_000, bsize: 4096 }
        : { bavail: 5_000, bsize: 4096 },
    getActiveLocalAgents: () => 2,
  });

  const envRes = await linuxCollector.collect({ observedAt: "2026-12-24T01:00:00Z" });
  assert.equal(envRes.ok, true);
  if (!envRes.ok) return;
  assert.equal(envRes.value.source, "local-capacity");
  assert.equal(envRes.value.freshness, "fresh");
  assert.equal(envRes.value.data.source, "linux-proc");
  assert.equal(envRes.value.data.cpuCount, 4);
  assert.equal(envRes.value.data.cpuUtilizationRatio, 0.5);
  assert.equal(envRes.value.data.memAvailableRatio, 0.5);
  assert.equal(envRes.value.data.worktreesFreeBytes, 10_000 * 4096);
  assert.equal(envRes.value.data.tmpFreeBytes, 5_000 * 4096);
  assert.equal(envRes.value.data.activeLocalAgents, 2);

  const fallbackCollector = createLocalCapacityCollector({
    readCpus: () => [{}, {}],
    readLoadavg: () => [0.5, 0.2, 0.1],
    readTextFile: () => null,
    readTotalMem: () => 8 * 1024 ** 3,
    readFreeMem: () => 2 * 1024 ** 3,
    readStatfs: () => null,
  });
  const fbRes = await fallbackCollector.collect({ observedAt: "2026-12-24T01:05:00Z" });
  assert.equal(fbRes.ok, true);
  if (fbRes.ok) {
    assert.equal(fbRes.value.data.source, "os-fallback");
    assert.equal(fbRes.value.data.memAvailableRatio, 0.25);
    assert.equal(fbRes.value.data.worktreesFreeBytes, null);
    assert.equal(fbRes.value.data.tmpFreeBytes, null);
  }
});

test("createHostSystemdCollector validates allowlisted units, parses show output, and fails gracefully", async () => {
  assert.ok(DEFAULT_SYSTEMD_UNITS.length >= 2);
  assert.equal(isAllowlistedSystemdUnit("automation-console.service"), true);
  assert.equal(isAllowlistedSystemdUnit("worker@1.timer"), true);
  assert.equal(isAllowlistedSystemdUnit("--help.service"), false);
  assert.equal(isAllowlistedSystemdUnit("../evil.service"), false);
  assert.equal(isAllowlistedSystemdUnit("unit;rm -rf /.service"), false);
  assert.equal(isAllowlistedSystemdUnit("shell.socket"), false);

  const showOutput = [
    "Id=automation-console.service",
    "LoadState=loaded",
    "ActiveState=active",
    "SubState=running",
    "UnitFileState=enabled",
    "ActiveEnterTimestamp=Thu 2026-12-24 00:00:00 UTC",
    "Result=success",
    "",
    "Id=automation-console.timer",
    "LoadState=loaded",
    "ActiveState=waiting",
    "SubState=waiting",
    "UnitFileState=enabled",
    "NextElapseUSecRealtime=Thu 2026-12-24 02:00:00 UTC",
    "",
    "Id=unlisted.service",
    "LoadState=loaded",
    "ActiveState=active",
  ].join("\n");

  const parsed = parseSystemctlShowOutput(
    showOutput,
    new Set(["automation-console.service", "automation-console.timer"]),
  );
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0]?.healthy, true);
  assert.equal(parsed[1]?.kind, "timer");
  assert.equal(parsed[1]?.healthy, true);

  let seenArgs: readonly string[] = [];
  const collector = createHostSystemdCollector({
    units: ["automation-console.service", "automation-console.timer", "--bad.service"],
    execFileImpl: async (_file, args) => {
      seenArgs = args;
      return { stdout: showOutput, stderr: "" };
    },
  });
  const okRes = await collector.collect({ observedAt: "2026-12-24T01:00:00Z" });
  assert.equal(okRes.ok, true);
  assert.ok(!seenArgs.includes("--bad.service"));
  if (okRes.ok) {
    assert.equal(okRes.value.freshness, "fresh");
    assert.equal(okRes.value.data.available, true);
    assert.equal(okRes.value.data.units.length, 2);
  }

  const missingCollector = createHostSystemdCollector({
    units: ["automation-console.service"],
    execFileImpl: async () => {
      const err = Object.assign(new Error("spawn systemctl ENOENT"), { code: "ENOENT" });
      throw err;
    },
  });
  const missingRes = await missingCollector.collect({ observedAt: "2026-12-24T01:00:00Z" });
  assert.equal(missingRes.ok, true);
  if (missingRes.ok) {
    assert.equal(missingRes.value.freshness, "unavailable");
    assert.equal(missingRes.value.data.available, false);
    assert.match(missingRes.value.data.reason ?? "", /not installed/iu);
  }
});

test("daemon observability collector populates localCapacity cleanly alongside existing state", async () => {
  const client = createGitHubEtagClient({ token: "tok" });
  const obs = createDaemonObservabilityCollector({
    options: { repos: [], enableHostProbes: true, enableHostSystemd: false },
    client,
    nowMs: () => Date.parse("2026-12-24T01:00:00Z"),
    onWarning: () => {},
  });

  const state = await obs.collect({
    observedAt: "2026-12-24T01:00:00Z",
    targets: [],
    capabilitiesByRepo: new Map(),
  });
  assert.ok(state.localCapacity !== null);
  assert.equal(state.localCapacity.observedAt, "2026-12-24T01:00:00Z");
  assert.ok(state.localCapacity.cpuCount >= 1);
  assert.equal(state.hostSystemd, null);
});

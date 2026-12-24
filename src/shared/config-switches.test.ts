import assert from "node:assert/strict";
import { test } from "node:test";

import {
  CONSOLE_SWITCH_DEFINITIONS,
  CONSOLE_SWITCH_NAMES,
  type ConsoleSwitchDefinition,
  type ConsoleSwitches,
  type ConsoleSwitchKind,
  type ConsoleSwitchName,
  type ConsoleSwitchSource,
  type InvalidConsoleSwitch,
  type ParsedBooleanSwitch,
  parseExactBooleanSwitch,
  resolveConsoleSwitches,
} from "./config-switches.ts";

test("parseExactBooleanSwitch enforces strict lowercase true/false semantics", () => {
  const unset: ParsedBooleanSwitch = parseExactBooleanSwitch(undefined);
  assert.deepEqual(unset, { status: "unset" });
  assert.deepEqual(parseExactBooleanSwitch(""), { status: "unset" });
  assert.deepEqual(parseExactBooleanSwitch("true"), { status: "valid", value: true });
  assert.deepEqual(parseExactBooleanSwitch("false"), { status: "valid", value: false });

  for (const invalid of ["1", "0", "yes", "no", "TRUE", "False", " true ", "on"]) {
    assert.deepEqual(parseExactBooleanSwitch(invalid), { status: "invalid" });
  }
});

test("resolveConsoleSwitches defaults all seven canonical switches fail-closed", () => {
  assert.equal(CONSOLE_SWITCH_DEFINITIONS.length, 7);
  assert.equal(CONSOLE_SWITCH_NAMES.length, 7);
  const firstDef: ConsoleSwitchDefinition | undefined = CONSOLE_SWITCH_DEFINITIONS[0];
  const firstKind: ConsoleSwitchKind | undefined = firstDef?.kind;
  assert.equal(firstKind, "opt-in-feature");

  const resolved: ConsoleSwitches = resolveConsoleSwitches({});
  assert.equal(resolved.terminalDockEnabled, false);
  assert.equal(resolved.ttydSidecarEnabled, false);
  assert.equal(resolved.wtHandoffEnabled, false);
  assert.equal(resolved.antigravityEnabled, false);
  assert.equal(resolved.batchHilEnabled, false);
  assert.equal(resolved.otlpIngestEnabled, false);
  assert.equal(resolved.capacityGuardDisabled, false);
  assert.deepEqual(resolved.invalidSwitches, []);

  for (const name of CONSOLE_SWITCH_NAMES) {
    const source: ConsoleSwitchSource = resolved.resolvedFrom[name];
    assert.equal(source, "default");
  }
});

test("resolveConsoleSwitches accepts exact true/false and fails closed on non-canonical strings", () => {
  const resolved = resolveConsoleSwitches({
    AUTOMATION_CONSOLE_TERMINAL_DOCK_ENABLED: "true",
    AUTOMATION_CONSOLE_TTYD_SIDECAR_ENABLED: "false",
    AUTOMATION_CONSOLE_WT_HANDOFF_ENABLED: "1",
    AUTOMATION_CONSOLE_ANTIGRAVITY_ENABLED: "TRUE",
    AUTOMATION_CONSOLE_BATCH_HIL_ENABLED: "true",
    AUTOMATION_CONSOLE_OTLP_INGEST_ENABLED: "yes",
    AUTOMATION_CONSOLE_CAPACITY_GUARD_DISABLED: "true",
  });

  assert.equal(resolved.terminalDockEnabled, true);
  assert.equal(resolved.ttydSidecarEnabled, false);
  assert.equal(resolved.wtHandoffEnabled, false);
  assert.equal(resolved.antigravityEnabled, false);
  assert.equal(resolved.batchHilEnabled, true);
  assert.equal(resolved.otlpIngestEnabled, false);
  assert.equal(resolved.capacityGuardDisabled, true);

  const expectedInvalidNames: readonly ConsoleSwitchName[] = [
    "AUTOMATION_CONSOLE_WT_HANDOFF_ENABLED",
    "AUTOMATION_CONSOLE_ANTIGRAVITY_ENABLED",
    "AUTOMATION_CONSOLE_OTLP_INGEST_ENABLED",
  ];
  const invalidList: readonly InvalidConsoleSwitch[] = resolved.invalidSwitches;
  assert.deepEqual(
    invalidList.map((entry) => entry.name),
    expectedInvalidNames,
  );
  assert.equal(resolved.resolvedFrom.AUTOMATION_CONSOLE_TERMINAL_DOCK_ENABLED, "canonical");
  assert.equal(resolved.resolvedFrom.AUTOMATION_CONSOLE_OTLP_INGEST_ENABLED, "invalid-fallback");
});

type ConsoleSwitchKind = "opt-in-feature" | "kill-switch";

export type ConsoleSwitchName =
  | "AUTOMATION_CONSOLE_TERMINAL_DOCK_ENABLED"
  | "AUTOMATION_CONSOLE_TTYD_SIDECAR_ENABLED"
  | "AUTOMATION_CONSOLE_WT_HANDOFF_ENABLED"
  | "AUTOMATION_CONSOLE_ANTIGRAVITY_ENABLED"
  | "AUTOMATION_CONSOLE_BATCH_HIL_ENABLED"
  | "AUTOMATION_CONSOLE_OTLP_INGEST_ENABLED"
  | "AUTOMATION_CONSOLE_CAPACITY_GUARD_DISABLED";

interface ConsoleSwitchDefinition {
  readonly canonicalName: ConsoleSwitchName;
  readonly kind: ConsoleSwitchKind;
  readonly defaultValue: boolean;
}

export type ConsoleSwitchSource = "canonical" | "default" | "invalid-fallback";

export interface InvalidConsoleSwitch {
  readonly name: ConsoleSwitchName;
  readonly rawValue: string;
}

export interface ConsoleSwitches {
  readonly terminalDockEnabled: boolean;
  readonly ttydSidecarEnabled: boolean;
  readonly wtHandoffEnabled: boolean;
  readonly antigravityEnabled: boolean;
  readonly batchHilEnabled: boolean;
  readonly otlpIngestEnabled: boolean;
  readonly capacityGuardDisabled: boolean;
  readonly resolvedFrom: Readonly<Record<ConsoleSwitchName, ConsoleSwitchSource>>;
  readonly invalidSwitches: readonly InvalidConsoleSwitch[];
}

const CONSOLE_SWITCH_DEFINITIONS: readonly ConsoleSwitchDefinition[] = Object.freeze([
  Object.freeze({
    canonicalName: "AUTOMATION_CONSOLE_TERMINAL_DOCK_ENABLED" as const,
    kind: "opt-in-feature" as const,
    defaultValue: false,
  }),
  Object.freeze({
    canonicalName: "AUTOMATION_CONSOLE_TTYD_SIDECAR_ENABLED" as const,
    kind: "opt-in-feature" as const,
    defaultValue: false,
  }),
  Object.freeze({
    canonicalName: "AUTOMATION_CONSOLE_WT_HANDOFF_ENABLED" as const,
    kind: "opt-in-feature" as const,
    defaultValue: false,
  }),
  Object.freeze({
    canonicalName: "AUTOMATION_CONSOLE_ANTIGRAVITY_ENABLED" as const,
    kind: "opt-in-feature" as const,
    defaultValue: false,
  }),
  Object.freeze({
    canonicalName: "AUTOMATION_CONSOLE_BATCH_HIL_ENABLED" as const,
    kind: "opt-in-feature" as const,
    defaultValue: false,
  }),
  Object.freeze({
    canonicalName: "AUTOMATION_CONSOLE_OTLP_INGEST_ENABLED" as const,
    kind: "opt-in-feature" as const,
    defaultValue: false,
  }),
  Object.freeze({
    canonicalName: "AUTOMATION_CONSOLE_CAPACITY_GUARD_DISABLED" as const,
    kind: "kill-switch" as const,
    defaultValue: false,
  }),
]);

export const CONSOLE_SWITCH_NAMES: readonly ConsoleSwitchName[] = Object.freeze(
  CONSOLE_SWITCH_DEFINITIONS.map((def) => def.canonicalName),
);

export interface ParsedBooleanSwitch {
  readonly status: "unset" | "valid" | "invalid";
  readonly value?: boolean;
}

export function parseExactBooleanSwitch(raw: string | undefined): ParsedBooleanSwitch {
  if (raw === undefined || raw === "") {
    return Object.freeze({ status: "unset" as const });
  }
  if (raw === "true") {
    return Object.freeze({ status: "valid" as const, value: true });
  }
  if (raw === "false") {
    return Object.freeze({ status: "valid" as const, value: false });
  }
  return Object.freeze({ status: "invalid" as const });
}

function resolveSingleConsoleSwitch(
  def: ConsoleSwitchDefinition,
  env: Readonly<Record<string, string | undefined>>,
): { readonly value: boolean; readonly source: ConsoleSwitchSource; readonly invalidRaw?: string } {
  const raw = env[def.canonicalName];
  const parsed = parseExactBooleanSwitch(raw);
  if (parsed.status === "valid" && parsed.value !== undefined) {
    return { value: parsed.value, source: "canonical" };
  }
  if (parsed.status === "invalid") {
    return { value: def.defaultValue, source: "invalid-fallback", invalidRaw: raw ?? "" };
  }
  return { value: def.defaultValue, source: "default" };
}

export function resolveConsoleSwitches(
  env: Readonly<Record<string, string | undefined>> = {},
): ConsoleSwitches {
  const values = {} as Record<ConsoleSwitchName, boolean>;
  const resolvedFrom = {} as Record<ConsoleSwitchName, ConsoleSwitchSource>;
  const invalidSwitches: InvalidConsoleSwitch[] = [];

  for (const def of CONSOLE_SWITCH_DEFINITIONS) {
    const outcome = resolveSingleConsoleSwitch(def, env);
    values[def.canonicalName] = outcome.value;
    resolvedFrom[def.canonicalName] = outcome.source;
    if (outcome.invalidRaw !== undefined) {
      invalidSwitches.push(
        Object.freeze({ name: def.canonicalName, rawValue: outcome.invalidRaw }),
      );
    }
  }

  return Object.freeze({
    terminalDockEnabled: values.AUTOMATION_CONSOLE_TERMINAL_DOCK_ENABLED,
    ttydSidecarEnabled: values.AUTOMATION_CONSOLE_TTYD_SIDECAR_ENABLED,
    wtHandoffEnabled: values.AUTOMATION_CONSOLE_WT_HANDOFF_ENABLED,
    antigravityEnabled: values.AUTOMATION_CONSOLE_ANTIGRAVITY_ENABLED,
    batchHilEnabled: values.AUTOMATION_CONSOLE_BATCH_HIL_ENABLED,
    otlpIngestEnabled: values.AUTOMATION_CONSOLE_OTLP_INGEST_ENABLED,
    capacityGuardDisabled: values.AUTOMATION_CONSOLE_CAPACITY_GUARD_DISABLED,
    resolvedFrom: Object.freeze(resolvedFrom),
    invalidSwitches: Object.freeze(invalidSwitches),
  });
}

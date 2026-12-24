/** Classification of a canonical configuration switch. */
export type ConsoleSwitchKind = "opt-in-feature" | "kill-switch";

/** Canonical environment variable names governing console capabilities. */
export type ConsoleSwitchName =
  | "AUTOMATION_CONSOLE_TERMINAL_DOCK_ENABLED"
  | "AUTOMATION_CONSOLE_TTYD_SIDECAR_ENABLED"
  | "AUTOMATION_CONSOLE_WT_HANDOFF_ENABLED"
  | "AUTOMATION_CONSOLE_ANTIGRAVITY_ENABLED"
  | "AUTOMATION_CONSOLE_BATCH_HIL_ENABLED"
  | "AUTOMATION_CONSOLE_OTLP_INGEST_ENABLED"
  | "AUTOMATION_CONSOLE_CAPACITY_GUARD_DISABLED";

/** Metadata defining a single console configuration switch. */
export interface ConsoleSwitchDefinition {
  readonly canonicalName: ConsoleSwitchName;
  readonly kind: ConsoleSwitchKind;
  readonly defaultValue: boolean;
}

/** Provenance describing how a switch value was resolved. */
export type ConsoleSwitchSource = "canonical" | "default" | "invalid-fallback";

/** Diagnostic record for a switch configured with a non-canonical value. */
export interface InvalidConsoleSwitch {
  readonly name: ConsoleSwitchName;
  readonly rawValue: string;
}

/** Resolved fail-closed boolean switches for the automation console. */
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

/** Canonical switch definitions with fail-closed unset defaults. */
export const CONSOLE_SWITCH_DEFINITIONS: readonly ConsoleSwitchDefinition[] = Object.freeze([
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

/** Ordered list of all canonical console switch environment variable names. */
export const CONSOLE_SWITCH_NAMES: readonly ConsoleSwitchName[] = Object.freeze(
  CONSOLE_SWITCH_DEFINITIONS.map((def) => def.canonicalName),
);

/** Result of parsing a single exact `"true"` / `"false"` switch string. */
export interface ParsedBooleanSwitch {
  readonly status: "unset" | "valid" | "invalid";
  readonly value?: boolean;
}

/** Parse an environment value enforcing exact `"true"` / `"false"` semantics. */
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
): {
  readonly value: boolean;
  readonly source: ConsoleSwitchSource;
  readonly invalidRaw?: string;
} {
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

/** Resolve all console configuration switches fail-closed from an environment map. */
export function resolveConsoleSwitches(
  env: Readonly<Record<string, string | undefined>> = {},
): ConsoleSwitches {
  const values = new Map<ConsoleSwitchName, boolean>();
  const resolvedFrom = {} as Record<ConsoleSwitchName, ConsoleSwitchSource>;
  const invalidSwitches: InvalidConsoleSwitch[] = [];

  for (const def of CONSOLE_SWITCH_DEFINITIONS) {
    const outcome = resolveSingleConsoleSwitch(def, env);
    values.set(def.canonicalName, outcome.value);
    resolvedFrom[def.canonicalName] = outcome.source;
    if (outcome.invalidRaw !== undefined) {
      invalidSwitches.push(
        Object.freeze({ name: def.canonicalName, rawValue: outcome.invalidRaw }),
      );
    }
  }

  return Object.freeze({
    terminalDockEnabled: values.get("AUTOMATION_CONSOLE_TERMINAL_DOCK_ENABLED") ?? false,
    ttydSidecarEnabled: values.get("AUTOMATION_CONSOLE_TTYD_SIDECAR_ENABLED") ?? false,
    wtHandoffEnabled: values.get("AUTOMATION_CONSOLE_WT_HANDOFF_ENABLED") ?? false,
    antigravityEnabled: values.get("AUTOMATION_CONSOLE_ANTIGRAVITY_ENABLED") ?? false,
    batchHilEnabled: values.get("AUTOMATION_CONSOLE_BATCH_HIL_ENABLED") ?? false,
    otlpIngestEnabled: values.get("AUTOMATION_CONSOLE_OTLP_INGEST_ENABLED") ?? false,
    capacityGuardDisabled: values.get("AUTOMATION_CONSOLE_CAPACITY_GUARD_DISABLED") ?? false,
    resolvedFrom: Object.freeze(resolvedFrom),
    invalidSwitches: Object.freeze(invalidSwitches),
  });
}

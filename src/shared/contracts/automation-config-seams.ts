/**
 * Seam parsers (`secrets`, `compute`, `checks`, `workTracking`, `telemetry`)
 * for `automation.json`. Zero Node builtins, zero I/O.
 */

import { DEFAULT_AUTOMATION_CONFIG } from "./automation-config-defaults.ts";
import {
  parseCustomChecks,
  parseMutationCheckConfig,
  parseStatefulVerification,
} from "./automation-config-extensions.ts";
import { parseRatchetsSection } from "./automation-config-ratchets.ts";
import {
  isPlainObject,
  type Rejection,
  type ResolvedAutomationConfig,
  readOptBool,
  readOptEnum,
  readOptStr,
  readOptStrArr,
} from "./automation-config-types.ts";
import { AUTH_MODES, type AuthMode, SECRET_PROVIDERS } from "./domain-values.ts";

const WORK_TRACKING_PROVIDERS = [
  "github-issues",
  "linear",
  "jira",
  "azure-devops",
  "custom",
] as const;
const TELEMETRY_SINKS = ["step-summary", "jsonl-artifact", "otlp-http"] as const;

function readStringMap(
  raw: unknown,
  fallback: Readonly<Record<string, string>>,
  path: string,
  rejections: Rejection[],
): Readonly<Record<string, string>> {
  if (raw === undefined) return fallback;
  if (!isPlainObject(raw)) {
    rejections.push({
      path,
      message: "Expected object",
      code: "invalid-object",
    });
    return fallback;
  }
  const map: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === "string") map[k] = v;
    else
      rejections.push({
        path: `${path}.${k}`,
        message: "Expected string",
        code: "invalid-string",
      });
  }
  return map;
}

function parseCredentialModes(
  raw: unknown,
  defaults: Readonly<Record<string, AuthMode>>,
  rejections: Rejection[],
): Record<string, AuthMode> {
  const credentialModes: Record<string, AuthMode> = { ...defaults };
  if (raw === undefined) return credentialModes;
  if (!isPlainObject(raw)) {
    rejections.push({
      path: "secrets.credentialModes",
      message: "Expected object",
      code: "invalid-object",
    });
    return credentialModes;
  }
  for (const [k, v] of Object.entries(raw)) {
    const mode = readOptEnum(
      typeof v === "string" ? v : String(v),
      AUTH_MODES,
      `secrets.credentialModes.${k}`,
      rejections,
    );
    if (mode !== undefined) credentialModes[k] = mode;
  }
  return credentialModes;
}

export function parseSecretsSeam(
  raw: unknown,
  rejections: Rejection[],
): ResolvedAutomationConfig["secrets"] {
  const d = DEFAULT_AUTOMATION_CONFIG.secrets;
  if (raw === undefined) return d;
  if (!isPlainObject(raw)) {
    rejections.push({
      path: "secrets",
      message: "Expected object",
      code: "invalid-object",
    });
    return d;
  }
  const provider =
    readOptEnum(
      readOptStr(raw, "provider", "secrets", rejections),
      SECRET_PROVIDERS,
      "secrets.provider",
      rejections,
    ) ?? d.provider;
  const credentialModes = parseCredentialModes(raw.credentialModes, d.credentialModes, rejections);
  const command = readOptStrArr(raw, "command", "secrets", rejections);
  return {
    provider,
    credentialModes,
    ...(command === undefined ? {} : { command }),
    envMapping: readStringMap(raw.envMapping, d.envMapping, "secrets.envMapping", rejections),
  };
}

export function parseComputeSeam(
  raw: unknown,
  rejections: Rejection[],
): ResolvedAutomationConfig["compute"] {
  const d = DEFAULT_AUTOMATION_CONFIG.compute;
  if (raw === undefined) return d;
  if (!isPlainObject(raw)) {
    rejections.push({
      path: "compute",
      message: "Expected object",
      code: "invalid-object",
    });
    return d;
  }
  return {
    agentRunner: readOptStr(raw, "agentRunner", "compute", rejections) ?? d.agentRunner,
    controlRunner: readOptStr(raw, "controlRunner", "compute", rejections) ?? d.controlRunner,
    tokenBrokerRunner:
      readOptStr(raw, "tokenBrokerRunner", "compute", rejections) ?? d.tokenBrokerRunner,
    harnessRunners: readStringMap(
      raw.harnessRunners,
      d.harnessRunners,
      "compute.harnessRunners",
      rejections,
    ),
  };
}

export function parseWorkTrackingSeam(
  raw: unknown,
  rejections: Rejection[],
): ResolvedAutomationConfig["workTracking"] {
  const d = DEFAULT_AUTOMATION_CONFIG.workTracking;
  if (raw === undefined) return d;
  if (!isPlainObject(raw)) {
    rejections.push({
      path: "workTracking",
      message: "Expected object",
      code: "invalid-object",
    });
    return d;
  }
  const provider =
    readOptEnum(
      readOptStr(raw, "provider", "workTracking", rejections),
      WORK_TRACKING_PROVIDERS,
      "workTracking.provider",
      rejections,
    ) ?? d.provider;
  const statusField = readOptStr(raw, "statusField", "workTracking", rejections) ?? d.statusField;
  const project = readOptStr(raw, "project", "workTracking", rejections);
  return {
    provider,
    statusField,
    ...(project === undefined ? {} : { project }),
  };
}

export function parseTelemetrySeam(
  raw: unknown,
  rejections: Rejection[],
): ResolvedAutomationConfig["telemetry"] {
  const d = DEFAULT_AUTOMATION_CONFIG.telemetry;
  if (raw === undefined) return d;
  if (!isPlainObject(raw)) {
    rejections.push({
      path: "telemetry",
      message: "Expected object",
      code: "invalid-object",
    });
    return d;
  }
  return {
    otel: readOptBool(raw, "otel", "telemetry", rejections) ?? d.otel,
    stepSummary: readOptBool(raw, "stepSummary", "telemetry", rejections) ?? d.stepSummary,
    sink:
      readOptEnum(
        readOptStr(raw, "sink", "telemetry", rejections),
        TELEMETRY_SINKS,
        "telemetry.sink",
        rejections,
      ) ?? d.sink,
  };
}

function isStringArray(v: unknown): v is readonly string[] {
  return Array.isArray(v) && v.every((item) => typeof item === "string" && item.length > 0);
}

function parseRunChecksMap(
  raw: unknown,
  rejections: Rejection[],
): Readonly<Record<string, string | number | boolean | readonly string[]>> | undefined {
  if (raw === undefined) return undefined;
  if (!isPlainObject(raw)) {
    rejections.push({
      path: "checks.runChecks",
      message: "Expected object",
      code: "invalid-object",
    });
    return undefined;
  }
  const out: Record<string, string | number | boolean | readonly string[]> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (
      typeof v === "boolean" ||
      typeof v === "string" ||
      (typeof v === "number" && Number.isFinite(v))
    ) {
      out[k] = v;
    } else if (isStringArray(v)) {
      out[k] = Object.freeze([...v]);
    } else {
      rejections.push({
        path: `checks.runChecks.${k}`,
        message: "Expected boolean, string, finite number, or string array",
        code: "invalid-type",
      });
    }
  }
  return Object.freeze(out);
}

function parseStaticAnalysisObj(
  raw: unknown,
  rejections: Rejection[],
): Readonly<Record<string, unknown>> | undefined {
  if (raw === undefined) return undefined;
  if (!isPlainObject(raw)) {
    rejections.push({
      path: "checks.staticAnalysis",
      message: "Expected object",
      code: "invalid-object",
    });
    return undefined;
  }
  return Object.freeze({ ...raw });
}

function parseChecksTools(
  raw: Record<string, unknown>,
  defaults: ResolvedAutomationConfig["checks"]["tools"],
  rejections: Rejection[],
): ResolvedAutomationConfig["checks"]["tools"] {
  if (raw.tools === undefined) return defaults;
  if (Array.isArray(raw.tools))
    return readOptStrArr(raw, "tools", "checks", rejections) ?? defaults;
  if (!isPlainObject(raw.tools)) {
    rejections.push({
      path: "checks.tools",
      message: "Expected array or boolean map",
      code: "invalid-type",
    });
    return defaults;
  }
  const boolMap: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(raw.tools)) {
    if (typeof v === "boolean") boolMap[k] = v;
    else {
      rejections.push({
        path: `checks.tools.${k}`,
        message: "Expected boolean",
        code: "invalid-boolean",
      });
    }
  }
  return boolMap;
}

export function parseChecksSection(
  raw: unknown,
  rejections: Rejection[],
  strict = true,
): ResolvedAutomationConfig["checks"] {
  const d = DEFAULT_AUTOMATION_CONFIG.checks;
  if (raw === undefined) return d;
  if (!isPlainObject(raw)) {
    rejections.push({
      path: "checks",
      message: "Expected object",
      code: "invalid-object",
    });
    return d;
  }
  const languages = readOptStrArr(raw, "languages", "checks", rejections) ?? d.languages;
  const tools = parseChecksTools(raw, d.tools, rejections);
  const ratchets = parseRatchetsSection(raw.ratchets, d.ratchets, rejections, strict);
  const affectedTestCommand = readOptStr(raw, "affectedTestCommand", "checks", rejections);
  const runChecks = parseRunChecksMap(raw.runChecks, rejections);
  const staticAnalysis = parseStaticAnalysisObj(raw.staticAnalysis, rejections);
  const mutation =
    raw.mutation === undefined
      ? parseMutationCheckConfig(raw.mutationTesting, "checks.mutationTesting", rejections)
      : parseMutationCheckConfig(raw.mutation, "checks.mutation", rejections);
  const customChecks = parseCustomChecks(raw.customChecks, rejections);
  const statefulVerification = parseStatefulVerification(raw.statefulVerification, rejections);
  return {
    languages,
    tools,
    ...(affectedTestCommand === undefined ? {} : { affectedTestCommand }),
    ratchets,
    ...(runChecks === undefined ? {} : { runChecks }),
    ...(staticAnalysis === undefined ? {} : { staticAnalysis }),
    ...(mutation === undefined ? {} : { mutation }),
    ...(customChecks === undefined ? {} : { customChecks }),
    ...(statefulVerification === undefined ? {} : { statefulVerification }),
  };
}

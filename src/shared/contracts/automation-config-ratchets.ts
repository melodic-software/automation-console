/**
 * Parser for `checks.ratchets` configuration inside `automation.json`.
 * Zero Node builtins, zero I/O.
 */

import {
  expectObject,
  type RatchetEnforcementMode,
  type RatchetMode,
  type Rejection,
  type ResolvedAutomationConfig,
  readBoundedInt,
  readOptBool,
  readOptEnum,
  readOptInt,
  readOptStrArr,
} from "./automation-config-types.ts";

const RATCHET_ENFORCEMENT_MODES: readonly RatchetEnforcementMode[] = [
  "auto",
  "enforcing",
  "advisory",
];
const RATCHET_MODES: readonly RatchetMode[] = ["off", "warn", "error"];
const WORKFLOW_PATH_RE = /^\.github\/workflows\/[^/\\]+\.ya?ml$/u;
const KNOWN_RATCHET_KEYS = new Set([
  "mode",
  "maxInlineRunLines",
  "maxInlineScriptLines",
  "maxParams",
  "bidiUnicode",
  "bidiUnicodeExclude",
  "noDeepParentTraversal",
  "cantFailTests",
  "banEnvScripts",
  "maxIfOperators",
  "maxWorkflowInputs",
  "maxWorkflowInputsByFile",
  "maxActionInputs",
  "zeroWorkflowComments",
  "maxWorkflowLines",
  "requireJobTimeout",
  "requireShaPins",
  "requireShaPinsStrict",
  "banLegacyGithubJs",
  "contextBudgetsKb",
]);
const EXTRA_MODE_KEYS = [
  "banEnvScripts",
  "zeroWorkflowComments",
  "requireJobTimeout",
  "requireShaPins",
  "banLegacyGithubJs",
] as const;
const EXTRA_INT_LIMITS = [
  ["maxIfOperators", 50],
  ["maxWorkflowInputs", 50],
  ["maxActionInputs", 50],
  ["maxWorkflowLines", 2000],
] as const;

function parseRatchetModeVal(
  raw: Readonly<Record<string, unknown>>,
  key: string,
  fallback: RatchetMode,
  rejections: Rejection[],
): RatchetMode {
  const v = raw[key];
  if (v === undefined) return fallback;
  if (typeof v === "boolean") return v ? "error" : "off";
  if (typeof v === "string") {
    return readOptEnum(v, RATCHET_MODES, `checks.ratchets.${key}`, rejections) ?? fallback;
  }
  rejections.push({
    path: `checks.ratchets.${key}`,
    message: "Invalid ratchet mode",
    code: "invalid-enum",
  });
  return fallback;
}

function parseContextBudgetsKb(
  raw: unknown,
  fallback: Readonly<Record<string, number>>,
  rejections: Rejection[],
): Readonly<Record<string, number>> {
  if (raw === undefined) return fallback;
  if (!expectObject(raw, "checks.ratchets.contextBudgetsKb", rejections)) return fallback;
  const parsed: Record<string, number> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (
      key.trim() !== "" &&
      typeof value === "number" &&
      Number.isInteger(value) &&
      value >= 1 &&
      value <= 512
    ) {
      parsed[key] = value;
    } else {
      rejections.push({
        path: `checks.ratchets.contextBudgetsKb.${key}`,
        message: "Expected integer in [1, 512]",
        code: "invalid-integer",
      });
    }
  }
  return parsed;
}

function parseMaxWorkflowInputsByFile(
  raw: unknown,
  rejections: Rejection[],
): Readonly<Record<string, number>> | undefined {
  if (raw === undefined) return undefined;
  if (!expectObject(raw, "checks.ratchets.maxWorkflowInputsByFile", rejections)) return undefined;
  const parsed: Record<string, number> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!WORKFLOW_PATH_RE.test(key)) {
      rejections.push({
        path: `checks.ratchets.maxWorkflowInputsByFile.${key}`,
        message: "Expected repo-relative workflow path under .github/workflows/",
        code: "invalid-path",
      });
      continue;
    }
    if (typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 50) {
      parsed[key] = value;
    } else {
      rejections.push({
        path: `checks.ratchets.maxWorkflowInputsByFile.${key}`,
        message: "Expected integer in [1, 50]",
        code: "invalid-integer",
      });
    }
  }
  return parsed;
}

function rejectUnknownRatchetKeys(
  raw: Readonly<Record<string, unknown>>,
  rejections: Rejection[],
): void {
  for (const k of Object.keys(raw)) {
    if (KNOWN_RATCHET_KEYS.has(k)) continue;
    rejections.push({
      path: `checks.ratchets.${k}`,
      message: `Unknown ratchet key "${k}"`,
      code: "unknown-ratchet-key",
    });
  }
}

function parseEnforcementMode(
  raw: unknown,
  rejections: Rejection[],
): RatchetEnforcementMode | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw === "string") {
    return readOptEnum(raw, RATCHET_ENFORCEMENT_MODES, "checks.ratchets.mode", rejections);
  }
  rejections.push({
    path: "checks.ratchets.mode",
    message: 'Expected "auto", "enforcing", or "advisory"',
    code: "invalid-enum",
  });
  return undefined;
}

function parseExtraInts(
  raw: Readonly<Record<string, unknown>>,
  rejections: Rejection[],
): Partial<Record<(typeof EXTRA_INT_LIMITS)[number][0], number>> {
  const parsed: Partial<Record<(typeof EXTRA_INT_LIMITS)[number][0], number>> = {};
  for (const [k, max] of EXTRA_INT_LIMITS) {
    const val = readBoundedInt(raw, k, "checks.ratchets", rejections, { min: 0, max });
    if (val !== undefined) parsed[k] = val;
  }
  return parsed;
}

export function parseRatchetsSection(
  raw: unknown,
  fallback: ResolvedAutomationConfig["checks"]["ratchets"],
  rejections: Rejection[],
  strict = true,
): ResolvedAutomationConfig["checks"]["ratchets"] {
  if (raw === undefined) return fallback;
  if (!expectObject(raw, "checks.ratchets", rejections)) return fallback;
  if (strict) rejectUnknownRatchetKeys(raw, rejections);
  const mode = parseEnforcementMode(raw.mode, rejections);
  const extraModes: Partial<Record<(typeof EXTRA_MODE_KEYS)[number], RatchetMode>> = {};
  for (const k of EXTRA_MODE_KEYS) {
    if (raw[k] !== undefined) {
      extraModes[k] = parseRatchetModeVal(raw, k, "error", rejections);
    }
  }
  const maxWorkflowInputsByFile = parseMaxWorkflowInputsByFile(
    raw.maxWorkflowInputsByFile,
    rejections,
  );
  const extraInts = parseExtraInts(raw, rejections);
  const requireShaPinsStrict = readOptBool(
    raw,
    "requireShaPinsStrict",
    "checks.ratchets",
    rejections,
  );
  return {
    ...(mode === undefined ? {} : { mode }),
    maxInlineRunLines:
      readOptInt(raw, "maxInlineRunLines", "checks.ratchets", rejections, 1) ??
      fallback.maxInlineRunLines,
    maxInlineScriptLines:
      readOptInt(raw, "maxInlineScriptLines", "checks.ratchets", rejections, 1) ??
      fallback.maxInlineScriptLines,
    maxParams: readOptInt(raw, "maxParams", "checks.ratchets", rejections, 1) ?? fallback.maxParams,
    bidiUnicode: parseRatchetModeVal(raw, "bidiUnicode", fallback.bidiUnicode, rejections),
    bidiUnicodeExclude:
      readOptStrArr(raw, "bidiUnicodeExclude", "checks.ratchets", rejections) ??
      fallback.bidiUnicodeExclude,
    noDeepParentTraversal: parseRatchetModeVal(
      raw,
      "noDeepParentTraversal",
      fallback.noDeepParentTraversal,
      rejections,
    ),
    cantFailTests: parseRatchetModeVal(raw, "cantFailTests", fallback.cantFailTests, rejections),
    ...extraModes,
    ...(requireShaPinsStrict === undefined ? {} : { requireShaPinsStrict }),
    ...extraInts,
    ...(maxWorkflowInputsByFile === undefined ? {} : { maxWorkflowInputsByFile }),
    contextBudgetsKb: parseContextBudgetsKb(
      raw.contextBudgetsKb,
      fallback.contextBudgetsKb,
      rejections,
    ),
  };
}

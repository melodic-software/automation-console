/**
 * Parser for `checks.ratchets` configuration inside `automation.json`.
 * Zero Node builtins, zero I/O.
 */

import {
  isPlainObject,
  type RatchetEnforcementMode,
  type RatchetMode,
  type Rejection,
  type ResolvedAutomationConfig,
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

function parseRatchetModeVal(
  raw: Readonly<Record<string, unknown>>,
  key: string,
  fallback: RatchetMode,
  rejections: Rejection[],
): RatchetMode {
  if (!(key in raw) || raw[key] === undefined) return fallback;
  const v = raw[key];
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
  if (!isPlainObject(raw)) {
    rejections.push({
      path: "checks.ratchets.contextBudgetsKb",
      message: "Expected object",
      code: "invalid-object",
    });
    return fallback;
  }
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
  if (!isPlainObject(raw)) {
    rejections.push({
      path: "checks.ratchets.maxWorkflowInputsByFile",
      message: "Expected object",
      code: "invalid-object",
    });
    return undefined;
  }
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

export function parseRatchetsSection(
  raw: unknown,
  fallback: ResolvedAutomationConfig["checks"]["ratchets"],
  rejections: Rejection[],
  strict = true,
): ResolvedAutomationConfig["checks"]["ratchets"] {
  if (raw === undefined) return fallback;
  if (!isPlainObject(raw)) {
    rejections.push({
      path: "checks.ratchets",
      message: "Expected object",
      code: "invalid-object",
    });
    return fallback;
  }
  if (strict) {
    for (const k of Object.keys(raw)) {
      if (!KNOWN_RATCHET_KEYS.has(k)) {
        rejections.push({
          path: `checks.ratchets.${k}`,
          message: `Unknown ratchet key "${k}"`,
          code: "unknown-ratchet-key",
        });
      }
    }
  }
  let mode: RatchetEnforcementMode | undefined;
  if (raw.mode !== undefined) {
    if (typeof raw.mode === "string") {
      mode = readOptEnum(raw.mode, RATCHET_ENFORCEMENT_MODES, "checks.ratchets.mode", rejections);
    } else {
      rejections.push({
        path: "checks.ratchets.mode",
        message: 'Expected "auto", "enforcing", or "advisory"',
        code: "invalid-enum",
      });
    }
  }
  const extraModes: Partial<
    Record<
      | "banEnvScripts"
      | "zeroWorkflowComments"
      | "requireJobTimeout"
      | "requireShaPins"
      | "banLegacyGithubJs",
      RatchetMode
    >
  > = {};
  for (const k of [
    "banEnvScripts",
    "zeroWorkflowComments",
    "requireJobTimeout",
    "requireShaPins",
    "banLegacyGithubJs",
  ] as const) {
    if (raw[k] !== undefined) {
      extraModes[k] = parseRatchetModeVal(raw, k, "error", rejections);
    }
  }
  const maxWorkflowInputsByFile = parseMaxWorkflowInputsByFile(
    raw.maxWorkflowInputsByFile,
    rejections,
  );
  const extraInts: Partial<
    Record<"maxIfOperators" | "maxWorkflowInputs" | "maxActionInputs" | "maxWorkflowLines", number>
  > = {};
  for (const [k, max] of [
    ["maxIfOperators", 50],
    ["maxWorkflowInputs", 50],
    ["maxActionInputs", 50],
    ["maxWorkflowLines", 2000],
  ] as const) {
    const val = readOptInt(raw, k, "checks.ratchets", rejections, 0);
    if (val !== undefined) {
      if (val > max) {
        rejections.push({
          path: `checks.ratchets.${k}`,
          message: `Expected integer <= ${max}`,
          code: "invalid-integer",
        });
      } else {
        extraInts[k] = val;
      }
    }
  }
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

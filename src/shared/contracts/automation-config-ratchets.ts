/**
 * Parser for `checks.ratchets` configuration inside `automation.json`.
 * Zero Node builtins, zero I/O.
 */

import {
  isPlainObject,
  type RatchetMode,
  type Rejection,
  type ResolvedAutomationConfig,
  readOptEnum,
  readOptInt,
  readOptStrArr,
} from "./automation-config-types.ts";

const RATCHET_MODES: readonly RatchetMode[] = ["off", "warn", "error"];
const KNOWN_RATCHET_KEYS = new Set([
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
  "maxActionInputs",
  "zeroWorkflowComments",
  "maxWorkflowLines",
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
    return (
      readOptEnum(v, RATCHET_MODES, `checks.ratchets.${key}`, rejections) ??
      fallback
    );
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

export function parseRatchetsSection(
  raw: unknown,
  fallback: ResolvedAutomationConfig["checks"]["ratchets"],
  rejections: Rejection[],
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
  for (const k of Object.keys(raw)) {
    if (!KNOWN_RATCHET_KEYS.has(k)) {
      rejections.push({
        path: `checks.ratchets.${k}`,
        message: `Unknown ratchet key "${k}"`,
        code: "unknown-ratchet-key",
      });
    }
  }
  const extraModes: Partial<
    Record<"banEnvScripts" | "zeroWorkflowComments", RatchetMode>
  > = {};
  for (const k of ["banEnvScripts", "zeroWorkflowComments"] as const) {
    if (raw[k] !== undefined) {
      extraModes[k] = parseRatchetModeVal(raw, k, "error", rejections);
    }
  }
  const extraInts: Partial<
    Record<
      | "maxIfOperators"
      | "maxWorkflowInputs"
      | "maxActionInputs"
      | "maxWorkflowLines",
      number
    >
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
  return {
    maxInlineRunLines:
      readOptInt(raw, "maxInlineRunLines", "checks.ratchets", rejections, 1) ??
      fallback.maxInlineRunLines,
    maxInlineScriptLines:
      readOptInt(
        raw,
        "maxInlineScriptLines",
        "checks.ratchets",
        rejections,
        1,
      ) ?? fallback.maxInlineScriptLines,
    maxParams:
      readOptInt(raw, "maxParams", "checks.ratchets", rejections, 1) ??
      fallback.maxParams,
    bidiUnicode: parseRatchetModeVal(
      raw,
      "bidiUnicode",
      fallback.bidiUnicode,
      rejections,
    ),
    bidiUnicodeExclude:
      readOptStrArr(raw, "bidiUnicodeExclude", "checks.ratchets", rejections) ??
      fallback.bidiUnicodeExclude,
    noDeepParentTraversal: parseRatchetModeVal(
      raw,
      "noDeepParentTraversal",
      fallback.noDeepParentTraversal,
      rejections,
    ),
    cantFailTests: parseRatchetModeVal(
      raw,
      "cantFailTests",
      fallback.cantFailTests,
      rejections,
    ),
    ...extraModes,
    ...extraInts,
    contextBudgetsKb: parseContextBudgetsKb(
      raw.contextBudgetsKb,
      fallback.contextBudgetsKb,
      rejections,
    ),
  };
}

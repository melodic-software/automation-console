import { normalizeHarnessProblemList } from "./harness-problems.ts";
import { asObj } from "./telemetry-schema-records.ts";

export type OtlpAttrValue = string | number | boolean | readonly string[];

const PLACEHOLDER_TOKENS = new Set(["unknown", "redacted", "none", "n/a", "run-unknown"]);

function readOtlpScalarValue(raw: unknown): string | number | boolean | undefined {
  const val = asObj(raw);
  if (!val) return undefined;
  if (typeof val.stringValue === "string") return val.stringValue;
  if (typeof val.intValue === "number" || typeof val.intValue === "string") return val.intValue;
  if (typeof val.doubleValue === "number" || typeof val.doubleValue === "string") {
    return val.doubleValue;
  }
  return typeof val.boolValue === "boolean" ? val.boolValue : undefined;
}

function readOtlpArrayValue(raw: unknown): readonly string[] | undefined {
  const values = asObj(raw)?.values;
  if (!Array.isArray(values)) return undefined;
  const out: string[] = [];
  for (const item of values) {
    const scalar = readOtlpScalarValue(item);
    if (scalar !== undefined) out.push(String(scalar));
  }
  return Object.freeze(out);
}

function readOtlpAttrValue(raw: unknown): OtlpAttrValue | undefined {
  const val = asObj(raw);
  if (!val) return undefined;
  const scalar = readOtlpScalarValue(val);
  if (scalar !== undefined) return scalar;
  return readOtlpArrayValue(val.arrayValue);
}

export const OTLP_STATUS_ATTR_KEYS = Object.freeze([
  "cicd.pipeline.task.run.result",
  "automation.status",
] as const);

export function readOtlpAttrMap(attrs: unknown): Map<string, OtlpAttrValue> {
  const out = new Map<string, OtlpAttrValue>();
  if (!Array.isArray(attrs)) return out;
  for (const entry of attrs) {
    const rec = asObj(entry);
    if (!rec || typeof rec.key !== "string" || rec.key === "") continue;
    const value = readOtlpAttrValue(rec.value);
    if (value !== undefined) out.set(rec.key, value);
  }
  return out;
}

export function isPlaceholderToken(value: string): boolean {
  return PLACEHOLDER_TOKENS.has(value.toLowerCase());
}

export function readAttrStr(
  map: ReadonlyMap<string, OtlpAttrValue>,
  ...keys: string[]
): string | undefined {
  for (const key of keys) {
    const val = map.get(key);
    if (val === undefined || Array.isArray(val)) continue;
    const text = String(val).trim();
    if (text !== "") return text;
  }
  return undefined;
}

export function readNonPlaceholderStr(
  map: ReadonlyMap<string, OtlpAttrValue>,
  ...keys: string[]
): string | undefined {
  for (const key of keys) {
    const val = readAttrStr(map, key);
    if (val !== undefined && !isPlaceholderToken(val)) return val;
  }
  return undefined;
}

export function readAttrNonNegNum(
  map: ReadonlyMap<string, OtlpAttrValue>,
  ...keys: string[]
): number | undefined {
  for (const key of keys) {
    const val = map.get(key);
    if (typeof val === "number" && Number.isFinite(val) && val >= 0) return val;
    if (typeof val === "string") {
      const trimmed = val.trim();
      if (trimmed !== "") {
        const parsed = Number(trimmed);
        if (Number.isFinite(parsed) && parsed >= 0) return parsed;
      }
    }
  }
  return undefined;
}

export function readAttrPositiveInt(
  map: ReadonlyMap<string, OtlpAttrValue>,
  ...keys: string[]
): number | undefined {
  const num = readAttrNonNegNum(map, ...keys);
  return num !== undefined && num >= 1 ? Math.floor(num) : undefined;
}

export function readAttrBool(
  map: ReadonlyMap<string, OtlpAttrValue>,
  ...keys: string[]
): boolean | undefined {
  for (const key of keys) {
    const val = map.get(key);
    if (typeof val === "boolean") return val;
    if (typeof val === "string") {
      const lower = val.trim().toLowerCase();
      if (lower === "true") return true;
      if (lower === "false") return false;
    }
  }
  return undefined;
}

function parseStringHarnessProblems(raw: string): {
  readonly entries?: readonly string[] | undefined;
  readonly numericCount?: number | undefined;
} {
  const trimmed = raw.trim();
  if (!trimmed) return {};
  if (/^\d+$/u.test(trimmed)) {
    const parsed = Number(trimmed);
    return Number.isSafeInteger(parsed) ? { numericCount: parsed } : {};
  }
  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (Array.isArray(parsed)) return { entries: normalizeHarnessProblemList(parsed) };
    } catch {}
  }
  return { entries: normalizeHarnessProblemList([trimmed]) };
}

export function extractSpanHarnessProblems(attrs: ReadonlyMap<string, OtlpAttrValue>): {
  readonly harnessProblems?: readonly string[] | undefined;
  readonly harnessProblemsCount?: number | undefined;
} {
  const raw = attrs.get("automation.harness_problems");
  const explicit = readAttrNonNegNum(attrs, "automation.harness_problems_count");
  const explicitCount =
    explicit !== undefined && Number.isSafeInteger(explicit) ? explicit : undefined;
  let entries: readonly string[] | undefined;
  let numericRaw: number | undefined;
  if (Array.isArray(raw)) {
    entries = normalizeHarnessProblemList(raw);
  } else if (typeof raw === "string") {
    const parsed = parseStringHarnessProblems(raw);
    entries = parsed.entries;
    numericRaw = parsed.numericCount;
  } else if (typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0) {
    numericRaw = raw;
  }
  if (entries === undefined && explicitCount === undefined && numericRaw === undefined) return {};
  return {
    harnessProblems: entries,
    harnessProblemsCount: Math.max(entries?.length ?? 0, explicitCount ?? 0, numericRaw ?? 0),
  };
}

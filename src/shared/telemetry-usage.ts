/**
 * Pure usage-token and compact-record helpers for telemetry schema normalization.
 * Zero Node builtins, zero I/O.
 */

export function asObj(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function readNonNegNum(...values: unknown[]): number | undefined {
  for (const val of values) {
    if (typeof val === "number" && Number.isFinite(val) && val >= 0) return val;
  }
  return undefined;
}

export function readTrimmedStr(...values: unknown[]): string | undefined {
  for (const val of values) {
    if (typeof val === "string" && val.trim() !== "") return val.trim();
  }
  return undefined;
}

export function buildCompactRecord(fields: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}

export function freezeCompactRecord(fields: Record<string, unknown>): Record<string, unknown> {
  return Object.freeze(buildCompactRecord(fields));
}

function readFirstNonNegKey(
  obj: Record<string, unknown> | null,
  keys: readonly string[],
): number | undefined {
  if (!obj) return undefined;
  for (const key of keys) {
    const val = readNonNegNum(obj[key]);
    if (val !== undefined) return val;
  }
  return undefined;
}

function pickUsageField(
  usageObjects: readonly (Record<string, unknown> | null)[],
  flatSource: Record<string, unknown> | null,
  nestedKeys: readonly string[],
): number | undefined {
  for (const src of usageObjects) {
    const val = readFirstNonNegKey(src, nestedKeys);
    if (val !== undefined) return val;
  }
  return readFirstNonNegKey(flatSource, nestedKeys.slice(1));
}

export function readUsageFromSources(
  usageObjects: readonly (Record<string, unknown> | null)[],
  flatSource: Record<string, unknown> | null = null,
  requireNumeric = false,
): Record<string, number> | undefined {
  const input = pickUsageField(usageObjects, flatSource, ["input", "inputTokens", "input_tokens"]);
  const output = pickUsageField(usageObjects, flatSource, [
    "output",
    "outputTokens",
    "output_tokens",
  ]);
  const cacheRead = pickUsageField(usageObjects, flatSource, [
    "cacheRead",
    "cacheReadTokens",
    "cache_read_input_tokens",
  ]);
  const cacheCreation = pickUsageField(usageObjects, flatSource, [
    "cacheCreation",
    "cacheCreationTokens",
    "cacheWriteTokens",
    "cache_creation_input_tokens",
  ]);
  const reasoning = pickUsageField(usageObjects, flatSource, [
    "reasoning",
    "reasoningTokens",
    "reasoning_tokens",
  ]);
  const hasNumeric =
    input !== undefined ||
    output !== undefined ||
    cacheRead !== undefined ||
    cacheCreation !== undefined ||
    reasoning !== undefined;
  if (!hasNumeric && (requireNumeric || usageObjects.every((s) => s === null))) return undefined;
  return freezeCompactRecord({
    input: input ?? 0,
    output: output ?? 0,
    cacheRead: cacheRead ?? 0,
    cacheCreation,
    reasoning,
  }) as Record<string, number>;
}

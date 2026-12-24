import { compactObject, isPlainObject } from "./guards.ts";

export const REPO_SLUG_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u;

export function asObj(value: unknown): Record<string, unknown> | null {
  return isPlainObject(value) ? value : null;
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

export function readEventRepository(ev: Record<string, unknown>): string | undefined {
  const repository = readTrimmedStr(ev.repository);
  const repo = readTrimmedStr(ev.repo);
  if (repository?.toLowerCase() === "unknown") {
    return repo !== undefined && REPO_SLUG_PATTERN.test(repo) ? repo : undefined;
  }
  const name = repository ?? repo;
  return name?.toLowerCase() === "unknown" ? undefined : name;
}

export function readRepositoryLabel(ev: Record<string, unknown>): string | undefined {
  return readEventRepository(ev) ?? readTrimmedStr(ev.repository, ev.repo);
}

export function freezeCompactRecord(fields: Record<string, unknown>): Record<string, unknown> {
  return Object.freeze(compactObject(fields));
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
  const input = pickUsageField(usageObjects, flatSource, [
    "input",
    "inputTokens",
    "input_tokens",
    "gen_ai.usage.input_tokens",
  ]);
  const output = pickUsageField(usageObjects, flatSource, [
    "output",
    "outputTokens",
    "output_tokens",
    "gen_ai.usage.output_tokens",
  ]);
  const cacheRead = pickUsageField(usageObjects, flatSource, [
    "cacheRead",
    "cacheReadTokens",
    "gen_ai.usage.cache_read.input_tokens",
    "cache_read_input_tokens",
    "gen_ai.usage.cache_read_input_tokens",
  ]);
  const cacheCreation = pickUsageField(usageObjects, flatSource, [
    "cacheCreation",
    "cacheCreationTokens",
    "cacheWriteTokens",
    "gen_ai.usage.cache_write.input_tokens",
    "gen_ai.usage.cache_creation.input_tokens",
    "cache_creation_input_tokens",
    "gen_ai.usage.cache_creation_input_tokens",
  ]);
  const reasoning = pickUsageField(usageObjects, flatSource, [
    "reasoning",
    "reasoningTokens",
    "reasoning_tokens",
    "gen_ai.usage.reasoning_tokens",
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

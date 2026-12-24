export type DefinedProps<T> = { [K in keyof T]?: Exclude<T[K], undefined> };

export function compactObject<T extends Record<string, unknown>>(source: T): DefinedProps<T> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if (value !== undefined) out[key] = value;
  }
  return out as DefinedProps<T>;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function ownValue<T>(table: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

export function optionalNumber(value: unknown): number | undefined {
  return typeof value === "number" ? value : undefined;
}

export function optionalCount(value: unknown): number | undefined {
  const count = optionalNumber(value);
  return count !== undefined && Number.isSafeInteger(count) && count >= 0 ? count : undefined;
}

export function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (value[end - 1] === "/") end -= 1;
  return value.slice(0, end);
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function parseBoundedInt(
  raw: string | undefined,
  name: string,
  bounds: { readonly min: number; readonly max?: number },
): number | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  const rangeLabel =
    bounds.max === undefined
      ? bounds.min === 1
        ? "a positive integer"
        : `a whole number >= ${bounds.min}`
      : `an integer between ${bounds.min} and ${bounds.max}`;
  if (!/^\d+$/u.test(trimmed)) {
    throw new RangeError(`${name} must be ${rangeLabel} (got "${raw}")`);
  }
  const value = Number(trimmed);
  if (
    !Number.isSafeInteger(value) ||
    value < bounds.min ||
    (bounds.max !== undefined && value > bounds.max)
  ) {
    throw new RangeError(`${name} must be ${rangeLabel} (got "${raw}")`);
  }
  return value;
}

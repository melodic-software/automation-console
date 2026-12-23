/**
 * Shared pure zero-I/O type guards and bounded integer parsers.
 */

export type DefinedProps<T> = { [K in keyof T]?: Exclude<T[K], undefined> };

/** Return a shallow copy omitting keys whose value is `undefined`. */
export function compactObject<T extends Record<string, unknown>>(source: T): DefinedProps<T> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if (value !== undefined) out[key] = value;
  }
  return out as DefinedProps<T>;
}

/** Return `true` when `value` is a non-null, non-array plain object record. */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Return the message of an `Error`, or the string form of any other thrown value. */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Parse a decimal integer string within optional `[min, max]` bounds, throwing `RangeError` on invalid input.
 */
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

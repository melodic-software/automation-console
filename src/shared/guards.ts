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

export function escapeRegexLiteral(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export type JsonParseResult =
  { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly error: unknown };

export function tryParseJson(text: string): JsonParseResult {
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch (error) {
    return { ok: false, error };
  }
}

export function parseJsonFileText(file: string, text: string): unknown {
  const parsed = tryParseJson(text);
  if (!parsed.ok) throw new Error(describeBrokenJsonWithoutSource(file, parsed.error));
  return parsed.value;
}

export function describeUnreadableFile(file: string, option: string, error: unknown): string {
  return `Cannot read ${file}: ${errorMessage(error)}. Fix: pass ${option} the path of an existing file, not a folder, that this user can read; a relative path starts at the current folder. Not a fix: an empty file at that path, or running the console as root`;
}

export function describeEmptyPath(option: string): string {
  return `The path given to ${option} must not be empty. Fix: pass ${option} the path of an existing file, or leave the option out; a common cause is a shell variable that is not set. Not a fix: the path of an empty file`;
}

export function describeBrokenJsonWithoutSource(file: string, error: unknown): string {
  const position = /\((line \d+ column \d+)\)$/u.exec(errorMessage(error))?.[1];
  const place = position ? ` at ${position}` : "";
  return `${file} is not valid JSON${place}. Fix: correct the syntax; common causes are text without double quotes, a trailing comma, a comment and an invisible byte order mark (save the file as UTF-8 without BOM). Not a fix: deleting the file`;
}

export function describeBrokenGhOutput(command: string): string {
  return `the output of ${command} is not valid JSON. Fix: unset GH_FORCE_TTY and CLICOLOR_FORCE, set GH_HOST to a GitHub server, and remove any proxy or sign-in page that answers in its place. Not a fix: sending the same request again`;
}

export function describeUnreadableCache(file: string, error: unknown): string {
  return error instanceof SyntaxError
    ? `${file} is not valid JSON, so the cache starts empty. Fix: delete the file; the console writes a new one. Not a fix: pointing XDG_STATE_HOME at another folder`
    : errorMessage(error);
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

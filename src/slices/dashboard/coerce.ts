import { isPlainObject } from "../../shared/guards.ts";
import { toFiniteNumber, toNullableFiniteNumber } from "./formatters.ts";

export function asRecord(value: unknown): Record<string, unknown> {
  return isPlainObject(value) ? value : {};
}

export function toStr(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

export function isExplicitTrue(value: unknown): boolean {
  return typeof value === "boolean" && value;
}

export function optTrimmed(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
}

export function toStrArray(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return Object.freeze([]);
  return Object.freeze(
    value
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim())
      .filter((item) => item.length > 0),
  );
}

export function nonNegInt(value: unknown): number {
  return Math.max(0, Math.round(toFiniteNumber(value)));
}

export function nonNegNum(value: unknown): number {
  return Math.max(0, toFiniteNumber(value));
}

export function optNonNegNum(value: unknown): number | null {
  const num = toNullableFiniteNumber(value);
  return num !== null && num >= 0 ? num : null;
}

export function collectRecords<T extends object>(
  raw: unknown,
  parse: (record: Record<string, unknown>) => T | null,
  compare?: (a: T, b: T) => number,
): readonly T[] {
  const out: T[] = [];
  for (const entry of Array.isArray(raw) ? raw : []) {
    const parsed = parse(asRecord(entry));
    if (parsed) out.push(Object.freeze(parsed));
  }
  if (compare) out.sort(compare);
  return Object.freeze(out);
}

export function collectByKey<T>(
  raw: unknown,
  cleanKey: (key: string) => string | null,
  parse: (value: unknown) => T | null,
  compare: (a: readonly [string, T], b: readonly [string, T]) => number = ([a], [b]) =>
    a.localeCompare(b),
): Readonly<Record<string, T>> {
  const out: [string, T][] = [];
  for (const [rawKey, value] of Object.entries(asRecord(raw))) {
    const key = cleanKey(rawKey);
    const parsed = key ? parse(value) : null;
    if (key && parsed !== null) out.push([key, Object.freeze(parsed)]);
  }
  return Object.freeze(Object.fromEntries(out.sort(compare)));
}

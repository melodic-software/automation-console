/**
 * Shared coercion helpers for the dashboard sanitizers. Zero I/O.
 */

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

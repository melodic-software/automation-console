import {
  HARNESS_PROBLEM_CATEGORIES,
  type HarnessProblemCategory as SharedHarnessProblemCategory,
} from "#automation-config/kernel";

import { compactObject } from "./guards.ts";
import { scrubSecretText } from "./secret-text.ts";
import { asObj } from "./telemetry-usage.ts";

export const MAX_HARNESS_PROBLEMS = 10;
const MAX_HARNESS_PROBLEM_LENGTH = 300;
const MAX_TOOL_LENGTH = 80;

const LOCAL_REPORTER_CATEGORIES = [
  "tool-missing",
  "network-sandbox",
  "auth-credential",
  "silent-failure",
  "checkout-drift",
] as const;
type HarnessProblemCategory =
  SharedHarnessProblemCategory | (typeof LOCAL_REPORTER_CATEGORIES)[number];

export const HARNESS_PROBLEM_CATEGORY_SET: ReadonlySet<string> = new Set([
  ...HARNESS_PROBLEM_CATEGORIES,
  ...LOCAL_REPORTER_CATEGORIES,
]);

export interface StructuredHarnessProblem {
  readonly schemaVersion?: 1 | undefined;
  readonly category: HarnessProblemCategory;
  readonly tool?: string | undefined;
  readonly silentFailure?: boolean | undefined;
  readonly summary: string;
  readonly runId?: string | undefined;
  readonly stage?: string | undefined;
  readonly recordedAt?: string | undefined;
  readonly repository?: string | undefined;
  readonly source?: string | undefined;
}

export function trimBoundedText(raw: unknown, maxLen: number): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  return trimmed.length > maxLen ? trimmed.slice(0, maxLen) : trimmed;
}

function scrubAndBoundText(raw: unknown, maxLen: number): string | undefined {
  if (typeof raw !== "string") return undefined;
  const scrubbed = scrubSecretText(raw).trim();
  if (!scrubbed) return undefined;
  return scrubbed.length > maxLen ? scrubbed.slice(0, maxLen) : scrubbed;
}

function readOptionalId(raw: unknown): string | undefined {
  if (typeof raw === "number" && Number.isFinite(raw)) return String(Math.trunc(raw));
  return scrubAndBoundText(raw, 128);
}

function readOptionalBoolField(a: unknown, b: unknown): boolean | undefined {
  if (typeof a === "boolean") return a;
  return typeof b === "boolean" ? b : undefined;
}

function resolveCategory(raw: unknown): HarnessProblemCategory {
  const norm = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return HARNESS_PROBLEM_CATEGORY_SET.has(norm) ? (norm as HarnessProblemCategory) : "other";
}

export function normalizeStructuredHarnessProblem(raw: unknown): StructuredHarnessProblem | null {
  const obj = asObj(raw);
  if (!obj) return null;
  const summary = scrubAndBoundText(obj.summary, MAX_HARNESS_PROBLEM_LENGTH);
  if (!summary) return null;
  return Object.freeze({
    category: resolveCategory(obj.category),
    summary,
    ...compactObject({
      schemaVersion: obj.schemaVersion === 1 ? (1 as const) : undefined,
      tool: scrubAndBoundText(obj.tool, MAX_TOOL_LENGTH),
      silentFailure: readOptionalBoolField(obj.silentFailure, obj.silent_failure),
      runId: readOptionalId(obj.runId ?? obj.run_id),
      stage: scrubAndBoundText(obj.stage, 120),
      recordedAt: scrubAndBoundText(obj.recordedAt ?? obj.recorded_at, 64),
      repository: scrubAndBoundText(obj.repository ?? obj.repo, 200),
    }),
  });
}

export function formatStructuredHarnessProblem(problem: StructuredHarnessProblem): string {
  const prefix = problem.tool ? `[${problem.category}/${problem.tool}]` : `[${problem.category}]`;
  const suffix = problem.silentFailure ? " (silent failure)" : "";
  const text = `${prefix} ${problem.summary}${suffix}`;
  return text.length > MAX_HARNESS_PROBLEM_LENGTH
    ? text.slice(0, MAX_HARNESS_PROBLEM_LENGTH)
    : text;
}

export function normalizeStructuredHarnessProblemList(
  raw: unknown,
): readonly StructuredHarnessProblem[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: StructuredHarnessProblem[] = [];
  for (const item of raw) {
    const structured = normalizeStructuredHarnessProblem(item);
    if (!structured) continue;
    out.push(structured);
    if (out.length >= MAX_HARNESS_PROBLEMS) break;
  }
  return out.length > 0 ? Object.freeze(out) : undefined;
}

export function normalizeHarnessProblemList(raw: unknown): readonly string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const cleaned: string[] = [];
  for (const item of raw) {
    if (typeof item === "string") {
      const trimmed = scrubAndBoundText(item, MAX_HARNESS_PROBLEM_LENGTH);
      if (trimmed) cleaned.push(trimmed);
    } else {
      const structured = normalizeStructuredHarnessProblem(item);
      if (structured) cleaned.push(formatStructuredHarnessProblem(structured));
    }
    if (cleaned.length >= MAX_HARNESS_PROBLEMS) break;
  }
  return Object.freeze(cleaned);
}

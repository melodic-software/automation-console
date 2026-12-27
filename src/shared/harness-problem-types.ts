import { compactObject } from "./guards.ts";
import { asObj } from "./telemetry-usage.ts";

export const MAX_HARNESS_PROBLEMS = 10;
const MAX_HARNESS_PROBLEM_LENGTH = 300;
const MAX_TOOL_LENGTH = 80;

export const HARNESS_PROBLEM_CATEGORIES = Object.freeze([
  "tool-missing",
  "network-sandbox",
  "auth-credential",
  "silent-failure",
  "checkout-drift",
  "timeout",
  "other",
] as const);

type HarnessProblemCategory = (typeof HARNESS_PROBLEM_CATEGORIES)[number];

const HARNESS_PROBLEM_CATEGORY_SET: ReadonlySet<string> = new Set(HARNESS_PROBLEM_CATEGORIES);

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

function readOptionalId(raw: unknown): string | undefined {
  if (typeof raw === "number" && Number.isFinite(raw)) return String(Math.trunc(raw));
  return trimBoundedText(raw, 128);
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
  const summary = trimBoundedText(obj.summary, MAX_HARNESS_PROBLEM_LENGTH);
  if (!summary) return null;
  return Object.freeze({
    category: resolveCategory(obj.category),
    summary,
    ...compactObject({
      schemaVersion: obj.schemaVersion === 1 ? (1 as const) : undefined,
      tool: trimBoundedText(obj.tool, MAX_TOOL_LENGTH),
      silentFailure: readOptionalBoolField(obj.silentFailure, obj.silent_failure),
      runId: readOptionalId(obj.runId ?? obj.run_id),
      stage: trimBoundedText(obj.stage, 120),
      recordedAt: trimBoundedText(obj.recordedAt ?? obj.recorded_at, 64),
      repository: trimBoundedText(obj.repository ?? obj.repo, 200),
      source: trimBoundedText(obj.source, 64),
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
      const trimmed = trimBoundedText(item, MAX_HARNESS_PROBLEM_LENGTH);
      if (trimmed) cleaned.push(trimmed);
    } else {
      const structured = normalizeStructuredHarnessProblem(item);
      if (structured) cleaned.push(formatStructuredHarnessProblem(structured));
    }
    if (cleaned.length >= MAX_HARNESS_PROBLEMS) break;
  }
  return Object.freeze(cleaned);
}

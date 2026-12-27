import type { DiscloseLimitsConfig } from "./contracts/telemetry-types.ts";
import { compactObject, optionalCount, tryParseJson } from "./guards.ts";
import {
  formatStructuredHarnessProblem,
  HARNESS_PROBLEM_CATEGORIES,
  HARNESS_PROBLEM_CATEGORY_SET,
  MAX_HARNESS_PROBLEMS,
  normalizeHarnessProblemList,
  normalizeStructuredHarnessProblem,
  normalizeStructuredHarnessProblemList,
  type StructuredHarnessProblem,
  trimBoundedText,
} from "./harness-problem-types.ts";
import { asObj } from "./telemetry-usage.ts";

export {
  formatStructuredHarnessProblem,
  HARNESS_PROBLEM_CATEGORIES,
  normalizeHarnessProblemList,
  normalizeStructuredHarnessProblem,
  normalizeStructuredHarnessProblemList,
  type StructuredHarnessProblem,
};

export interface HarnessProblemEntry {
  readonly repository: string;
  readonly stage: string;
  readonly runId?: string | undefined;
  readonly recordedAt?: string | undefined;
  readonly source?: string | undefined;
  readonly count: number;
  readonly problems: readonly string[];
  readonly structuredProblems?: readonly StructuredHarnessProblem[] | undefined;
}

export interface HarnessProblemsRepoSummary {
  readonly totalProblems: number;
  readonly affectedRuns: number;
}

export interface HarnessProblemsReport {
  readonly totalProblems: number;
  readonly affectedRuns: number;
  readonly affectedRepos: readonly string[];
  readonly byRepository?: Readonly<Record<string, HarnessProblemsRepoSummary>> | undefined;
  readonly entries: readonly HarnessProblemEntry[];
}

export interface SnapshotRunRecord {
  readonly runId: string;
  readonly repository?: string;
  readonly stage?: string;
  readonly status?: string;
  readonly harness?: string;
  readonly model?: string;
  readonly recordedAt?: string;
  readonly durationMs?: number;
  readonly costUsd?: number;
  readonly runUrl?: string;
  readonly entityKind?: string;
  readonly entityId?: string;
  readonly harnessProblemsCount?: number;
  readonly harnessProblems?: readonly string[];
  readonly discloseLimits?: DiscloseLimitsConfig;
}

export interface ExtractedHarnessProblems {
  readonly entries?: readonly string[] | undefined;
  readonly structuredProblems?: readonly StructuredHarnessProblem[] | undefined;
  readonly count?: number | undefined;
}

function normalizeDiscloseLimits(raw: unknown): DiscloseLimitsConfig | undefined {
  const obj = asObj(raw);
  if (!obj) return undefined;
  const fields = compactObject({
    maxTurns: typeof obj.maxTurns === "boolean" ? obj.maxTurns : undefined,
    timeoutMs:
      typeof obj.timeoutMs === "number" && Number.isFinite(obj.timeoutMs) && obj.timeoutMs >= 0
        ? obj.timeoutMs
        : undefined,
    startedAt: trimBoundedText(obj.startedAt ?? obj.started_at, 64),
    deadlineAt: trimBoundedText(obj.deadlineAt ?? obj.deadline_at, 64),
    notice: trimBoundedText(obj.notice, 500),
  });
  return Object.keys(fields).length > 0 ? Object.freeze(fields) : undefined;
}

export function mergeDiscloseLimitConfigs(
  primary: DiscloseLimitsConfig | undefined,
  secondary: DiscloseLimitsConfig | undefined,
): DiscloseLimitsConfig | undefined {
  if (!primary) return secondary;
  if (!secondary) return primary;
  return Object.freeze({ ...secondary, ...primary });
}

export function sameDiscloseLimits(
  a: DiscloseLimitsConfig | undefined,
  b: DiscloseLimitsConfig | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.maxTurns === b.maxTurns &&
    a.timeoutMs === b.timeoutMs &&
    a.startedAt === b.startedAt &&
    a.deadlineAt === b.deadlineAt &&
    a.notice === b.notice
  );
}

function parseArrayHarnessProblems(raw: readonly unknown[]): ExtractedHarnessProblems {
  const entries = normalizeHarnessProblemList(raw);
  const structuredProblems = normalizeStructuredHarnessProblemList(raw);
  return {
    ...compactObject({ entries, structuredProblems }),
    count: entries?.length ?? 0,
  };
}

function tryParseJsonHarnessProblems(trimmed: string): ExtractedHarnessProblems | null {
  if (!trimmed.startsWith("[") && !trimmed.startsWith("{")) return null;
  const parsed = tryParseJson(trimmed);
  if (!parsed.ok) return null;
  if (Array.isArray(parsed.value)) return parseArrayHarnessProblems(parsed.value);
  const structured = normalizeStructuredHarnessProblem(parsed.value);
  return structured ? parseArrayHarnessProblems([structured]) : null;
}

function parseStringHarnessProblemsValue(raw: string): ExtractedHarnessProblems {
  const trimmed = raw.trim();
  if (!trimmed) return {};
  if (/^\d+$/u.test(trimmed)) {
    const parsed = Number(trimmed);
    return Number.isSafeInteger(parsed) ? { count: parsed } : {};
  }
  const jsonResult = tryParseJsonHarnessProblems(trimmed);
  if (jsonResult) return jsonResult;
  const entries = normalizeHarnessProblemList([trimmed]);
  return { ...compactObject({ entries }), count: entries?.length ?? 0 };
}

export function parseHarnessProblemsValue(raw: unknown): ExtractedHarnessProblems {
  if (Array.isArray(raw)) return parseArrayHarnessProblems(raw);
  if (typeof raw === "string") return parseStringHarnessProblemsValue(raw);
  const structured = normalizeStructuredHarnessProblem(raw);
  if (structured) return parseArrayHarnessProblems([structured]);
  const numericRaw = optionalCount(raw);
  return numericRaw === undefined ? {} : { count: numericRaw };
}

function buildExtractedProblems(
  entries: readonly string[] | undefined,
  structuredProblems: readonly StructuredHarnessProblem[] | undefined,
  counts: readonly (number | undefined)[],
): ExtractedHarnessProblems {
  const hasAny =
    entries !== undefined ||
    structuredProblems !== undefined ||
    counts.some((c) => c !== undefined);
  if (!hasAny) return {};
  const count = Math.max(
    entries?.length ?? 0,
    structuredProblems?.length ?? 0,
    ...counts.map((c) => c ?? 0),
  );
  return {
    ...compactObject({ entries, structuredProblems }),
    count,
  };
}

function isExplicitTopLevelProblemRecord(obj: Record<string, unknown>): boolean {
  if (obj.kind === "harness-problem") return true;
  return (
    typeof obj.category === "string" &&
    HARNESS_PROBLEM_CATEGORY_SET.has(obj.category.trim().toLowerCase())
  );
}

function readProblemsFromSingleObj(
  obj: Record<string, unknown>,
  allowTopLevelStructured: boolean,
): ExtractedHarnessProblems {
  const parsed = parseHarnessProblemsValue(obj.harnessProblems ?? obj.harness_problems);
  const explicitStructured = normalizeStructuredHarnessProblemList(
    obj.structuredProblems ?? obj.structuredHarnessProblems,
  );
  const explicitCount =
    optionalCount(obj.harnessProblemsCount) ?? optionalCount(obj.harness_problems_count);
  const canUseTopLevel =
    allowTopLevelStructured &&
    parsed.entries === undefined &&
    parsed.count === undefined &&
    explicitCount === undefined &&
    isExplicitTopLevelProblemRecord(obj);
  const topStructured = canUseTopLevel ? normalizeStructuredHarnessProblem(obj) : null;
  const structuredProblems = mergeStructuredHarnessProblems(
    parsed.structuredProblems,
    explicitStructured ?? (topStructured ? [topStructured] : undefined),
  );
  const entries =
    parsed.entries ??
    (topStructured ? Object.freeze([formatStructuredHarnessProblem(topStructured)]) : undefined);
  return buildExtractedProblems(entries, structuredProblems, [parsed.count, explicitCount]);
}

function pickPreferredProblemList(
  primary: readonly string[] | undefined,
  secondary: readonly string[] | undefined,
): readonly string[] | undefined {
  if (primary && primary.length > 0) return primary;
  if (secondary && secondary.length > 0) return secondary;
  return primary ?? secondary;
}

export function extractHarnessProblems(
  rec: Record<string, unknown> | null | undefined,
): ExtractedHarnessProblems {
  if (!rec) return {};
  const direct = readProblemsFromSingleObj(rec, true);
  const meta = asObj(rec.dispatchMetadata);
  if (!meta) return direct;
  const fromMeta = readProblemsFromSingleObj(meta, false);
  const entries = pickPreferredProblemList(direct.entries, fromMeta.entries);
  const structuredProblems = mergeStructuredHarnessProblems(
    direct.structuredProblems,
    fromMeta.structuredProblems,
  );
  return buildExtractedProblems(entries, structuredProblems, [direct.count, fromMeta.count]);
}

export function extractDiscloseLimits(
  rec: Record<string, unknown> | null | undefined,
): DiscloseLimitsConfig | undefined {
  if (!rec) return undefined;
  const direct = normalizeDiscloseLimits(rec.discloseLimits ?? rec.disclose_limits);
  const meta = asObj(rec.dispatchMetadata);
  const fromMeta = meta
    ? normalizeDiscloseLimits(meta.discloseLimits ?? meta.disclose_limits)
    : undefined;
  return mergeDiscloseLimitConfigs(direct, fromMeta);
}

export function mergeHarnessProblemLists(
  primary: readonly string[] | undefined,
  secondary: readonly string[] | undefined,
): readonly string[] | undefined {
  if (!primary && !secondary) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const list of [primary, secondary]) {
    for (const item of list ?? []) {
      const trimmed = item.trim();
      if (!trimmed || seen.has(trimmed)) continue;
      seen.add(trimmed);
      out.push(trimmed);
      if (out.length >= MAX_HARNESS_PROBLEMS) return Object.freeze(out);
    }
  }
  return Object.freeze(out);
}

function structuredProblemKey(item: StructuredHarnessProblem): string {
  return [
    item.category,
    item.tool ?? "",
    item.summary.toLowerCase(),
    item.runId ?? "",
    item.stage ?? "",
  ].join("\0");
}

export function mergeStructuredHarnessProblems(
  primary: readonly StructuredHarnessProblem[] | undefined,
  secondary: readonly StructuredHarnessProblem[] | undefined,
): readonly StructuredHarnessProblem[] | undefined {
  if (!primary?.length && !secondary?.length) return undefined;
  const seen = new Set<string>();
  const out: StructuredHarnessProblem[] = [];
  for (const list of [primary, secondary]) {
    for (const item of list ?? []) {
      const key = structuredProblemKey(item);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(item);
      if (out.length >= MAX_HARNESS_PROBLEMS) return Object.freeze(out);
    }
  }
  return out.length > 0 ? Object.freeze(out) : undefined;
}

export function mergeHarnessProblems(
  primary: ExtractedHarnessProblems,
  secondary: ExtractedHarnessProblems,
): ExtractedHarnessProblems {
  const entries = mergeHarnessProblemLists(primary.entries, secondary.entries);
  const structuredProblems = mergeStructuredHarnessProblems(
    primary.structuredProblems,
    secondary.structuredProblems,
  );
  const hasCount = primary.count !== undefined || secondary.count !== undefined;
  return {
    entries,
    ...(structuredProblems === undefined ? {} : { structuredProblems }),
    count: hasCount
      ? Math.max(
          entries?.length ?? 0,
          structuredProblems?.length ?? 0,
          primary.count ?? 0,
          secondary.count ?? 0,
        )
      : undefined,
  };
}

export function isCountWithoutTextProblemEntry(
  entry: Pick<HarnessProblemEntry, "count" | "problems">,
): boolean {
  return entry.count > 0 && entry.problems.length === 0;
}

export function countDistinctHarnessRuns(entries: readonly HarnessProblemEntry[]): number {
  const keys = new Set<string>();
  entries.forEach((entry, idx) => {
    keys.add(entry.runId ? `${entry.repository}\0${entry.runId}` : `anon\0${idx}`);
  });
  return keys.size;
}

export function scopeHarnessProblemsReport(
  report: HarnessProblemsReport | undefined,
  repo: string | undefined,
): {
  readonly entries: readonly HarnessProblemEntry[];
  readonly total: number;
  readonly affectedRuns: number;
  readonly fleetEntriesCount: number;
} {
  if (!report) return { entries: [], total: 0, affectedRuns: 0, fleetEntriesCount: 0 };
  if (!repo) {
    return {
      entries: report.entries,
      total: report.totalProblems,
      affectedRuns: report.affectedRuns,
      fleetEntriesCount: report.entries.length,
    };
  }
  const entries = report.entries.filter((entry) => entry.repository === repo);
  const agg = report.byRepository?.[repo];
  return {
    entries,
    total: agg?.totalProblems ?? entries.reduce((sum, entry) => sum + entry.count, 0),
    affectedRuns: agg?.affectedRuns ?? countDistinctHarnessRuns(entries),
    fleetEntriesCount: report.entries.length,
  };
}

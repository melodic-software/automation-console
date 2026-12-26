import type { DiscloseLimitsConfig } from "./contracts/telemetry-types.ts";
import { optionalCount, tryParseJson } from "./guards.ts";
import { asObj } from "./telemetry-usage.ts";

const MAX_HARNESS_PROBLEMS = 10;
const MAX_HARNESS_PROBLEM_LENGTH = 300;

export interface HarnessProblemEntry {
  readonly repository: string;
  readonly stage: string;
  readonly runId?: string | undefined;
  readonly recordedAt?: string | undefined;
  readonly count: number;
  readonly problems: readonly string[];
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
  readonly count?: number | undefined;
}

export function normalizeHarnessProblemList(raw: unknown): readonly string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const cleaned: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    cleaned.push(
      trimmed.length > MAX_HARNESS_PROBLEM_LENGTH
        ? trimmed.slice(0, MAX_HARNESS_PROBLEM_LENGTH)
        : trimmed,
    );
    if (cleaned.length >= MAX_HARNESS_PROBLEMS) break;
  }
  return Object.freeze(cleaned);
}

function normalizeDiscloseLimits(raw: unknown): DiscloseLimitsConfig | undefined {
  const obj = asObj(raw);
  if (!obj) return undefined;
  const maxTurns = typeof obj.maxTurns === "boolean" ? obj.maxTurns : undefined;
  const timeoutMs =
    typeof obj.timeoutMs === "number" && Number.isFinite(obj.timeoutMs) && obj.timeoutMs >= 0
      ? obj.timeoutMs
      : undefined;
  const notice =
    typeof obj.notice === "string" && obj.notice.trim() !== "" ? obj.notice.trim() : undefined;
  if (maxTurns === undefined && timeoutMs === undefined && notice === undefined) {
    return undefined;
  }
  return Object.freeze({
    ...(maxTurns === undefined ? {} : { maxTurns }),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(notice === undefined ? {} : { notice }),
  });
}

function parseStringHarnessProblemsValue(raw: string): ExtractedHarnessProblems {
  const trimmed = raw.trim();
  if (!trimmed) return {};
  if (/^\d+$/u.test(trimmed)) {
    const parsed = Number(trimmed);
    return Number.isSafeInteger(parsed) ? { count: parsed } : {};
  }
  if (trimmed.startsWith("[")) {
    const parsed = tryParseJson(trimmed);
    if (parsed.ok && Array.isArray(parsed.value)) {
      const entries = normalizeHarnessProblemList(parsed.value);
      return { ...(entries === undefined ? {} : { entries }), count: entries?.length ?? 0 };
    }
  }
  const entries = normalizeHarnessProblemList([trimmed]);
  return { ...(entries === undefined ? {} : { entries }), count: entries?.length ?? 0 };
}

export function parseHarnessProblemsValue(raw: unknown): ExtractedHarnessProblems {
  if (Array.isArray(raw)) {
    const entries = normalizeHarnessProblemList(raw);
    return { ...(entries === undefined ? {} : { entries }), count: entries?.length ?? 0 };
  }
  if (typeof raw === "string") return parseStringHarnessProblemsValue(raw);
  const numericRaw = optionalCount(raw);
  return numericRaw === undefined ? {} : { count: numericRaw };
}

function readProblemsFromSingleObj(obj: Record<string, unknown>): ExtractedHarnessProblems {
  const parsed = parseHarnessProblemsValue(obj.harnessProblems ?? obj.harness_problems);
  const explicitCount =
    optionalCount(obj.harnessProblemsCount) ?? optionalCount(obj.harness_problems_count);
  if (parsed.entries === undefined && parsed.count === undefined && explicitCount === undefined) {
    return {};
  }
  const count = Math.max(parsed.entries?.length ?? 0, parsed.count ?? 0, explicitCount ?? 0);
  return {
    ...(parsed.entries === undefined ? {} : { entries: parsed.entries }),
    count,
  };
}

export function extractHarnessProblems(
  rec: Record<string, unknown> | null | undefined,
): ExtractedHarnessProblems {
  if (!rec) return {};
  const direct = readProblemsFromSingleObj(rec);
  const meta = asObj(rec.dispatchMetadata);
  if (!meta) return direct;
  const fromMeta = readProblemsFromSingleObj(meta);
  const entries =
    direct.entries && direct.entries.length > 0
      ? direct.entries
      : fromMeta.entries && fromMeta.entries.length > 0
        ? fromMeta.entries
        : (direct.entries ?? fromMeta.entries);
  const hasAny = direct.count !== undefined || fromMeta.count !== undefined;
  if (!hasAny) return {};
  const count = Math.max(entries?.length ?? 0, direct.count ?? 0, fromMeta.count ?? 0);
  return {
    ...(entries === undefined ? {} : { entries }),
    count,
  };
}

export function extractDiscloseLimits(
  rec: Record<string, unknown> | null | undefined,
): DiscloseLimitsConfig | undefined {
  if (!rec) return undefined;
  const direct = normalizeDiscloseLimits(rec.discloseLimits ?? rec.disclose_limits);
  if (direct) return direct;
  const meta = asObj(rec.dispatchMetadata);
  return meta ? normalizeDiscloseLimits(meta.discloseLimits ?? meta.disclose_limits) : undefined;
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

export function mergeHarnessProblems(
  primary: ExtractedHarnessProblems,
  secondary: ExtractedHarnessProblems,
): ExtractedHarnessProblems {
  const entries = mergeHarnessProblemLists(primary.entries, secondary.entries);
  const hasCount = primary.count !== undefined || secondary.count !== undefined;
  return {
    entries,
    count: hasCount
      ? Math.max(entries?.length ?? 0, primary.count ?? 0, secondary.count ?? 0)
      : undefined,
  };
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

import {
  countDistinctHarnessRuns,
  extractHarnessProblems,
  type HarnessProblemsRepoSummary,
  isCountWithoutTextProblemEntry,
  mergeHarnessProblemLists,
  mergeStructuredHarnessProblems,
} from "../../shared/harness-problems.ts";
import { escapeTableCell } from "../../shared/ndjson-format.ts";
import { readTrimmedStr } from "../../shared/telemetry-usage.ts";
import type {
  BottleneckFinding,
  HarnessProblemEntry,
  HarnessProblemsReport,
} from "../../shared/types.ts";

const HIGH_SEVERITY_RUN_THRESHOLD = 3;
const HIGH_SEVERITY_PROBLEM_THRESHOLD = 5;
const MAX_REPORTED_ENTRIES = 50;

interface ParsedProblemRecord {
  readonly entry: HarnessProblemEntry;
  readonly laneKey: string;
}

function readRunIdStr(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return String(Math.trunc(value));
  return readTrimmedStr(value);
}

function toHarnessProblemRecord(ev: Record<string, unknown>): ParsedProblemRecord | null {
  const extracted = extractHarnessProblems(ev);
  const problems = extracted.entries ?? [];
  const structuredProblems = extracted.structuredProblems;
  const count = Math.max(problems.length, structuredProblems?.length ?? 0, extracted.count ?? 0);
  if (count <= 0) return null;
  const firstStructured = structuredProblems?.[0];
  const repository =
    readTrimmedStr(ev.repository) ??
    readTrimmedStr(ev.repo) ??
    firstStructured?.repository ??
    "unknown";
  const lane = readTrimmedStr(ev.lane);
  const stage = readTrimmedStr(ev.stage) ?? lane ?? firstStructured?.stage ?? "unknown";
  const laneKey = lane ?? stage;
  const runId = readRunIdStr(ev.runId) ?? firstStructured?.runId;
  const recordedAt =
    readTrimmedStr(ev.recordedAt) ?? readTrimmedStr(ev.timestamp) ?? firstStructured?.recordedAt;
  const source = readTrimmedStr(ev.source) ?? firstStructured?.source;
  return {
    laneKey,
    entry: Object.freeze({
      repository,
      stage,
      ...(runId ? { runId } : {}),
      ...(recordedAt ? { recordedAt } : {}),
      ...(source ? { source } : {}),
      count,
      problems: Object.freeze([...problems]),
      ...(structuredProblems ? { structuredProblems } : {}),
    }),
  };
}

function mergeProblemEntries(
  prev: HarnessProblemEntry,
  next: HarnessProblemEntry,
): HarnessProblemEntry {
  const mergedProblems =
    mergeHarnessProblemLists(prev.problems, next.problems) ?? Object.freeze([]);
  const mergedStructured = mergeStructuredHarnessProblems(
    prev.structuredProblems,
    next.structuredProblems,
  );
  const count = Math.max(
    mergedProblems.length,
    mergedStructured?.length ?? 0,
    prev.count,
    next.count,
  );
  const recordedAt =
    prev.recordedAt && next.recordedAt
      ? next.recordedAt.localeCompare(prev.recordedAt) > 0
        ? next.recordedAt
        : prev.recordedAt
      : (prev.recordedAt ?? next.recordedAt);
  const stage = prev.stage === "unknown" ? next.stage : prev.stage;
  const source = prev.source ?? next.source;
  return Object.freeze({
    repository: prev.repository,
    stage,
    ...(prev.runId ? { runId: prev.runId } : next.runId ? { runId: next.runId } : {}),
    ...(recordedAt ? { recordedAt } : {}),
    ...(source ? { source } : {}),
    count,
    problems: mergedProblems,
    ...(mergedStructured ? { structuredProblems: mergedStructured } : {}),
  });
}

function buildByRepositorySummary(
  entries: readonly HarnessProblemEntry[],
): Readonly<Record<string, HarnessProblemsRepoSummary>> {
  const acc = new Map<string, { totalProblems: number; runKeys: Set<string> }>();
  entries.forEach((entry, idx) => {
    const bucket = acc.get(entry.repository) ?? { totalProblems: 0, runKeys: new Set<string>() };
    bucket.totalProblems += entry.count;
    bucket.runKeys.add(entry.runId ? `${entry.repository}\0${entry.runId}` : `anon\0${idx}`);
    acc.set(entry.repository, bucket);
  });
  const sortedKeys = [...acc.keys()].sort((a, b) => a.localeCompare(b));
  const out: Record<string, HarnessProblemsRepoSummary> = {};
  for (const repo of sortedKeys) {
    const bucket = acc.get(repo);
    if (!bucket) continue;
    out[repo] = Object.freeze({
      totalProblems: bucket.totalProblems,
      affectedRuns: bucket.runKeys.size,
    });
  }
  return Object.freeze(out);
}

export function summarizeHarnessProblems(
  events: readonly Record<string, unknown>[],
): HarnessProblemsReport {
  const entries: HarnessProblemEntry[] = [];
  const mergedByRunLane = new Map<string, number>();

  for (const ev of events) {
    const parsed = toHarnessProblemRecord(ev);
    if (!parsed) continue;
    const { entry, laneKey } = parsed;
    if (entry.runId) {
      const dedupKey = `${entry.repository}\0${entry.runId}\0${laneKey}`;
      const existingIdx = mergedByRunLane.get(dedupKey);
      const existing = existingIdx === undefined ? undefined : entries[existingIdx];
      if (existingIdx !== undefined && existing) {
        entries[existingIdx] = mergeProblemEntries(existing, entry);
        continue;
      }
      mergedByRunLane.set(dedupKey, entries.length);
    }
    entries.push(entry);
  }

  const repos = new Set(entries.map((entry) => entry.repository));
  repos.delete("unknown");
  const byRepository = buildByRepositorySummary(entries);

  entries.sort(
    (a, b) =>
      (b.recordedAt ?? "").localeCompare(a.recordedAt ?? "") ||
      b.count - a.count ||
      a.repository.localeCompare(b.repository) ||
      a.stage.localeCompare(b.stage),
  );

  return Object.freeze({
    totalProblems: entries.reduce((sum, entry) => sum + entry.count, 0),
    affectedRuns: countDistinctHarnessRuns(entries),
    affectedRepos: Object.freeze([...repos].sort((a, b) => a.localeCompare(b))),
    ...(Object.keys(byRepository).length > 0 ? { byRepository } : {}),
    entries: Object.freeze(entries.slice(0, MAX_REPORTED_ENTRIES)),
  });
}

function truncateWordBoundary(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  const slice = text.slice(0, maxLen - 1);
  const lastSpace = slice.lastIndexOf(" ");
  const cut = lastSpace >= Math.floor(maxLen * 0.6) ? slice.slice(0, lastSpace) : slice;
  return `${cut.trimEnd()}…`;
}

export function buildHarnessProblemsBottleneck(
  summary: HarnessProblemsReport,
): BottleneckFinding | null {
  if (summary.totalProblems <= 0 || summary.affectedRuns <= 0) return null;
  const severity: BottleneckFinding["severity"] =
    summary.affectedRuns >= HIGH_SEVERITY_RUN_THRESHOLD ||
    summary.totalProblems >= HIGH_SEVERITY_PROBLEM_THRESHOLD
      ? "high"
      : "medium";
  const repoScope =
    summary.affectedRepos.length === 1
      ? summary.affectedRepos[0]
      : summary.affectedRepos.length > 1
        ? "fleet"
        : undefined;
  const repoSuffix =
    summary.affectedRepos.length > 0
      ? `; repos: ${summary.affectedRepos.slice(0, 3).join(", ")}${summary.affectedRepos.length > 3 ? `, +${summary.affectedRepos.length - 3} more` : ""}`
      : "";
  const firstProblem = summary.entries.find((e) => e.problems.length > 0)?.problems[0];
  const sampleSuffix = firstProblem ? `; e.g. ${truncateWordBoundary(firstProblem, 120)}` : "";
  return Object.freeze({
    id: "kpi-harness-problems",
    category: "harness-problems" as const,
    severity,
    ...(repoScope ? { repository: repoScope } : {}),
    metric: "harnessProblems.totalProblems",
    summary: `${summary.totalProblems} harness problem(s) reported across ${summary.affectedRuns} run(s)${repoSuffix}${sampleSuffix}`,
    metricValue: summary.totalProblems,
  });
}

export function renderHarnessProblemsMarkdown(
  summary: HarnessProblemsReport | undefined,
): readonly string[] {
  if (!summary || summary.entries.length === 0) return [];
  const lines = [
    "",
    "#### Harness Problems",
    "",
    "| Repository | Stage | Run | Count | Problems |",
    "| --- | --- | --- | --- | --- |",
  ];
  for (const entry of summary.entries.slice(0, 20)) {
    const details = isCountWithoutTextProblemEntry(entry)
      ? `Contract violation: ${entry.count} reported without text`
      : entry.problems.join("; ");
    lines.push(
      `| ${escapeTableCell(entry.repository)} | \`${escapeTableCell(entry.stage)}\` | ${escapeTableCell(entry.runId ?? "n/a")} | ${entry.count} | ${escapeTableCell(details)} |`,
    );
  }
  return lines;
}

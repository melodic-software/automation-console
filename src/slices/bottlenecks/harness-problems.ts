/**
 * Pure harness-problem aggregation and bottleneck emission for `slices/bottlenecks`.
 * Zero Node builtins, zero I/O.
 */

import { extractHarnessProblems } from "../../shared/harness-problems.ts";
import { escapeTableCell } from "../../shared/ndjson-format.ts";
import type {
  BottleneckFinding,
  HarnessProblemEntry,
  HarnessProblemsReport,
} from "../../shared/types.ts";

const HIGH_SEVERITY_RUN_THRESHOLD = 3;
const HIGH_SEVERITY_PROBLEM_THRESHOLD = 5;
const MAX_REPORTED_ENTRIES = 50;

function readTrimmedStr(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

function readRunIdStr(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return String(Math.trunc(value));
  return readTrimmedStr(value);
}

function toHarnessProblemEntry(ev: Record<string, unknown>): HarnessProblemEntry | null {
  const extracted = extractHarnessProblems(ev);
  const problems = extracted.entries ?? [];
  const count = Math.max(problems.length, extracted.count ?? 0);
  if (count <= 0) return null;
  const repository = readTrimmedStr(ev.repository) ?? readTrimmedStr(ev.repo) ?? "unknown";
  const stage = readTrimmedStr(ev.stage) ?? readTrimmedStr(ev.lane) ?? "unknown";
  const runId = readRunIdStr(ev.runId);
  const recordedAt = readTrimmedStr(ev.recordedAt) ?? readTrimmedStr(ev.timestamp);
  return Object.freeze({
    repository,
    stage,
    ...(runId ? { runId } : {}),
    ...(recordedAt ? { recordedAt } : {}),
    count,
    problems: Object.freeze([...problems]),
  });
}

/**
 * Aggregate unattended-run `harnessProblems` across reconciled telemetry events.
 */
export function summarizeHarnessProblems(
  events: readonly Record<string, unknown>[],
): HarnessProblemsReport {
  const entries: HarnessProblemEntry[] = [];
  const repos = new Set<string>();
  let totalProblems = 0;

  for (const ev of events) {
    const entry = toHarnessProblemEntry(ev);
    if (!entry) continue;
    entries.push(entry);
    totalProblems += entry.count;
    if (entry.repository !== "unknown") repos.add(entry.repository);
  }

  entries.sort(
    (a, b) =>
      (b.recordedAt ?? "").localeCompare(a.recordedAt ?? "") ||
      b.count - a.count ||
      a.repository.localeCompare(b.repository) ||
      a.stage.localeCompare(b.stage),
  );

  return Object.freeze({
    totalProblems,
    affectedRuns: entries.length,
    affectedRepos: Object.freeze([...repos].sort((a, b) => a.localeCompare(b))),
    entries: Object.freeze(entries.slice(0, MAX_REPORTED_ENTRIES)),
  });
}

/**
 * Emit a bottleneck finding when recent unattended runs report non-empty `harnessProblems`.
 */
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
  const sampleSuffix = firstProblem ? `; e.g. ${firstProblem.slice(0, 120)}` : "";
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
    const details =
      entry.problems.length > 0 ? entry.problems.join("; ") : `${entry.count} reported`;
    lines.push(
      `| ${escapeTableCell(entry.repository)} | \`${escapeTableCell(entry.stage)}\` | ${escapeTableCell(entry.runId ?? "n/a")} | ${entry.count} | ${escapeTableCell(details)} |`,
    );
  }
  return lines;
}

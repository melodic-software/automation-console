/**
 * Synthesize structured RunResult payloads and filterable transcript lines from live
 * DashboardSnapshot telemetry, PR check metadata, lifecycle events, and optional
 * on-demand GitHub Actions job/step details when local `--artifacts-dir` files are absent.
 */

import type { RunSummary } from "./console-types.ts";
import type { DashboardSnapshot } from "./render-cache.ts";
import { isPlainObject } from "./run-artifacts-store.ts";
import { collectRunsFromSnapshot, normalizeWebBaseUrl } from "./snapshot-runs.ts";

interface RemoteRunStepInfo {
  readonly number: number;
  readonly name: string;
  readonly status: string;
  readonly conclusion: string | null;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
}

export interface RemoteRunJobInfo {
  readonly id: number;
  readonly name: string;
  readonly status: string;
  readonly conclusion: string | null;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  readonly runnerName: string | null;
  readonly htmlUrl: string | null;
  readonly steps: readonly RemoteRunStepInfo[];
}

export type RunDataSource =
  "local-artifact" | "github-actions" | "snapshot-telemetry" | "lifecycle-event";

export interface CorrelatedRunSpan {
  readonly traceId: string;
  readonly spanId: string;
  readonly name: string;
  readonly stage: string;
  readonly lane: string;
  readonly status: string;
  readonly durationMs: number | null;
  readonly recordedAt: string;
  readonly repository: string | null;
  readonly entityKind: string | null;
  readonly entityId: string | null;
}

const REPO_SLUG_RE = /^(?!\.{1,2}\/)[A-Za-z0-9_.-]+\/(?!\.{1,2}$)[A-Za-z0-9_.-]+$/u;
const NUMERIC_RUN_ID_RE = /^\d{1,20}$/u;
const FAIL_WORDS = new Set(
  "failure fail failed error errored timeout timed_out timed-out startup_failure action_required".split(
    " ",
  ),
);
const CANCELLED_WORDS = new Set(["cancelled", "canceled", "cancellation"]);

export function isFailureOutcome(status: string | null | undefined): boolean {
  return Boolean(status && FAIL_WORDS.has(status.trim().toLowerCase()));
}

function isCancelledOutcome(status: string | null | undefined): boolean {
  return Boolean(status && CANCELLED_WORDS.has(status.trim().toLowerCase()));
}

export function durationBetweenMs(startIso: string | null, endIso: string | null): number | null {
  if (!startIso || !endIso) return null;
  const start = Date.parse(startIso);
  const end = Date.parse(endIso);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  return end - start;
}

export function formatShortDuration(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return "";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const sec = ms / 1000;
  return sec < 60 ? `${sec.toFixed(1)}s` : `${(sec / 60).toFixed(1)}m`;
}

function extractCyclePrRef(
  lifecycleEvents: readonly Record<string, unknown>[],
): { readonly repository: string; readonly prNumber: string } | null {
  for (const ev of lifecycleEvents) {
    const repo = typeof ev.repository === "string" ? ev.repository.trim() : "";
    const changeRef = isPlainObject(ev.changeRef) ? ev.changeRef : null;
    const prId = typeof changeRef?.id === "string" ? changeRef.id.trim() : "";
    if (REPO_SLUG_RE.test(repo) && /^\d+$/u.test(prId)) {
      return { repository: repo, prNumber: prId };
    }
  }
  return null;
}

export function resolveSnapshotRunSummary(
  runId: string,
  snapshot: DashboardSnapshot | null | undefined,
): RunSummary | null {
  if (!snapshot) return null;
  return collectRunsFromSnapshot(snapshot).get(runId) ?? null;
}

function findRepoFromSnapshotChecks(
  runId: string,
  snapshot: DashboardSnapshot | null | undefined,
): string | null {
  if (!snapshot || !NUMERIC_RUN_ID_RE.test(runId)) return null;
  const needle = `/actions/runs/${runId}`;
  for (const finding of snapshot.bottlenecks?.bottlenecks ?? []) {
    for (const offender of finding.topOffenders ?? []) {
      if (
        offender.url?.includes(needle) &&
        offender.repository &&
        REPO_SLUG_RE.test(offender.repository)
      ) {
        return offender.repository;
      }
    }
  }
  return null;
}

export function resolveRunRepository(input: {
  readonly runId: string;
  readonly queryRepo?: string | null | undefined;
  readonly summary: RunSummary | null;
  readonly lifecycleEvents: readonly Record<string, unknown>[];
  readonly snapshot: DashboardSnapshot | null | undefined;
}): string | null {
  const candidates: (string | null | undefined)[] = [
    input.summary?.repository,
    ...input.lifecycleEvents.map((ev) =>
      typeof ev.repository === "string" ? ev.repository : null,
    ),
    findRepoFromSnapshotChecks(input.runId, input.snapshot),
    input.queryRepo,
  ];
  for (const raw of candidates) {
    const trimmed = typeof raw === "string" ? raw.trim() : "";
    if (REPO_SLUG_RE.test(trimmed)) return trimmed;
  }
  return null;
}

function toCorrelatedSpan(
  trace: DashboardSnapshot["traces"]["traces"][number],
  sp: DashboardSnapshot["traces"]["traces"][number]["spans"][number],
): CorrelatedRunSpan {
  return {
    traceId: trace.traceId,
    spanId: sp.spanId,
    name: sp.name,
    stage: sp.stage,
    lane: sp.lane,
    status: sp.status,
    durationMs: sp.durationMs,
    recordedAt: sp.recordedAt,
    repository: sp.repository ?? null,
    entityKind: sp.entityKind ?? trace.entityKind ?? null,
    entityId: sp.entityId ?? trace.entityId ?? null,
  };
}

function isMatchingPrSpan(
  item: CorrelatedRunSpan,
  prRef: { readonly repository: string; readonly prNumber: string } | null,
): boolean {
  return Boolean(
    prRef &&
      item.repository === prRef.repository &&
      item.entityKind === "pr" &&
      item.entityId === prRef.prNumber,
  );
}

export function collectSpansForRun(
  runId: string,
  snapshot: DashboardSnapshot | null | undefined,
  lifecycleEvents: readonly Record<string, unknown>[],
): CorrelatedRunSpan[] {
  const traces = snapshot?.traces?.traces;
  if (!traces) return [];
  const direct: CorrelatedRunSpan[] = [];
  const prRelated: CorrelatedRunSpan[] = [];
  const prRef = extractCyclePrRef(lifecycleEvents);

  for (const trace of traces) {
    for (const sp of trace.spans ?? []) {
      const item = toCorrelatedSpan(trace, sp);
      if (sp.runId === runId) direct.push(item);
      else if (isMatchingPrSpan(item, prRef)) prRelated.push(item);
    }
  }
  const chosen = direct.length > 0 ? direct : prRelated.slice(-20);
  return chosen.sort((a, b) => a.recordedAt.localeCompare(b.recordedAt));
}

const TERM_OK = new Set("success completed ok pass passed skip skipped neutral stale".split(" "));

function isTerminalStatus(status: string | null | undefined): boolean {
  const n = status?.trim().toLowerCase() ?? "";
  return Boolean(n && (FAIL_WORDS.has(n) || CANCELLED_WORDS.has(n) || TERM_OK.has(n)));
}

export function reconcileRunStatus(
  summaryStatus: string | null | undefined,
  jobsStatus: string | null,
): string | null {
  const snap = summaryStatus?.trim() || null;
  if (!jobsStatus) return snap;
  if (!snap) return jobsStatus;
  if (jobsStatus === "running" && isTerminalStatus(snap)) return snap;
  return jobsStatus;
}

export function deriveJobsStatus(jobs: readonly RemoteRunJobInfo[]): string | null {
  if (jobs.length === 0) return null;
  if (jobs.some((j) => isFailureOutcome(j.conclusion))) return "failure";
  if (jobs.some((j) => isCancelledOutcome(j.conclusion))) return "cancelled";
  if (jobs.some((j) => j.status !== "completed")) return "running";
  if (jobs.every((j) => j.conclusion === "skipped")) return "skipped";
  return "completed";
}

function deriveJobsDurationMs(jobs: readonly RemoteRunJobInfo[]): number | null {
  const starts = jobs
    .map((j) => (j.startedAt ? Date.parse(j.startedAt) : Number.NaN))
    .filter(Number.isFinite);
  const ends = jobs
    .map((j) => (j.completedAt ? Date.parse(j.completedAt) : Number.NaN))
    .filter(Number.isFinite);
  if (starts.length === 0 || ends.length === 0) return null;
  const span = Math.max(...ends) - Math.min(...starts);
  return span >= 0 ? span : null;
}

export function resolveRunDataSource(input: {
  readonly hasLocalFile: boolean;
  readonly remoteJobs: readonly RemoteRunJobInfo[] | null;
  readonly summary: RunSummary | null;
  readonly spans: readonly CorrelatedRunSpan[];
}): RunDataSource {
  if (input.hasLocalFile) return "local-artifact";
  if (input.remoteJobs && input.remoteJobs.length > 0) return "github-actions";
  if (input.summary || input.spans.length > 0) return "snapshot-telemetry";
  return "lifecycle-event";
}

function buildSynthesizedRunUrl(
  repository: string | null,
  runId: string,
  summary: RunSummary | null,
  remoteJobs: readonly RemoteRunJobInfo[] | null,
  webBaseUrl = "https://github.com",
): string | null {
  if (summary?.runUrl) return summary.runUrl;
  if (repository && NUMERIC_RUN_ID_RE.test(runId)) {
    return `${webBaseUrl}/${repository}/actions/runs/${runId}`;
  }
  return remoteJobs?.[0]?.htmlUrl ?? null;
}

function extractEventChangeRef(
  latestEv: Record<string, unknown> | undefined,
  repository: string | null,
  webBaseUrl = "https://github.com",
): Record<string, unknown> | null {
  const ref = isPlainObject(latestEv?.changeRef) ? latestEv.changeRef : null;
  if (!ref) return null;
  const id = typeof ref.id === "string" ? ref.id : "";
  const url =
    typeof ref.url === "string"
      ? ref.url
      : repository && /^\d+$/u.test(id)
        ? `${webBaseUrl}/${repository}/pull/${id}`
        : undefined;
  return { ...ref, ...(url ? { url } : {}) };
}

function summarizeRemoteJobs(jobs: readonly RemoteRunJobInfo[]): Record<string, unknown>[] {
  return jobs.map((j) => ({
    id: j.id,
    name: j.name,
    status: j.status,
    conclusion: j.conclusion,
    runnerName: j.runnerName,
    durationMs: durationBetweenMs(j.startedAt, j.completedAt),
    stepCount: j.steps.length,
    failedSteps: j.steps.filter((s) => isFailureOutcome(s.conclusion)).map((s) => s.name),
    htmlUrl: j.htmlUrl,
  }));
}

function readEventStr(ev: Record<string, unknown> | undefined, key: string): string | null {
  const val = ev?.[key];
  return typeof val === "string" && val.trim() !== "" ? val : null;
}

function deriveSpansDurationMs(spans: readonly CorrelatedRunSpan[]): number | null {
  const nums = spans.flatMap((s) =>
    typeof s.durationMs === "number" && s.durationMs >= 0 ? [s.durationMs] : [],
  );
  return nums.length > 0 ? nums.reduce((a, b) => a + b, 0) : null;
}

function buildResultOptionalFields(input: {
  readonly summary: RunSummary | null;
  readonly spans: readonly CorrelatedRunSpan[];
  readonly jobs: readonly RemoteRunJobInfo[];
  readonly runUrl: string | null;
  readonly workItemRef: unknown;
  readonly changeRef: unknown;
  readonly latestMeta: Record<string, unknown> | null;
  readonly spanDurationMs: number | null;
}): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (typeof input.summary?.costUsd === "number") out.cost = { amountUsd: input.summary.costUsd };
  if (input.runUrl) out.runUrl = input.runUrl;
  if (input.workItemRef) out.workItemRef = input.workItemRef;
  if (input.changeRef) out.changeRef = input.changeRef;
  if (input.latestMeta) out.dispatchMetadata = input.latestMeta;
  if (input.spans.length > 0) {
    out.spanCount = input.spans.length;
    out.spans = input.spans;
  }
  if (input.jobs.length > 0) {
    out.jobCount = input.jobs.length;
    out.jobs = summarizeRemoteJobs(input.jobs);
    if (input.spanDurationMs !== null) out.spanDurationMs = input.spanDurationMs;
  }
  return out;
}

export function synthesizeRunResult(input: {
  readonly runId: string;
  readonly repository: string | null;
  readonly summary: RunSummary | null;
  readonly spans: readonly CorrelatedRunSpan[];
  readonly lifecycleEvents: readonly Record<string, unknown>[];
  readonly remoteJobs: readonly RemoteRunJobInfo[] | null;
  readonly webBaseUrl?: string | undefined;
}): Record<string, unknown> | null {
  const { runId, repository, summary, spans, lifecycleEvents, remoteJobs } = input;
  const webBaseUrl = normalizeWebBaseUrl(input.webBaseUrl);
  const jobs = remoteJobs ?? [];
  if (!summary && spans.length === 0 && lifecycleEvents.length === 0 && jobs.length === 0) {
    return null;
  }
  const latestEv = lifecycleEvents.at(-1);
  const latestMeta = isPlainObject(latestEv?.dispatchMetadata) ? latestEv.dispatchMetadata : null;
  const status =
    reconcileRunStatus(summary?.status, deriveJobsStatus(jobs)) ??
    readEventStr(latestEv, "status") ??
    spans.at(-1)?.status ??
    "unknown";
  const stage =
    summary?.stage ??
    readEventStr(latestEv, "stage") ??
    spans[0]?.stage ??
    jobs[0]?.name ??
    "unknown";
  const spanDurationMs = summary?.durationMs ?? deriveSpansDurationMs(spans);
  const durationMs = deriveJobsDurationMs(jobs) ?? spanDurationMs ?? null;
  const recordedAt =
    summary?.recordedAt ??
    readEventStr(latestEv, "timestamp") ??
    jobs[0]?.startedAt ??
    spans.at(-1)?.recordedAt ??
    null;
  const source = resolveRunDataSource({ hasLocalFile: false, remoteJobs, summary, spans });
  const changeRef = summary?.changeRef ?? extractEventChangeRef(latestEv, repository, webBaseUrl);
  const workItemRef =
    summary?.workItemRef ?? (isPlainObject(latestEv?.workItemRef) ? latestEv.workItemRef : null);
  const runUrl = buildSynthesizedRunUrl(repository, runId, summary, remoteJobs, webBaseUrl);
  return {
    schemaVersion: 1,
    runId,
    source,
    repository,
    stage,
    status,
    harness: summary?.harness ?? (jobs.length > 0 ? "github-actions" : null),
    model: summary?.model ?? null,
    durationMs,
    recordedAt,
    ...buildResultOptionalFields({
      summary,
      spans,
      jobs,
      runUrl,
      workItemRef,
      changeRef,
      latestMeta,
      spanDurationMs,
    }),
    lifecycleEventCount: lifecycleEvents.length,
  };
}

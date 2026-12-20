/**
 * Project real GitHub Actions runs from `DashboardSnapshot` traces, offenders, and recent run records
 * for `/api/runs`, while filtering out synthetic `cycle-*` PR-verdict SSE events.
 */

import type { RunSummary } from "./console-types.ts";
import type { DashboardSnapshot } from "./render-cache.ts";

const SYNTHETIC_CYCLE_RUN_RE = /^cycle-(?:error-|\d+-)/u;
const REPO_SLUG_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u;
const RUN_URL_ID_RE = /\/actions\/runs\/(\d+)/u;

export function isSyntheticCycleRunId(runId: string): boolean {
  return SYNTHETIC_CYCLE_RUN_RE.test(runId);
}

function synthesizeRunUrl(repository: string | null, runId: string): string | null {
  if (!repository || !REPO_SLUG_RE.test(repository) || !/^\d+$/u.test(runId)) return null;
  return `https://github.com/${repository}/actions/runs/${runId}`;
}

function mergeDurationMs(existing: number | null, incoming: number | null): number | null {
  if (existing === null) return incoming;
  if (incoming === null) return existing;
  return Math.max(existing, incoming);
}

function mergeCostUsd(existing: number | null, incoming: number | null): number | null {
  if (existing === null && incoming === null) return null;
  const total = (existing ?? 0) + (incoming ?? 0);
  return Math.round(total * 1_000_000) / 1_000_000;
}

function mergeRecordedAt(existing: string | null, incoming: string | null): string | null {
  if (existing === null) return incoming;
  if (incoming === null) return existing;
  return existing >= incoming ? existing : incoming;
}

function mergeRunSummary(existing: RunSummary, incoming: RunSummary): RunSummary {
  return {
    runId: existing.runId,
    repository: existing.repository ?? incoming.repository,
    stage: existing.stage ?? incoming.stage,
    status: existing.status ?? incoming.status,
    harness: existing.harness ?? incoming.harness,
    model: existing.model ?? incoming.model,
    recordedAt: mergeRecordedAt(existing.recordedAt, incoming.recordedAt),
    durationMs: mergeDurationMs(existing.durationMs, incoming.durationMs),
    costUsd: mergeCostUsd(existing.costUsd, incoming.costUsd),
    hasResult: existing.hasResult || incoming.hasResult,
    hasTranscript: existing.hasTranscript || incoming.hasTranscript,
    eventCount: Math.max(existing.eventCount, incoming.eventCount),
    workItemRef: existing.workItemRef ?? incoming.workItemRef ?? null,
    changeRef: existing.changeRef ?? incoming.changeRef ?? null,
    runUrl: existing.runUrl ?? incoming.runUrl ?? null,
    deepLinks:
      existing.deepLinks && existing.deepLinks.length > 0
        ? existing.deepLinks
        : (incoming.deepLinks ?? []),
  };
}

function entityRefsFromSpan(
  repository: string | null,
  entityKind: string | null | undefined,
  entityId: string | null | undefined,
): Pick<RunSummary, "workItemRef" | "changeRef"> {
  if (!repository || !REPO_SLUG_RE.test(repository) || !entityKind || !entityId) {
    return { workItemRef: null, changeRef: null };
  }
  const kind = entityKind.trim().toLowerCase();
  const id = entityId.trim();
  if (!/^\d+$/u.test(id)) return { workItemRef: null, changeRef: null };
  if (kind === "pr") {
    return {
      workItemRef: null,
      changeRef: {
        provider: "github",
        id,
        url: `https://github.com/${repository}/pull/${id}`,
        headSha: "",
      },
    };
  }
  if (kind === "issue") {
    return {
      workItemRef: {
        provider: "github",
        id,
        url: `https://github.com/${repository}/issues/${id}`,
      },
      changeRef: null,
    };
  }
  return { workItemRef: null, changeRef: null };
}

function readTrimmedOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

function buildRunSummaryBase(input: {
  readonly runId: string;
  readonly repository: string | null;
  readonly stage: string | null;
  readonly status: string | null;
  readonly harness?: string | null;
  readonly model?: string | null;
  readonly recordedAt: string | null;
  readonly durationMs: number | null;
  readonly costUsd?: number | null;
  readonly refs?: Pick<RunSummary, "workItemRef" | "changeRef">;
  readonly runUrl: string | null;
}): RunSummary {
  return {
    runId: input.runId,
    repository: input.repository,
    stage: input.stage,
    status: input.status,
    harness: input.harness ?? null,
    model: input.model ?? null,
    recordedAt: input.recordedAt,
    durationMs: input.durationMs,
    costUsd: input.costUsd ?? null,
    hasResult: false,
    hasTranscript: false,
    eventCount: 1,
    workItemRef: input.refs?.workItemRef ?? null,
    changeRef: input.refs?.changeRef ?? null,
    runUrl: input.runUrl,
    deepLinks: input.runUrl ? [{ label: "GitHub Run", url: input.runUrl }] : [],
  };
}

function toRecentRunSummary(
  rec: NonNullable<DashboardSnapshot["recentRuns"]>[number],
): RunSummary | null {
  if (!rec || typeof rec !== "object") return null;
  const runId = readTrimmedOrNull(rec.runId);
  if (!runId) return null;
  const repo = readTrimmedOrNull(rec.repository);
  return buildRunSummaryBase({
    runId,
    repository: repo,
    stage: rec.stage ?? null,
    status: rec.status ?? null,
    harness: rec.harness ?? null,
    model: rec.model ?? null,
    recordedAt: rec.recordedAt ?? null,
    durationMs: typeof rec.durationMs === "number" ? rec.durationMs : null,
    costUsd: typeof rec.costUsd === "number" ? rec.costUsd : null,
    refs: entityRefsFromSpan(repo, rec.entityKind, rec.entityId),
    runUrl: readTrimmedOrNull(rec.runUrl) ?? synthesizeRunUrl(repo, runId),
  });
}

function collectRecentRunSummaries(
  snapshot: DashboardSnapshot,
  upsert: (summary: RunSummary) => void,
): void {
  for (const rec of snapshot.recentRuns ?? []) {
    const summary = toRecentRunSummary(rec);
    if (summary) upsert(summary);
  }
}

function toTraceSpanSummary(
  trace: DashboardSnapshot["traces"]["traces"][number],
  sp: DashboardSnapshot["traces"]["traces"][number]["spans"][number],
): RunSummary | null {
  const runId = readTrimmedOrNull(sp.runId);
  if (!runId) return null;
  const repo = readTrimmedOrNull(sp.repository);
  return buildRunSummaryBase({
    runId,
    repository: repo,
    stage: sp.stage || sp.lane || null,
    status: sp.status || null,
    recordedAt: sp.recordedAt || null,
    durationMs: typeof sp.durationMs === "number" ? sp.durationMs : null,
    refs: entityRefsFromSpan(
      repo,
      sp.entityKind ?? trace.entityKind,
      sp.entityId ?? trace.entityId,
    ),
    runUrl: synthesizeRunUrl(repo, runId),
  });
}

function collectTraceRunSummaries(
  snapshot: DashboardSnapshot,
  upsert: (summary: RunSummary) => void,
): void {
  for (const trace of snapshot.traces?.traces ?? []) {
    for (const sp of trace.spans ?? []) {
      const summary = toTraceSpanSummary(trace, sp);
      if (summary) upsert(summary);
    }
  }
}

function toOffenderRunSummary(
  offender: NonNullable<
    DashboardSnapshot["bottlenecks"]["bottlenecks"][number]["topOffenders"]
  >[number],
  observedAt: string,
): RunSummary | null {
  const url = readTrimmedOrNull(offender.url) ?? "";
  const runId = RUN_URL_ID_RE.exec(url)?.[1];
  if (!runId) return null;
  const repo =
    offender.repository && offender.repository !== "unknown" ? offender.repository : null;
  return buildRunSummaryBase({
    runId,
    repository: repo,
    stage: null,
    status: null,
    recordedAt: observedAt || null,
    durationMs: offender.durationMs,
    runUrl: url || synthesizeRunUrl(repo, runId),
  });
}

function collectOffenderRunSummaries(
  snapshot: DashboardSnapshot,
  upsert: (summary: RunSummary) => void,
): void {
  const observedAt = snapshot.bottlenecks?.observedAt ?? "";
  for (const finding of snapshot.bottlenecks?.bottlenecks ?? []) {
    for (const offender of finding.topOffenders ?? []) {
      const summary = toOffenderRunSummary(offender, observedAt);
      if (summary) upsert(summary);
    }
  }
}

/**
 * Extract real GitHub Actions run summaries from `DashboardSnapshot` so `/api/runs`
 * surfaces live daemon-collected runs (with `runUrl`, `durationMs`, `model`, `costUsd`).
 */
export function collectRunsFromSnapshot(
  snapshot: DashboardSnapshot | null | undefined,
): Map<string, RunSummary> {
  const byRunId = new Map<string, RunSummary>();
  if (!snapshot) return byRunId;

  const upsert = (summary: RunSummary): void => {
    if (!summary.runId || isSyntheticCycleRunId(summary.runId)) return;
    const prev = byRunId.get(summary.runId);
    byRunId.set(summary.runId, prev ? mergeRunSummary(prev, summary) : summary);
  };

  collectRecentRunSummaries(snapshot, upsert);
  collectTraceRunSummaries(snapshot, upsert);
  collectOffenderRunSummaries(snapshot, upsert);

  return byRunId;
}

/**
 * Project real GitHub Actions runs from `DashboardSnapshot` traces, offenders, and recent run records
 * for `/api/runs`, while filtering out synthetic `cycle-*` PR-verdict SSE events.
 */

import {
  extractDiscloseLimits,
  extractHarnessProblems,
  mergeHarnessProblemLists,
} from "../../shared/harness-problems.ts";
import type { DiscloseLimitsConfig, RunSummary } from "./console-types.ts";
import type { DashboardSnapshot } from "./render-cache.ts";

const SYNTHETIC_CYCLE_RUN_RE = /^cycle-(?:error-|\d+-)/u;
const REPO_SLUG_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u;
const RUN_URL_ID_RE = /\/actions\/runs\/(\d+)/u;

const DEFAULT_WEB_BASE_URL = "https://github.com";

export function normalizeWebBaseUrl(raw?: string | null): string {
  const trimmed = raw?.trim() || DEFAULT_WEB_BASE_URL;
  return trimmed.replace(/\/+$/u, "") || DEFAULT_WEB_BASE_URL;
}

export function isSyntheticCycleRunId(runId: string): boolean {
  return SYNTHETIC_CYCLE_RUN_RE.test(runId);
}

function synthesizeRunUrl(
  repository: string | null,
  runId: string,
  webBaseUrl = DEFAULT_WEB_BASE_URL,
): string | null {
  if (!repository || !REPO_SLUG_RE.test(repository) || !/^\d+$/u.test(runId)) return null;
  return `${webBaseUrl}/${repository}/actions/runs/${runId}`;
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

function mergeHarnessSummaryFields(
  existing: Pick<RunSummary, "harnessProblems" | "harnessProblemsCount" | "discloseLimits">,
  incoming: Pick<RunSummary, "harnessProblems" | "harnessProblemsCount" | "discloseLimits">,
): Partial<Pick<RunSummary, "harnessProblems" | "harnessProblemsCount" | "discloseLimits">> {
  const harnessProblems = mergeHarnessProblemLists(
    existing.harnessProblems,
    incoming.harnessProblems,
  );
  const hasCount =
    existing.harnessProblemsCount !== undefined || incoming.harnessProblemsCount !== undefined;
  const harnessProblemsCount = hasCount
    ? Math.max(
        harnessProblems?.length ?? 0,
        existing.harnessProblemsCount ?? 0,
        incoming.harnessProblemsCount ?? 0,
      )
    : undefined;
  const discloseLimits = existing.discloseLimits ?? incoming.discloseLimits;
  return {
    ...(harnessProblemsCount === undefined ? {} : { harnessProblemsCount }),
    ...(harnessProblems === undefined ? {} : { harnessProblems }),
    ...(discloseLimits === undefined ? {} : { discloseLimits }),
  };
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
    ...mergeHarnessSummaryFields(existing, incoming),
  };
}

function entityRefsFromSpan(
  repository: string | null,
  entityKind: string | null | undefined,
  entityId: string | null | undefined,
  webBaseUrl = DEFAULT_WEB_BASE_URL,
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
        url: `${webBaseUrl}/${repository}/pull/${id}`,
        headSha: "",
      },
    };
  }
  if (kind === "issue") {
    return {
      workItemRef: {
        provider: "github",
        id,
        url: `${webBaseUrl}/${repository}/issues/${id}`,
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
  readonly harnessProblemsCount?: number | undefined;
  readonly harnessProblems?: readonly string[] | undefined;
  readonly discloseLimits?: DiscloseLimitsConfig | undefined;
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
    hasResult: true,
    hasTranscript: true,
    eventCount: 1,
    workItemRef: input.refs?.workItemRef ?? null,
    changeRef: input.refs?.changeRef ?? null,
    runUrl: input.runUrl,
    deepLinks: input.runUrl ? [{ label: "GitHub Run", url: input.runUrl }] : [],
    ...(input.harnessProblemsCount === undefined
      ? {}
      : { harnessProblemsCount: input.harnessProblemsCount }),
    ...(input.harnessProblems === undefined ? {} : { harnessProblems: input.harnessProblems }),
    ...(input.discloseLimits === undefined ? {} : { discloseLimits: input.discloseLimits }),
  };
}

function toRecentRunSummary(
  rec: NonNullable<DashboardSnapshot["recentRuns"]>[number],
  webBaseUrl: string,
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
    refs: entityRefsFromSpan(repo, rec.entityKind, rec.entityId, webBaseUrl),
    runUrl: readTrimmedOrNull(rec.runUrl) ?? synthesizeRunUrl(repo, runId, webBaseUrl),
    harnessProblemsCount: rec.harnessProblemsCount,
    harnessProblems: rec.harnessProblems,
    discloseLimits: rec.discloseLimits,
  });
}

function collectRecentRunSummaries(
  snapshot: DashboardSnapshot,
  upsert: (summary: RunSummary) => void,
  webBaseUrl: string,
): void {
  for (const rec of snapshot.recentRuns ?? []) {
    const summary = toRecentRunSummary(rec, webBaseUrl);
    if (summary) upsert(summary);
  }
}

function toTraceSpanSummary(
  trace: DashboardSnapshot["traces"]["traces"][number],
  sp: DashboardSnapshot["traces"]["traces"][number]["spans"][number],
  webBaseUrl: string,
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
      webBaseUrl,
    ),
    runUrl: synthesizeRunUrl(repo, runId, webBaseUrl),
  });
}

function collectTraceRunSummaries(
  snapshot: DashboardSnapshot,
  upsert: (summary: RunSummary) => void,
  webBaseUrl: string,
): void {
  for (const trace of snapshot.traces?.traces ?? []) {
    for (const sp of trace.spans ?? []) {
      const summary = toTraceSpanSummary(trace, sp, webBaseUrl);
      if (summary) upsert(summary);
    }
  }
}

function toOffenderRunSummary(
  offender: NonNullable<
    DashboardSnapshot["bottlenecks"]["bottlenecks"][number]["topOffenders"]
  >[number],
  webBaseUrl: string,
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
    recordedAt: readTrimmedOrNull(offender.recordedAt),
    durationMs: offender.durationMs,
    runUrl: url || synthesizeRunUrl(repo, runId, webBaseUrl),
  });
}

function collectOffenderRunSummaries(
  snapshot: DashboardSnapshot,
  upsert: (summary: RunSummary) => void,
  webBaseUrl: string,
): void {
  for (const finding of snapshot.bottlenecks?.bottlenecks ?? []) {
    for (const offender of finding.topOffenders ?? []) {
      const summary = toOffenderRunSummary(offender, webBaseUrl);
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
  webBaseUrl?: string,
): Map<string, RunSummary> {
  const byRunId = new Map<string, RunSummary>();
  if (!snapshot) return byRunId;
  const baseUrl = normalizeWebBaseUrl(webBaseUrl ?? snapshot.collector?.webBaseUrl);

  const upsert = (summary: RunSummary): void => {
    if (!summary.runId || isSyntheticCycleRunId(summary.runId)) return;
    const prev = byRunId.get(summary.runId);
    byRunId.set(summary.runId, prev ? mergeRunSummary(prev, summary) : summary);
  };

  collectRecentRunSummaries(snapshot, upsert, baseUrl);
  collectTraceRunSummaries(snapshot, upsert, baseUrl);
  collectOffenderRunSummaries(snapshot, upsert, baseUrl);

  return byRunId;
}

export function extractSynthesizedHarnessFields(
  summary: RunSummary | null,
  latestEv: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const evProblems = extractHarnessProblems(latestEv);
  const entries = mergeHarnessProblemLists(summary?.harnessProblems, evProblems.entries);
  const hasCount = summary?.harnessProblemsCount !== undefined || evProblems.count !== undefined;
  const count = hasCount
    ? Math.max(entries?.length ?? 0, summary?.harnessProblemsCount ?? 0, evProblems.count ?? 0)
    : undefined;
  if (entries !== undefined) out.harnessProblems = entries;
  if (count !== undefined) out.harnessProblemsCount = count;
  const discloseLimits = summary?.discloseLimits ?? extractDiscloseLimits(latestEv);
  if (discloseLimits !== undefined) out.discloseLimits = discloseLimits;
  return out;
}

export function extractEventChangeRef(
  latestEv: Record<string, unknown> | undefined,
  repository: string | null,
  webBaseUrl = DEFAULT_WEB_BASE_URL,
): Record<string, unknown> | null {
  const ref =
    latestEv?.changeRef !== null &&
    typeof latestEv?.changeRef === "object" &&
    !Array.isArray(latestEv.changeRef)
      ? (latestEv.changeRef as Record<string, unknown>)
      : null;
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

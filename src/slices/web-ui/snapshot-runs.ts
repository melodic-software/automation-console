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

function mergeRunSummary(existing: RunSummary, incoming: RunSummary): RunSummary {
  const existingDur = existing.durationMs ?? 0;
  const incomingDur = incoming.durationMs ?? 0;
  const existingCost = existing.costUsd ?? 0;
  const incomingCost = incoming.costUsd ?? 0;
  return {
    runId: existing.runId,
    repository: existing.repository ?? incoming.repository,
    stage: existing.stage ?? incoming.stage,
    status: existing.status ?? incoming.status,
    harness: existing.harness ?? incoming.harness,
    model: existing.model ?? incoming.model,
    recordedAt:
      (existing.recordedAt ?? "") >= (incoming.recordedAt ?? "")
        ? (existing.recordedAt ?? incoming.recordedAt)
        : incoming.recordedAt,
    durationMs: incomingDur > existingDur ? incoming.durationMs : existing.durationMs,
    costUsd:
      existingCost > 0 || incomingCost > 0
        ? Math.round((existingCost + incomingCost) * 1_000_000) / 1_000_000
        : (existing.costUsd ?? incoming.costUsd),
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

  for (const rec of snapshot.recentRuns ?? []) {
    if (!rec || typeof rec !== "object") continue;
    const runId = typeof rec.runId === "string" ? rec.runId.trim() : "";
    if (!runId) continue;
    const repo =
      typeof rec.repository === "string" && rec.repository.trim() ? rec.repository.trim() : null;
    const runUrl =
      typeof rec.runUrl === "string" && rec.runUrl.trim()
        ? rec.runUrl.trim()
        : synthesizeRunUrl(repo, runId);
    const refs = entityRefsFromSpan(repo, rec.entityKind, rec.entityId);
    upsert({
      runId,
      repository: repo,
      stage: rec.stage ?? null,
      status: rec.status ?? null,
      harness: rec.harness ?? null,
      model: rec.model ?? null,
      recordedAt: rec.recordedAt ?? null,
      durationMs: typeof rec.durationMs === "number" ? rec.durationMs : null,
      costUsd: typeof rec.costUsd === "number" ? rec.costUsd : null,
      hasResult: false,
      hasTranscript: false,
      eventCount: 1,
      workItemRef: refs.workItemRef,
      changeRef: refs.changeRef,
      runUrl,
      deepLinks: runUrl ? [{ label: "GitHub Run", url: runUrl }] : [],
    });
  }

  for (const trace of snapshot.traces?.traces ?? []) {
    for (const sp of trace.spans ?? []) {
      const runId = typeof sp.runId === "string" ? sp.runId.trim() : "";
      if (!runId) continue;
      const repo =
        typeof sp.repository === "string" && sp.repository.trim() ? sp.repository.trim() : null;
      const runUrl = synthesizeRunUrl(repo, runId);
      const refs = entityRefsFromSpan(
        repo,
        sp.entityKind ?? trace.entityKind,
        sp.entityId ?? trace.entityId,
      );
      upsert({
        runId,
        repository: repo,
        stage: sp.stage || sp.lane || null,
        status: sp.status || null,
        harness: null,
        model: null,
        recordedAt: sp.recordedAt || null,
        durationMs: typeof sp.durationMs === "number" ? sp.durationMs : null,
        costUsd: null,
        hasResult: false,
        hasTranscript: false,
        eventCount: 1,
        workItemRef: refs.workItemRef,
        changeRef: refs.changeRef,
        runUrl,
        deepLinks: runUrl ? [{ label: "GitHub Run", url: runUrl }] : [],
      });
    }
  }

  for (const finding of snapshot.bottlenecks?.bottlenecks ?? []) {
    for (const offender of finding.topOffenders ?? []) {
      const url = typeof offender.url === "string" ? offender.url.trim() : "";
      const match = RUN_URL_ID_RE.exec(url);
      const runId = match?.[1];
      if (!runId) continue;
      const repo =
        offender.repository && offender.repository !== "unknown" ? offender.repository : null;
      upsert({
        runId,
        repository: repo,
        stage: offender.job || null,
        status: "completed",
        harness: null,
        model: null,
        recordedAt: snapshot.bottlenecks.observedAt || null,
        durationMs: offender.durationMs,
        costUsd: null,
        hasResult: false,
        hasTranscript: false,
        eventCount: 1,
        workItemRef: null,
        changeRef: null,
        runUrl: url || synthesizeRunUrl(repo, runId),
        deepLinks: url ? [{ label: "GitHub Run", url }] : [],
      });
    }
  }

  return byRunId;
}

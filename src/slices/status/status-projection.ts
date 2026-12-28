import type { PrSnapshotIR } from "../../shared/contracts/index.ts";
import { escapeTableCell, formatSchemaJson } from "../../shared/ndjson-format.ts";
import { observedReviewChecks } from "../../shared/review-checks.ts";
import { DEFAULT_MAX_CONCURRENT, PR_AGE_WARN_MS } from "../../shared/thresholds.ts";
import type { FleetStatusReport, RepoFleetStatus, RepoSnapshotInput } from "../../shared/types.ts";
import { reduceWatchPrState } from "../watch-pr/index.ts";

function isDefaultBaseRef(baseRef: string, defaultBranch?: string): boolean {
  const lower = baseRef.trim().toLowerCase();
  const explicitDefault = defaultBranch?.trim().toLowerCase();
  if (explicitDefault) return lower === explicitDefault;
  return lower === "main" || lower === "master" || lower === "develop";
}

function comparePrOrder(a: PrSnapshotIR, b: PrSnapshotIR): number {
  return Number(a.isDraft) - Number(b.isDraft) || a.number - b.number;
}

function orderPrsForFrontier(
  prs: readonly PrSnapshotIR[],
  defaultBranch?: string,
): readonly PrSnapshotIR[] {
  const isStacked = (pr: PrSnapshotIR) => Number(!isDefaultBaseRef(pr.baseRef, defaultBranch));
  return [...prs].sort((a, b) => isStacked(a) - isStacked(b) || comparePrOrder(a, b));
}

function readPrAgeMs(
  item: { readonly createdAt?: string | undefined; readonly updatedAt?: string | undefined },
  refMs: number,
): number | null {
  const rawTs = item.createdAt ?? item.updatedAt;
  if (!rawTs) return null;
  const tsMs = Date.parse(rawTs);
  return Number.isFinite(tsMs) ? Math.max(0, refMs - tsMs) : null;
}

function computePrAgeStats(
  snap: RepoSnapshotInput,
  fallbackObservedAt: string,
): { readonly oldestPrAgeMs: number | null; readonly stalePrCount: number } {
  const timestamps = snap.prTimestamps ?? [];
  const refMs = Date.parse(snap.observedAt || fallbackObservedAt);
  if (timestamps.length === 0 || !Number.isFinite(refMs)) {
    return { oldestPrAgeMs: null, stalePrCount: 0 };
  }
  const draftNumbers = new Set(snap.prs.filter((pr) => Boolean(pr.isDraft)).map((pr) => pr.number));
  let oldestPrAgeMs: number | null = null;
  let stalePrCount = 0;
  for (const item of timestamps) {
    if (draftNumbers.has(item.number)) continue;
    const ageMs = readPrAgeMs(item, refMs);
    if (ageMs === null) continue;
    if (oldestPrAgeMs === null || ageMs > oldestPrAgeMs) oldestPrAgeMs = ageMs;
    if (ageMs >= PR_AGE_WARN_MS) stalePrCount += 1;
  }
  return { oldestPrAgeMs, stalePrCount };
}

export interface ComputeFleetStatusOptions {
  readonly observedAt?: string;
}

export interface RenderStatusOptions {
  readonly pretty?: boolean;
  readonly ndjson?: boolean;
}

function resolveRepoFrontierPr(snap: RepoSnapshotInput, frontierPr: number | null): number | null {
  if (snap.stale) return null;
  const blockedByGap = snap.gaps?.some(
    (g) => g.source === "Pull requests" || (frontierPr !== null && g.pr === frontierPr),
  );
  return blockedByGap ? null : frontierPr;
}

function buildOptionalRepoSignals(
  snap: RepoSnapshotInput,
  ageStats: { readonly oldestPrAgeMs: number | null; readonly stalePrCount: number },
): Partial<RepoFleetStatus> {
  return {
    ...(snap.stale ? { stale: true } : {}),
    ...(snap.lastSuccessAt ? { lastSuccessAt: snap.lastSuccessAt } : {}),
    ...(snap.defaultLimit ? { defaultLimit: true } : {}),
    ...(snap.gaps?.length ? { gaps: snap.gaps } : {}),
    ...(ageStats.oldestPrAgeMs === null ? {} : { oldestPrAgeMs: ageStats.oldestPrAgeMs }),
    ...(ageStats.stalePrCount > 0 ? { stalePrCount: ageStats.stalePrCount } : {}),
    ...(snap.prTimestamps && snap.prTimestamps.length > 0
      ? { prTimestamps: snap.prTimestamps }
      : {}),
    ...(snap.prSignals && snap.prSignals.length > 0 ? { prSignals: snap.prSignals } : {}),
    ...(snap.workStatusIssues && snap.workStatusIssues.length > 0
      ? { workStatusIssues: snap.workStatusIssues }
      : {}),
    ...(snap.unattendedMergeDemotions && snap.unattendedMergeDemotions.length > 0
      ? { unattendedMergeDemotions: snap.unattendedMergeDemotions }
      : {}),
  };
}

function projectSingleRepoStatus(snap: RepoSnapshotInput, observedAt: string): RepoFleetStatus {
  const state = reduceWatchPrState(
    null,
    orderPrsForFrontier(snap.prs, snap.defaultBranch),
    snap.observedAt,
  );
  const verdicts = state.frontier.verdicts.map((v) => {
    const missing = snap.gaps?.filter((gap) => gap.pr === v.number);
    if (v.status !== "READY" || (!snap.stale && !missing?.length)) return v;
    return Object.freeze({
      number: v.number,
      headSha: v.headSha,
      status: "WAITING" as const,
      exitCode: 6 as const,
      pendingChecks: snap.stale ? ["Snapshot out of date"] : (missing ?? []).map((g) => g.reason),
      ownerGatePending: false,
    });
  });
  const ageStats = computePrAgeStats(snap, observedAt);
  return Object.freeze({
    repository: `${snap.owner}/${snap.repo}`,
    observedAt: snap.observedAt,
    ...buildOptionalRepoSignals(snap, ageStats),
    ...observedReviewChecks(snap.prs),
    prCount: verdicts.length,
    readyCount: verdicts.filter((v) => v.status === "READY").length,
    waitingCount: verdicts.filter((v) => v.status === "WAITING").length,
    blockedCount: verdicts.filter((v) => v.status === "BLOCKED").length,
    frontierPr: resolveRepoFrontierPr(snap, state.frontier.frontierPr),
    ciRegressions: state.ciRegressions,
    ownerGatePendingPrs: state.ownerGatePendingPrs,
    draftPrNumbers: snap.prs.filter((pr) => pr.isDraft).map((pr) => pr.number),
    openReadyIssues: snap.openReadyIssues ?? 0,
    activeWipSlots: snap.activeWipSlots ?? 0,
    maxConcurrent: snap.maxConcurrent ?? DEFAULT_MAX_CONCURRENT,
    verdicts,
  });
}

export function computeFleetStatus(
  repoSnapshots: readonly RepoSnapshotInput[],
  options: ComputeFleetStatusOptions = {},
): FleetStatusReport {
  const observedAt = options.observedAt ?? repoSnapshots[0]?.observedAt ?? new Date().toISOString();
  const sorted = [...repoSnapshots].sort((a, b) =>
    `${a.owner}/${a.repo}`.localeCompare(`${b.owner}/${b.repo}`),
  );

  const repositories: RepoFleetStatus[] = [];
  let totalPrs = 0;
  let readyPrs = 0;
  let waitingPrs = 0;
  let blockedPrs = 0;
  let ciRegressions = 0;
  let ownerGatePendingPrs = 0;

  for (const snap of sorted) {
    const repoStatus = projectSingleRepoStatus(snap, observedAt);
    repositories.push(repoStatus);
    totalPrs += repoStatus.prCount;
    readyPrs += repoStatus.readyCount;
    waitingPrs += repoStatus.waitingCount;
    blockedPrs += repoStatus.blockedCount;
    ciRegressions += repoStatus.ciRegressions.length;
    ownerGatePendingPrs += repoStatus.ownerGatePendingPrs.length;
  }

  return Object.freeze({
    schemaVersion: 1 as const,
    observedAt,
    summary: Object.freeze({
      repoCount: repositories.length,
      totalPrs,
      readyPrs,
      waitingPrs,
      blockedPrs,
      ciRegressions,
      ownerGatePendingPrs,
    }),
    repositories: Object.freeze(repositories),
  });
}

export function renderStatusOutput(
  report: FleetStatusReport,
  options: RenderStatusOptions = {},
): string {
  if (!options.pretty) {
    return formatSchemaJson({ kind: "status", ...report }, { ndjson: Boolean(options.ndjson) });
  }
  const lines = [
    "### Repository status",
    "",
    `Observed: \`${report.observedAt}\` | Repos: \`${report.summary.repoCount}\` | PRs: \`${report.summary.totalPrs}\` (\`${report.summary.readyPrs}\` ready, \`${report.summary.waitingPrs}\` waiting, \`${report.summary.blockedPrs}\` blocked)`,
    "",
    "| Repository | PRs | Next PR | Ready / Wait / Blocked | CI Regressions | PRs / limit |",
    "| --- | --- | --- | --- | --- | --- |",
  ];
  for (const repo of report.repositories) {
    const frontier = repo.frontierPr === null ? "Unknown" : `#${repo.frontierPr}`;
    lines.push(
      `| ${escapeTableCell(repo.repository)} | ${repo.prCount} | ${frontier} | ${repo.readyCount} / ${repo.waitingCount} / ${repo.blockedCount} | ${repo.ciRegressions.length} | ${repo.activeWipSlots}/${repo.maxConcurrent} |`,
    );
  }
  if (report.repositories.length === 0) {
    lines.push("| _none_ | 0 | n/a | 0 / 0 / 0 | 0 | 0/0 |");
  }
  return `${lines.join("\n")}\n`;
}

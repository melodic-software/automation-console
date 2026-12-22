/**
 * Pure open-PR age and blocked-PR bottleneck finders for `slices/bottlenecks`.
 * Zero I/O.
 */

import { PR_AGE_HIGH_MS, PR_AGE_LOW_MS, PR_AGE_WARN_MS } from "../../shared/thresholds.ts";
import type {
  BottleneckFinding,
  FleetStatusReport,
  PrTimestampInput,
  RepoSnapshotInput,
} from "../../shared/types.ts";
import { collapseDuplicateReasons } from "./perf-offenders.ts";

const MS_PER_HOUR = 3_600_000;

function resolvePrAgeSeverity(ageMs: number, isDraft: boolean): BottleneckFinding["severity"] {
  if (isDraft) return "low";
  if (ageMs >= PR_AGE_HIGH_MS) return "high";
  return ageMs >= PR_AGE_WARN_MS ? "medium" : "low";
}

function buildPrAgeFinding(
  repoKey: string,
  ts: PrTimestampInput,
  refMs: number,
  draftPrKeys: ReadonlySet<string>,
): BottleneckFinding | null {
  const createdMs = Date.parse(ts.createdAt ?? ts.updatedAt ?? "");
  if (!Number.isFinite(createdMs)) return null;
  const ageMs = Math.max(0, refMs - createdMs);
  if (ageMs < PR_AGE_LOW_MS) return null;
  const isDraft = draftPrKeys.has(`${repoKey}#${ts.number}`);
  const hours = Math.round(ageMs / MS_PER_HOUR);
  const ageText = hours >= 48 ? `${(hours / 24).toFixed(1)}d` : `${hours}h`;
  const prLabel = isDraft ? `PR #${ts.number} (draft)` : `PR #${ts.number}`;
  return Object.freeze({
    id: `pr-age-${repoKey}-${ts.number}`,
    category: "pr-age" as const,
    severity: resolvePrAgeSeverity(ageMs, isDraft),
    repository: repoKey,
    summary: `${prLabel} has been open for ${ageText}`,
    metricValue: ageMs,
  });
}

/** Collect open-PR age alerts and track draft PR keys for a single repository snapshot. */
export function collectPrAgeFindingsForSnap(
  snap: RepoSnapshotInput,
  observedAt: string,
  draftPrKeys: Set<string>,
  findings: BottleneckFinding[],
): void {
  const repoKey = `${snap.owner}/${snap.repo}`;
  for (const pr of snap.prs) {
    if (pr.isDraft) draftPrKeys.add(`${repoKey}#${pr.number}`);
  }
  const refMs = Date.parse(snap.observedAt || observedAt);
  if (!Number.isFinite(refMs)) return;
  for (const ts of snap.prTimestamps ?? []) {
    const finding = buildPrAgeFinding(repoKey, ts, refMs, draftPrKeys);
    if (finding) findings.push(finding);
  }
}

function resolveBlockedSeverity(tier: string, isDraft: boolean): BottleneckFinding["severity"] {
  if (isDraft) return "low";
  return tier === "conflicts" || tier === "ci" ? "high" : "medium";
}

function buildBlockedPrFinding(
  repository: string,
  verdict: FleetStatusReport["repositories"][number]["verdicts"][number],
  draftPrKeys: ReadonlySet<string>,
): BottleneckFinding | null {
  if (verdict.status !== "BLOCKED") return null;
  const isDraft =
    draftPrKeys.has(`${repository}#${verdict.number}`) ||
    verdict.reasons.includes("PR is still a draft");
  const reasonText = collapseDuplicateReasons(verdict.reasons);
  const prLabel = isDraft ? `PR #${verdict.number} (draft)` : `PR #${verdict.number}`;
  return Object.freeze({
    id: `pr-blocked-${repository}-${verdict.number}`,
    category: isDraft ? ("draft-pr" as const) : ("pr-blocker" as const),
    severity: resolveBlockedSeverity(verdict.tier, isDraft),
    repository,
    summary: `${prLabel} blocked on ${verdict.tier}: ${reasonText}`,
    metricValue: verdict.exitCode,
  });
}

/** Collect blocked-PR and draft-PR findings across the computed fleet status report. */
export function collectBlockedPrFindings(
  fleet: FleetStatusReport,
  draftPrKeys: ReadonlySet<string>,
  findings: BottleneckFinding[],
): void {
  for (const repo of fleet.repositories) {
    for (const verdict of repo.verdicts) {
      const finding = buildBlockedPrFinding(repo.repository, verdict, draftPrKeys);
      if (finding) findings.push(finding);
    }
  }
}

/**
 * Pure closed-PR and open-PR CI-hold event mappers for `slices/daemon`.
 */

import {
  hasRevertedLabel,
  isExplicitRevertTitle,
  isFixForwardTitle,
} from "../../shared/kpi-types.ts";
import { DEFAULT_ORG_REGISTRY } from "../../shared/registry-defaults.ts";
import type { RepoSnapshotInput } from "../../shared/types.ts";
import { parseIsoMs } from "./artifact-timing.ts";

const AUTONOMOUS_BRANCH_PREFIXES: readonly string[] = Object.freeze([
  "automation/",
  "investigation/",
  "dependabot/",
  "release/",
  "version-bump/",
  "sync-standards/",
  "chore/standards-sync",
  "chore/sweep-simplify",
]);

const MANUAL_INTERVENTION_LABELS = new Set([
  "needs-human",
  "do-not-merge",
  "provenance: signal",
  "provenance: untrusted",
  "needs-owner-decision",
  "manual-merge",
  "human-assisted",
]);

export interface MapClosedPrsOptions {
  readonly investigationBranchPrefix?: string | undefined;
  readonly trustedBotLogins?: ReadonlySet<string> | undefined;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function extractLabelNames(labels: unknown): string[] {
  if (!Array.isArray(labels)) return [];
  const names: string[] = [];
  for (const entry of labels) {
    if (typeof entry === "string") {
      const trimmed = entry.trim().toLowerCase();
      if (trimmed) names.push(trimmed);
    } else {
      const rec = asRecord(entry);
      if (typeof rec?.name === "string") {
        const trimmed = rec.name.trim().toLowerCase();
        if (trimmed) names.push(trimmed);
      }
    }
  }
  return names;
}

function extractMergeProvenance(pr: Record<string, unknown>): Record<string, unknown> {
  const base = asRecord(pr.base);
  const baseBranch = typeof base?.ref === "string" ? base.ref.trim() : "";
  const mergeCommitSha = typeof pr.merge_commit_sha === "string" ? pr.merge_commit_sha.trim() : "";
  return {
    ...(baseBranch ? { baseBranch } : {}),
    ...(mergeCommitSha ? { mergeCommitSha } : {}),
  };
}

function extractDirectDevExFields(
  pr: Record<string, unknown>,
  createdMs: number | null,
  mergedMs: number,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const approvedMs = parseIsoMs(pr.approved_at ?? pr.first_green_review_at);
  if (
    approvedMs !== null &&
    createdMs !== null &&
    approvedMs >= createdMs &&
    mergedMs >= approvedMs
  ) {
    out.pushToApprovalMs = approvedMs - createdMs;
    out.approvalToMergeMs = mergedMs - approvedMs;
  }
  const releasedMs = parseIsoMs(pr.released_at);
  if (releasedMs !== null && releasedMs >= mergedMs) {
    out.mergeToReleaseMs = releasedMs - mergedMs;
  }
  const rawRounds = pr.review_rounds ?? pr.reviewRounds;
  if (typeof rawRounds === "number" && Number.isFinite(rawRounds) && rawRounds >= 0) {
    out.reviewRounds = Math.round(rawRounds);
  }
  return out;
}

function classifyPrAutonomy(
  pr: Record<string, unknown>,
  branchPrefixes: readonly string[],
  trustedBots: ReadonlySet<string>,
  labelNames: readonly string[],
) {
  const headRef = typeof asRecord(pr.head)?.ref === "string" ? String(asRecord(pr.head)?.ref) : "";
  const author = asRecord(pr.user);
  const authorType = typeof author?.type === "string" ? String(author.type) : "";
  const authorLogin = typeof author?.login === "string" ? String(author.login).toLowerCase() : "";
  const hasHumanAuthoredLabel = labelNames.includes("human-authored");
  const hasManualIntervention =
    (typeof pr.manual_intervention === "boolean" && pr.manual_intervention) ||
    labelNames.some((name) => MANUAL_INTERVENTION_LABELS.has(name));
  const isAutomationOrBotPr =
    branchPrefixes.some((prefix) => headRef.startsWith(prefix)) ||
    authorType === "Bot" ||
    authorLogin.endsWith("[bot]") ||
    trustedBots.has(authorLogin);
  const laneEligible = isAutomationOrBotPr && !hasHumanAuthoredLabel;
  return {
    laneEligible,
    humanAuthored: !laneEligible,
    autonomous: laneEligible && !hasManualIntervention,
    hasManualIntervention,
  };
}

function appendSingleClosedPrEvents(
  pr: Record<string, unknown>,
  ctx: {
    readonly repoKey: string;
    readonly branchPrefixes: readonly string[];
    readonly trustedBots: ReadonlySet<string>;
  },
  out: Record<string, unknown>[],
): void {
  const mergedMs = parseIsoMs(pr?.merged_at);
  if (mergedMs === null) return;
  const createdMs = parseIsoMs(pr?.created_at);
  const createdAt = typeof pr.created_at === "string" ? pr.created_at : undefined;
  const mergedAt = String(pr.merged_at);
  if (createdMs !== null && mergedMs >= createdMs) {
    out.push(
      Object.freeze({
        kind: "e2e-lead-time",
        repository: ctx.repoKey,
        prNumber: pr.number,
        leadTimeMs: mergedMs - createdMs,
        recordedAt: mergedAt,
      }),
    );
  }
  const labelNames = extractLabelNames(pr.labels);
  const autonomy = classifyPrAutonomy(pr, ctx.branchPrefixes, ctx.trustedBots, labelNames);
  const title = typeof pr.title === "string" ? pr.title : "";
  const explicitRevert = isExplicitRevertTitle(title);
  const labeledRevert = hasRevertedLabel(labelNames);
  const reverted = explicitRevert || labeledRevert;
  out.push(
    Object.freeze({
      kind: "pr-merge",
      repository: ctx.repoKey,
      prNumber: pr.number,
      ...(title ? { title } : {}),
      ...(createdAt ? { createdAt } : {}),
      mergedAt,
      autonomous: autonomy.autonomous,
      laneEligible: autonomy.laneEligible,
      humanAuthored: autonomy.humanAuthored,
      ...(autonomy.hasManualIntervention ? { manualIntervention: true } : {}),
      reverted,
      explicitRevert,
      labeledRevert,
      fixForward: !reverted && isFixForwardTitle(title),
      ...extractMergeProvenance(pr),
      ...extractDirectDevExFields(pr, createdMs, mergedMs),
      recordedAt: mergedAt,
    }),
  );
}

/**
 * Map recently closed/merged PRs into `e2e-lead-time` and `pr-merge` KPI events,
 * distinguishing lane-eligible automation/bot PRs from human-authored PRs,
 * explicit/labeled reverts from revert-tooling titles, and `fix:` fix-forwards.
 */
export function mapClosedPrsToEvents(
  pulls: readonly Record<string, unknown>[],
  repoKey: string,
  options: MapClosedPrsOptions = {},
): Record<string, unknown>[] {
  const trustedBots = options.trustedBotLogins ?? DEFAULT_ORG_REGISTRY.trustedBotLogins;
  const customPrefix = options.investigationBranchPrefix?.trim();
  const branchPrefixes = customPrefix
    ? [...AUTONOMOUS_BRANCH_PREFIXES, customPrefix]
    : AUTONOMOUS_BRANCH_PREFIXES;
  const ctx = { repoKey, branchPrefixes, trustedBots };
  const out: Record<string, unknown>[] = [];
  for (const pr of pulls) appendSingleClosedPrEvents(pr, ctx, out);
  return out;
}

/**
 * Emit `pr-ci-hold` events derived from live open PR snapshots when OTel artifacts do not supply them.
 */
export function buildSnapshotPrCiHoldEvents(
  snapshots: readonly RepoSnapshotInput[],
  observedAt: string,
  coveredKeys?: ReadonlySet<string>,
): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const snap of snapshots) {
    const repoKey = `${snap.owner}/${snap.repo}`;
    for (const pr of snap.prs) {
      if (coveredKeys?.has(`${repoKey}#${pr.number}`) || coveredKeys?.has(`*#${pr.number}`)) {
        continue;
      }
      const failingChecks = pr.checks.filter((c) => c.state === "FAILURE").length;
      const held = failingChecks > 0;
      out.push(
        Object.freeze({
          kind: "pr-ci-hold",
          repository: repoKey,
          prNumber: pr.number,
          held,
          holdCount: held ? 1 : 0,
          recheckCount: pr.hadPreviousPassingCi && failingChecks > 0 ? 1 : 0,
          recordedAt: observedAt,
        }),
      );
    }
  }
  return out;
}

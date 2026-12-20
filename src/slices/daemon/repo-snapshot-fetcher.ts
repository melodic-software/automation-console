/**
 * Conditional-ETag REST + GraphQL PR snapshot fetcher for `slices/daemon`.
 */

import { parseGitHubPrSnapshot } from "../../shared/contracts/index.ts";
import { prepareRawPrSnapshotPayload } from "../../shared/pr-normalization.ts";
import type {
  CoverageGap,
  MonitoredRepoConfig,
  PrTimestampInput,
  RepoConventionSummary,
  RepoSnapshotInput,
} from "../../shared/types.ts";
import { deduplicateLatestCheckRuns } from "./check-run-dedupe.ts";
import { extractCommitRollupSignals, mergeCommitStatusChecks } from "./commit-status-contexts.ts";
import { runWithConcurrency } from "./concurrency.ts";
import type { GitHubEtagClient } from "./github-etag-client.ts";
import { slimPullDetail, slimPullReviews } from "./github-payload-slim.ts";
import { fetchOpenIssueSignals } from "./issue-signals.ts";
import {
  fetchGatedOpenPrsGraphql,
  fetchPaginatedCheckRuns,
  fetchPaginatedOpenPulls,
} from "./pr-fetch-helpers.ts";

export { deduplicateLatestCheckRuns };

const PR_CHECK_CONCURRENCY = 6;

function normalizeRestMergeable(
  prDetail: Record<string, unknown> | null | undefined,
): "MERGEABLE" | "CONFLICTING" | "UNKNOWN" {
  if (!prDetail || typeof prDetail !== "object") return "UNKNOWN";
  const mergeableState =
    typeof prDetail.mergeable_state === "string" ? prDetail.mergeable_state.toLowerCase() : "";
  if (mergeableState === "dirty") return "CONFLICTING";
  if (typeof prDetail.mergeable === "boolean") {
    return prDetail.mergeable ? "MERGEABLE" : "CONFLICTING";
  }
  return "UNKNOWN";
}

function deriveRestReviewDecision(
  prDetail: Record<string, unknown> | null | undefined,
  rawReviews: readonly Record<string, unknown>[],
): string {
  const latestByUser = new Map<string, string>();
  for (const rev of rawReviews) {
    const login =
      rev?.user && typeof rev.user === "object"
        ? (rev.user as Record<string, unknown>).login
        : null;
    const state = typeof rev?.state === "string" ? rev.state.toUpperCase() : "";
    if (
      typeof login === "string" &&
      (state === "APPROVED" || state === "CHANGES_REQUESTED" || state === "DISMISSED")
    ) {
      latestByUser.set(login, state);
    }
  }
  const states = [...latestByUser.values()];
  if (states.includes("CHANGES_REQUESTED")) return "CHANGES_REQUESTED";
  const reqReviewers = Array.isArray(prDetail?.requested_reviewers)
    ? prDetail.requested_reviewers.length
    : 0;
  const reqTeams = Array.isArray(prDetail?.requested_teams) ? prDetail.requested_teams.length : 0;
  if (reqReviewers > 0 || reqTeams > 0) return "REVIEW_REQUIRED";
  if (states.includes("APPROVED")) return "APPROVED";
  return "";
}

/**
 * Fetch open PR snapshots for one repository via conditional ETag GitHub REST calls
 * enriched with GraphQL mergeability, review decision, and unresolved threads.
 */
export async function fetchRepoSnapshot(
  client: GitHubEtagClient,
  target: MonitoredRepoConfig,
  observedAt: string,
  convention?: RepoConventionSummary,
  onWarning?: (message: string) => void,
): Promise<RepoSnapshotInput> {
  const { owner, repo } = target;
  const gaps: CoverageGap[] = [];
  const { pulls: rawPulls, allFromCache: allPullsFromCache } = await fetchPaginatedOpenPulls(
    client,
    owner,
    repo,
    gaps,
  );
  const graphqlByNumber = await fetchGatedOpenPrsGraphql({
    client,
    owner,
    repo,
    rawPulls,
    allPullsFromCache,
    gaps,
  });

  const seenNumbers = new Set<number>();
  const validPulls: Array<{
    readonly pr: Record<string, unknown>;
    readonly number: number;
    readonly sha: string;
    readonly baseRef: string;
  }> = [];
  const prTimestamps: PrTimestampInput[] = [];
  for (const pr of rawPulls) {
    const head = pr?.head as Record<string, unknown> | undefined;
    const base = pr?.base as Record<string, unknown> | undefined;
    const sha = head?.sha;
    if (
      typeof pr?.number !== "number" ||
      typeof sha !== "string" ||
      !sha ||
      seenNumbers.has(pr.number)
    ) {
      gaps.push({ source: "Pull requests", reason: "Invalid or duplicate PR" });
      continue;
    }
    seenNumbers.add(pr.number);
    if (typeof pr.created_at === "string" || typeof pr.updated_at === "string") {
      prTimestamps.push(
        Object.freeze({
          number: pr.number,
          ...(typeof pr.created_at === "string" ? { createdAt: pr.created_at } : {}),
          ...(typeof pr.updated_at === "string" ? { updatedAt: pr.updated_at } : {}),
        }),
      );
    }
    validPulls.push({
      pr,
      number: pr.number,
      sha,
      baseRef:
        (typeof base?.ref === "string" ? base.ref : undefined) ?? target.defaultBranch ?? "main",
    });
  }

  const prResults = await runWithConcurrency(validPulls, PR_CHECK_CONCURRENCY, async (item) => {
    const { pr, number, sha, baseRef } = item;
    const prGaps: CoverageGap[] = [];
    const incomplete = (source: string, reason: string) =>
      prGaps.push({ source, pr: number, reason });

    const rawCheckRuns = await fetchPaginatedCheckRuns(client, owner, repo, sha, (reason) =>
      incomplete("Checks", reason),
    );
    const checkRuns = deduplicateLatestCheckRuns(rawCheckRuns);

    const record = graphqlByNumber.get(number);
    const sameHead = record?.headRefOid === sha;
    if (record && !sameHead) incomplete("Reviews", "PR head changed or could not be verified");
    const gqlNode = sameHead ? record : undefined;
    let mergeable =
      typeof gqlNode?.mergeable === "string" ? gqlNode.mergeable : normalizeRestMergeable(pr);
    let reviewDecision = typeof gqlNode?.reviewDecision === "string" ? gqlNode.reviewDecision : "";
    const gqlThreads = (
      gqlNode as { reviewThreads?: { nodes?: Record<string, unknown>[] } } | undefined
    )?.reviewThreads?.nodes;
    const reviewThreads = Array.isArray(gqlThreads) ? gqlThreads : [];

    if (gqlNode) {
      const connection = gqlNode.reviewThreads as
        | { pageInfo?: { hasNextPage?: boolean } }
        | undefined;
      if (
        !Array.isArray(gqlThreads) ||
        connection?.pageInfo?.hasNextPage === undefined ||
        connection.pageInfo.hasNextPage ||
        reviewThreads.some((thread) => !thread)
      )
        incomplete("Threads", `Review threads incomplete (${reviewThreads.length} read)`);
    }
    if (!record) {
      incomplete("Threads", "Review threads unavailable · REST fallback");
      const detailRes = await client.getJson<Record<string, unknown>>(
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${number}`,
        { project: slimPullDetail },
      );
      const detail =
        detailRes.data && typeof detailRes.data === "object" && !Array.isArray(detailRes.data)
          ? detailRes.data
          : null;
      mergeable = normalizeRestMergeable(detail);
      const reviewsRes = await client.getJson<Record<string, unknown>[]>(
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls/${number}/reviews?per_page=100`,
        { project: slimPullReviews },
      );
      const rawReviews = Array.isArray(reviewsRes.data) ? reviewsRes.data : [];
      if (
        reviewsRes.hasNextPage ||
        (reviewsRes.hasNextPage === undefined && rawReviews.length >= 100)
      ) {
        incomplete("Reviews", `Only ${rawReviews.length} reviews read`);
        reviewDecision = "";
      } else reviewDecision = deriveRestReviewDecision(detail, rawReviews);
    }

    const rollupSignals = extractCommitRollupSignals(record, sha);
    const liveChecks = await mergeCommitStatusChecks({
      client,
      owner,
      repo,
      sha,
      existingChecks: checkRuns.map((c) => ({
        name: c.name,
        status: c.status,
        conclusion: c.conclusion,
      })),
      rollupSignals,
      onIncompleteChecks: (reason) => incomplete("Checks", reason),
    });

    const parsedPr = parseGitHubPrSnapshot(
      prepareRawPrSnapshotPayload({
        number,
        headSha: sha,
        baseRef,
        state: "OPEN",
        isDraft: Boolean(pr.draft),
        mergeable,
        reviewDecision,
        checks: liveChecks,
        reviewThreads,
        priorCommitRollups: rollupSignals.priorCommitRollups,
      }),
    );
    return { parsedPr, prGaps };
  });

  const prs = prResults.map((r) => r.parsedPr);
  for (const r of prResults) {
    gaps.push(...r.prGaps);
  }

  const { openReadyIssues, unattendedMergeDemotions } = await fetchOpenIssueSignals(
    client,
    owner,
    repo,
    gaps,
    onWarning,
  );

  const conventionMax =
    typeof convention?.conwipHighWater === "number" &&
    Number.isFinite(convention.conwipHighWater) &&
    convention.conwipHighWater > 0
      ? Math.trunc(convention.conwipHighWater)
      : undefined;
  const maxConcurrent = target.maxConcurrent ?? conventionMax ?? 4;
  const usesDefaultLimit = target.maxConcurrent === undefined && conventionMax === undefined;

  return Object.freeze({
    owner,
    repo,
    observedAt,
    prs: Object.freeze(prs),
    ...(prTimestamps.length > 0 ? { prTimestamps: Object.freeze(prTimestamps) } : {}),
    openReadyIssues,
    activeWipSlots: prs.length,
    maxConcurrent,
    ...(usesDefaultLimit ? { defaultLimit: true } : {}),
    ...(gaps.length ? { gaps: Object.freeze(gaps) } : {}),
    ...(convention ? { convention } : {}),
    ...(unattendedMergeDemotions.length > 0 ? { unattendedMergeDemotions } : {}),
  });
}

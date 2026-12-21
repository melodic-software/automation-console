/**
 * Conditional-ETag REST + GraphQL PR snapshot fetcher for `slices/daemon`.
 */

import { parseGitHubPrSnapshot } from "../../shared/contracts/index.ts";
import { prepareRawPrSnapshotPayload } from "../../shared/pr-normalization.ts";
import { DEFAULT_MAX_CONCURRENT } from "../../shared/thresholds.ts";
import type {
  CoverageGap,
  MonitoredRepoConfig,
  OrgRegistrySnapshot,
  PrTimestampInput,
  RepoCapabilities,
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

const DECISIVE_REVIEW_STATES = new Set(["APPROVED", "CHANGES_REQUESTED", "DISMISSED"]);

function readReviewAuthorLogin(rev: Record<string, unknown>): string | null {
  if (!rev?.user || typeof rev.user !== "object") return null;
  const login = (rev.user as Record<string, unknown>).login;
  return typeof login === "string" ? login : null;
}

function hasRequestedReviewers(prDetail: Record<string, unknown> | null | undefined): boolean {
  const reqReviewers = Array.isArray(prDetail?.requested_reviewers)
    ? prDetail.requested_reviewers.length
    : 0;
  const reqTeams = Array.isArray(prDetail?.requested_teams) ? prDetail.requested_teams.length : 0;
  return reqReviewers > 0 || reqTeams > 0;
}

function deriveRestReviewDecision(
  prDetail: Record<string, unknown> | null | undefined,
  rawReviews: readonly Record<string, unknown>[],
): string {
  const latestByUser = new Map<string, string>();
  for (const rev of rawReviews) {
    const login = readReviewAuthorLogin(rev);
    const state = typeof rev?.state === "string" ? rev.state.toUpperCase() : "";
    if (login && DECISIVE_REVIEW_STATES.has(state)) {
      latestByUser.set(login, state);
    }
  }
  const states = [...latestByUser.values()];
  if (states.includes("CHANGES_REQUESTED")) return "CHANGES_REQUESTED";
  if (hasRequestedReviewers(prDetail)) return "REVIEW_REQUIRED";
  return states.includes("APPROVED") ? "APPROVED" : "";
}

interface ValidPullItem {
  readonly pr: Record<string, unknown>;
  readonly number: number;
  readonly sha: string;
  readonly baseRef: string;
}

function buildPrTimestamp(pr: Record<string, unknown>, number: number): PrTimestampInput | null {
  const createdAt = typeof pr.created_at === "string" ? pr.created_at : undefined;
  const updatedAt = typeof pr.updated_at === "string" ? pr.updated_at : undefined;
  if (createdAt === undefined && updatedAt === undefined) return null;
  const title =
    typeof pr.title === "string" && pr.title.trim() !== "" ? pr.title.trim() : undefined;
  const url =
    typeof pr.html_url === "string" && /^https?:\/\//iu.test(pr.html_url.trim())
      ? pr.html_url.trim()
      : undefined;
  return Object.freeze({
    number,
    ...(createdAt === undefined ? {} : { createdAt }),
    ...(updatedAt === undefined ? {} : { updatedAt }),
    ...(title === undefined ? {} : { title }),
    ...(url === undefined ? {} : { url }),
  });
}

function collectValidPulls(
  rawPulls: readonly Record<string, unknown>[],
  fallbackBaseRef: string,
  gaps: CoverageGap[],
): { readonly validPulls: ValidPullItem[]; readonly prTimestamps: PrTimestampInput[] } {
  const seenNumbers = new Set<number>();
  const validPulls: ValidPullItem[] = [];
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
    const timestamp = buildPrTimestamp(pr, pr.number);
    if (timestamp) prTimestamps.push(timestamp);
    validPulls.push({
      pr,
      number: pr.number,
      sha,
      baseRef: (typeof base?.ref === "string" ? base.ref : undefined) ?? fallbackBaseRef,
    });
  }
  return { validPulls, prTimestamps };
}

function checkGraphqlThreadsCompleteness(
  gqlNode: Record<string, unknown>,
  gqlThreads: Record<string, unknown>[] | undefined,
  reviewThreads: readonly Record<string, unknown>[],
  incomplete: (source: string, reason: string) => void,
): void {
  const connection = gqlNode.reviewThreads as { pageInfo?: { hasNextPage?: boolean } } | undefined;
  if (
    !Array.isArray(gqlThreads) ||
    connection?.pageInfo?.hasNextPage === undefined ||
    connection.pageInfo.hasNextPage ||
    reviewThreads.some((thread) => !thread)
  ) {
    incomplete("Threads", `Review threads incomplete (${reviewThreads.length} read)`);
  }
}

async function fetchRestPrFallback(
  client: GitHubEtagClient,
  repoPath: string,
  number: number,
  incomplete: (source: string, reason: string) => void,
): Promise<{ readonly mergeable: string; readonly reviewDecision: string }> {
  incomplete("Threads", "Review threads unavailable · REST fallback");
  const detailRes = await client.getJson<Record<string, unknown>>(`${repoPath}/pulls/${number}`, {
    project: slimPullDetail,
  });
  const detail =
    detailRes.data && typeof detailRes.data === "object" && !Array.isArray(detailRes.data)
      ? detailRes.data
      : null;
  const reviewsRes = await client.getJson<Record<string, unknown>[]>(
    `${repoPath}/pulls/${number}/reviews?per_page=100`,
    { project: slimPullReviews },
  );
  const rawReviews = Array.isArray(reviewsRes.data) ? reviewsRes.data : [];
  if (
    reviewsRes.hasNextPage ||
    (reviewsRes.hasNextPage === undefined && rawReviews.length >= 100)
  ) {
    incomplete("Reviews", `Only ${rawReviews.length} reviews read`);
    return { mergeable: normalizeRestMergeable(detail), reviewDecision: "" };
  }
  return {
    mergeable: normalizeRestMergeable(detail),
    reviewDecision: deriveRestReviewDecision(detail, rawReviews),
  };
}

interface PrSnapshotContext {
  readonly client: GitHubEtagClient;
  readonly owner: string;
  readonly repo: string;
  readonly repoPath: string;
  readonly graphqlByNumber: ReadonlyMap<number, Record<string, unknown>>;
}

async function resolvePrReviewState(
  ctx: PrSnapshotContext,
  item: ValidPullItem,
  record: Record<string, unknown> | undefined,
  incomplete: (source: string, reason: string) => void,
): Promise<{
  readonly mergeable: string;
  readonly reviewDecision: string;
  readonly reviewThreads: readonly Record<string, unknown>[];
}> {
  const sameHead = record?.headRefOid === item.sha;
  if (record && !sameHead) incomplete("Reviews", "PR head changed or could not be verified");
  const gqlNode = sameHead ? record : undefined;
  const gqlThreads = (
    gqlNode as { reviewThreads?: { nodes?: Record<string, unknown>[] } } | undefined
  )?.reviewThreads?.nodes;
  const reviewThreads = Array.isArray(gqlThreads) ? gqlThreads : [];
  if (gqlNode) {
    checkGraphqlThreadsCompleteness(gqlNode, gqlThreads, reviewThreads, incomplete);
  }
  if (!gqlNode) {
    const restFallback = await fetchRestPrFallback(
      ctx.client,
      ctx.repoPath,
      item.number,
      incomplete,
    );
    return { ...restFallback, reviewThreads };
  }
  return {
    mergeable:
      typeof gqlNode?.mergeable === "string" ? gqlNode.mergeable : normalizeRestMergeable(item.pr),
    reviewDecision: typeof gqlNode?.reviewDecision === "string" ? gqlNode.reviewDecision : "",
    reviewThreads,
  };
}

async function fetchSinglePrSnapshot(ctx: PrSnapshotContext, item: ValidPullItem) {
  const { pr, number, sha, baseRef } = item;
  const prGaps: CoverageGap[] = [];
  const incomplete = (source: string, reason: string) =>
    prGaps.push({ source, pr: number, reason });

  const rawCheckRuns = await fetchPaginatedCheckRuns(
    ctx.client,
    ctx.owner,
    ctx.repo,
    sha,
    (reason) => incomplete("Checks", reason),
  );
  const checkRuns = deduplicateLatestCheckRuns(rawCheckRuns);
  const record = ctx.graphqlByNumber.get(number);
  const { mergeable, reviewDecision, reviewThreads } = await resolvePrReviewState(
    ctx,
    item,
    record,
    incomplete,
  );

  const rollupSignals = extractCommitRollupSignals(record, sha);
  const liveChecks = await mergeCommitStatusChecks({
    client: ctx.client,
    owner: ctx.owner,
    repo: ctx.repo,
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
}

function resolveConcurrencyLimit(
  target: MonitoredRepoConfig,
  convention?: RepoConventionSummary,
): { readonly maxConcurrent: number; readonly usesDefaultLimit: boolean } {
  const conventionMax =
    typeof convention?.conwipHighWater === "number" &&
    Number.isFinite(convention.conwipHighWater) &&
    convention.conwipHighWater > 0
      ? Math.trunc(convention.conwipHighWater)
      : undefined;
  return {
    maxConcurrent: target.maxConcurrent ?? conventionMax ?? DEFAULT_MAX_CONCURRENT,
    usesDefaultLimit: target.maxConcurrent === undefined && conventionMax === undefined,
  };
}

export interface FetchRepoSnapshotOptions {
  readonly onWarning?: ((message: string) => void) | undefined;
  readonly registry?: OrgRegistrySnapshot | undefined;
  readonly capabilities?: RepoCapabilities | undefined;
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
  onWarningOrOptions?: ((message: string) => void) | FetchRepoSnapshotOptions,
): Promise<RepoSnapshotInput> {
  const opts: FetchRepoSnapshotOptions =
    typeof onWarningOrOptions === "function"
      ? { onWarning: onWarningOrOptions }
      : (onWarningOrOptions ?? {});
  const { onWarning, registry, capabilities } = opts;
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

  const { validPulls, prTimestamps } = collectValidPulls(
    rawPulls,
    target.defaultBranch ?? "main",
    gaps,
  );
  const prCtx: PrSnapshotContext = {
    client,
    owner,
    repo,
    repoPath: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
    graphqlByNumber,
  };
  const prResults = await runWithConcurrency(validPulls, PR_CHECK_CONCURRENCY, (item) =>
    fetchSinglePrSnapshot(prCtx, item),
  );

  const prs = prResults.map((r) => r.parsedPr);
  for (const r of prResults) gaps.push(...r.prGaps);

  const { openReadyIssues, unattendedMergeDemotions } = await fetchOpenIssueSignals(
    client,
    owner,
    repo,
    gaps,
    {
      onWarning,
      statusField: convention?.workStatusField,
      ownerType: capabilities?.ownerType ?? target.ownerType,
      supportsIssueFields: capabilities?.supportsIssueFields,
      ...(registry
        ? {
            trustedActors: { bots: registry.trustedBotLogins, humans: registry.trustedHumanLogins },
          }
        : {}),
    },
  );
  const { maxConcurrent, usesDefaultLimit } = resolveConcurrencyLimit(target, convention);
  const activeWipSlots = prs.filter((pr) => !pr.isDraft).length;

  return Object.freeze({
    owner,
    repo,
    observedAt,
    prs: Object.freeze(prs),
    ...(prTimestamps.length > 0 ? { prTimestamps: Object.freeze(prTimestamps) } : {}),
    openReadyIssues,
    activeWipSlots,
    maxConcurrent,
    ...(usesDefaultLimit ? { defaultLimit: true } : {}),
    ...(gaps.length ? { gaps: Object.freeze(gaps) } : {}),
    ...(convention ? { convention } : {}),
    ...(unattendedMergeDemotions.length > 0 ? { unattendedMergeDemotions } : {}),
  });
}

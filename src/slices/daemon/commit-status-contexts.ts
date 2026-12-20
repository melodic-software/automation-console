/**
 * Extract live GitHub commit status contexts and prior-commit rollup history
 * so repositories using Commit Statuses alongside or instead of Check Runs
 * evaluate PR CI readiness and regression signals accurately.
 */

import { normalizeRawPrCheckState } from "../../shared/pr-normalization.ts";
import type { GitHubEtagClient } from "./github-etag-client.ts";
import { slimCommitStatusResponse } from "./github-payload-slim.ts";

export interface LiveCheckEntry {
  readonly name: unknown;
  readonly status: unknown;
  readonly conclusion: unknown;
  readonly url?: unknown;
}

export interface CommitRollupSignals {
  readonly priorCommitRollups: readonly string[];
  readonly headRollupState: string | null;
  readonly headStatusContexts: readonly LiveCheckEntry[];
  readonly hasHeadContexts: boolean;
  readonly headContextsTruncated: boolean;
}

function normalizeCommitStatusToCheck(
  name: string,
  rawState: string,
  url?: string,
): LiveCheckEntry {
  const upper = rawState.trim().toUpperCase();
  if (upper === "SUCCESS") {
    return {
      name,
      status: "COMPLETED",
      conclusion: "SUCCESS",
      ...(url ? { url } : {}),
    };
  }
  if (upper === "PENDING" || upper === "EXPECTED") {
    return {
      name,
      status: "IN_PROGRESS",
      conclusion: null,
      ...(url ? { url } : {}),
    };
  }
  return {
    name,
    status: "COMPLETED",
    conclusion: "FAILURE",
    ...(url ? { url } : {}),
  };
}

function parseStatusContextNode(rawNode: unknown): LiveCheckEntry | null {
  if (!rawNode || typeof rawNode !== "object") return null;
  const node = rawNode as {
    __typename?: unknown;
    context?: unknown;
    state?: unknown;
    targetUrl?: unknown;
  };
  const isStatusContext =
    node.__typename === "StatusContext" ||
    (typeof node.context === "string" && typeof node.state === "string");
  if (!isStatusContext) return null;
  const name = typeof node.context === "string" ? node.context.trim() : "";
  const state = typeof node.state === "string" ? node.state.trim() : "";
  if (!name || !state) return null;
  const url =
    typeof node.targetUrl === "string" && /^https?:\/\//iu.test(node.targetUrl)
      ? node.targetUrl
      : undefined;
  return normalizeCommitStatusToCheck(name, state, url);
}

function parseGraphqlStatusContexts(
  rollup: Record<string, unknown>,
  sameHead: boolean,
): {
  readonly contexts: LiveCheckEntry[];
  readonly hasContexts: boolean;
  readonly truncated: boolean;
} {
  if (!sameHead) {
    return { contexts: [], hasContexts: false, truncated: false };
  }
  const conn = rollup.contexts;
  const nodes = conn && typeof conn === "object" ? (conn as { nodes?: unknown }).nodes : undefined;
  if (!Array.isArray(nodes)) {
    return { contexts: [], hasContexts: false, truncated: false };
  }
  const seen = new Map<string, LiveCheckEntry>();
  for (const rawNode of nodes) {
    const entry = parseStatusContextNode(rawNode);
    if (entry && typeof entry.name === "string" && !seen.has(entry.name)) {
      seen.set(entry.name, entry);
    }
  }
  const pageInfo = (conn as { pageInfo?: { hasNextPage?: unknown } }).pageInfo;
  return {
    contexts: [...seen.values()],
    hasContexts: true,
    truncated: Boolean(pageInfo?.hasNextPage),
  };
}

function readCommitRollupEntry(entry: unknown): {
  readonly oid: unknown;
  readonly rollupObj: Record<string, unknown>;
  readonly upperState: string | null;
} | null {
  if (!entry || typeof entry !== "object") return null;
  const commit = (entry as { commit?: unknown }).commit;
  if (!commit || typeof commit !== "object") return null;
  const oid = (commit as { oid?: unknown }).oid;
  const rollup = (commit as { statusCheckRollup?: unknown }).statusCheckRollup;
  if (!rollup || typeof rollup !== "object") return null;
  const rollupObj = rollup as Record<string, unknown>;
  const rawState = rollupObj.state;
  const upperState =
    typeof rawState === "string" && rawState.trim() !== "" ? rawState.trim().toUpperCase() : null;
  return { oid, rollupObj, upperState };
}

interface RollupSignalsBuilder {
  readonly priorCommitRollups: string[];
  headRollupState: string | null;
  headStatusContexts: LiveCheckEntry[];
  hasHeadContexts: boolean;
  headContextsTruncated: boolean;
}

function applyCommitRollupEntry(entry: unknown, headSha: string, acc: RollupSignalsBuilder): void {
  const parsedEntry = readCommitRollupEntry(entry);
  if (!parsedEntry) return;
  if (typeof parsedEntry.oid === "string" && parsedEntry.oid === headSha) {
    if (parsedEntry.upperState) acc.headRollupState = parsedEntry.upperState;
    const parsed = parseGraphqlStatusContexts(parsedEntry.rollupObj, true);
    if (parsed.hasContexts) {
      acc.hasHeadContexts = true;
      acc.headStatusContexts = parsed.contexts;
      acc.headContextsTruncated = parsed.truncated;
    }
    return;
  }
  if (parsedEntry.upperState) {
    acc.priorCommitRollups.push(parsedEntry.upperState);
  }
}

/**
 * Extract prior-commit `statusCheckRollup.state` strings and current-head commit status
 * rollup metadata from a GraphQL PR node (`MonitorOpenPrs`).
 */
export function extractCommitRollupSignals(
  record: Record<string, unknown> | undefined,
  headSha: string,
): CommitRollupSignals {
  const acc: RollupSignalsBuilder = {
    priorCommitRollups: [],
    headRollupState: null,
    headStatusContexts: [],
    hasHeadContexts: false,
    headContextsTruncated: false,
  };

  const commits = record?.commits;
  const nodes =
    commits && typeof commits === "object" ? (commits as { nodes?: unknown }).nodes : undefined;

  if (Array.isArray(nodes)) {
    for (const entry of nodes) {
      applyCommitRollupEntry(entry, headSha, acc);
    }
  }

  return acc;
}

function applyRollupStateFallback(checks: LiveCheckEntry[], rollupState: string | null): void {
  if (!rollupState) return;
  const states = checks.map((check) => normalizeRawPrCheckState(check.status, check.conclusion));
  const hasFailure = states.includes("FAILURE");
  const hasPending = states.includes("PENDING");

  if ((rollupState === "FAILURE" || rollupState === "ERROR") && !hasFailure) {
    checks.push({
      name: "commit-status-rollup",
      status: "COMPLETED",
      conclusion: "FAILURE",
    });
  } else if (
    (rollupState === "PENDING" || rollupState === "EXPECTED") &&
    !hasFailure &&
    !hasPending
  ) {
    checks.push({
      name: "commit-status-rollup",
      status: "IN_PROGRESS",
      conclusion: null,
    });
  } else if (rollupState === "SUCCESS" && checks.length === 0) {
    checks.push({
      name: "commit-status-rollup",
      status: "COMPLETED",
      conclusion: "SUCCESS",
    });
  }
}

export interface CollectLiveStatusChecksParams {
  readonly client: GitHubEtagClient;
  readonly owner: string;
  readonly repo: string;
  readonly sha: string;
  readonly existingChecks: readonly LiveCheckEntry[];
  readonly rollupSignals: CommitRollupSignals;
  readonly onIncompleteChecks: (reason: string) => void;
}

function appendNormalizedRestStatuses(
  rawStatuses: readonly Record<string, unknown>[],
  combined: LiveCheckEntry[],
): void {
  const seenContexts = new Set<string>();
  for (const entry of rawStatuses) {
    const context = typeof entry?.context === "string" ? entry.context.trim() : "";
    const state = typeof entry?.state === "string" ? entry.state.trim() : "";
    if (!context || !state || seenContexts.has(context)) continue;
    seenContexts.add(context);
    const url =
      typeof entry.target_url === "string" && /^https?:\/\//iu.test(entry.target_url)
        ? entry.target_url
        : undefined;
    combined.push(normalizeCommitStatusToCheck(context, state, url));
  }
}

async function fetchRestCommitStatuses(params: CollectLiveStatusChecksParams): Promise<{
  readonly rawStatuses: Record<string, unknown>[];
  readonly combinedState: string | null;
}> {
  const { client, owner, repo, sha, onIncompleteChecks } = params;
  const basePath = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/${encodeURIComponent(sha)}/status?per_page=100`;
  const rawStatuses: Record<string, unknown>[] = [];
  let combinedState: string | null = null;

  for (let page = 1; page <= 3; page += 1) {
    const route = page === 1 ? basePath : `${basePath}&page=${page}`;
    const statusRes = await client.getJson<{
      state?: string;
      statuses?: Record<string, unknown>[];
    }>(route, { project: slimCommitStatusResponse });
    const pageStatuses = Array.isArray(statusRes.data?.statuses) ? statusRes.data.statuses : [];
    rawStatuses.push(...pageStatuses);
    if (
      page === 1 &&
      pageStatuses.length > 0 &&
      typeof statusRes.data?.state === "string" &&
      statusRes.data.state
    ) {
      combinedState = statusRes.data.state.trim().toUpperCase();
    }
    const hasNext = Boolean(statusRes.hasNextPage);
    const hasMore = hasNext || (statusRes.hasNextPage === undefined && pageStatuses.length >= 100);
    if (!hasMore) break;
    if (page === 3 || !hasNext) {
      onIncompleteChecks(`Only ${rawStatuses.length} commit statuses read`);
      break;
    }
  }
  return { rawStatuses, combinedState };
}

/**
 * Merge REST `/check-runs` with GraphQL/REST Commit Status contexts (`statuses`) and head rollup state.
 */
export async function mergeCommitStatusChecks(
  params: CollectLiveStatusChecksParams,
): Promise<LiveCheckEntry[]> {
  const { existingChecks, rollupSignals, onIncompleteChecks } = params;
  const combined: LiveCheckEntry[] = [...existingChecks];
  let restCombinedState: string | null = null;

  if (rollupSignals.hasHeadContexts) {
    if (rollupSignals.headContextsTruncated) {
      onIncompleteChecks("Only 100 commit status contexts observed");
    }
    combined.push(...rollupSignals.headStatusContexts);
  } else {
    try {
      const rest = await fetchRestCommitStatuses(params);
      restCombinedState = rest.combinedState;
      appendNormalizedRestStatuses(rest.rawStatuses, combined);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (!msg.includes("HTTP 404")) {
        throw error;
      }
    }
  }

  applyRollupStateFallback(combined, rollupSignals.headRollupState ?? restCombinedState);
  return combined;
}

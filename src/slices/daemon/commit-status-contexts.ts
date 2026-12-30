import { normalizeRawPrCheckState } from "../../shared/pr-normalization.ts";
import { deduplicateLatestCheckRuns } from "./check-run-dedupe.ts";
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
  readonly headCheckRuns?: readonly LiveCheckEntry[];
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
    return { name, status: "COMPLETED", conclusion: "SUCCESS", ...(url ? { url } : {}) };
  }
  if (upper === "PENDING" || upper === "EXPECTED") {
    return { name, status: "IN_PROGRESS", conclusion: null, ...(url ? { url } : {}) };
  }
  return { name, status: "COMPLETED", conclusion: "FAILURE", ...(url ? { url } : {}) };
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

function extractCheckRunApp(rawNode: Record<string, unknown>): Record<string, unknown> | undefined {
  const suite = rawNode.checkSuite;
  const rawApp =
    rawNode.app ??
    (suite && typeof suite === "object" ? (suite as { app?: unknown }).app : undefined);
  if (!rawApp || typeof rawApp !== "object") return undefined;
  const app = rawApp as { databaseId?: unknown; id?: unknown; slug?: unknown; name?: unknown };
  const id = app.databaseId ?? app.id;
  if (id === undefined && app.slug === undefined && app.name === undefined) return undefined;
  return {
    ...(id === undefined ? {} : { id }),
    ...(app.slug === undefined ? {} : { slug: app.slug }),
    ...(app.name === undefined ? {} : { name: app.name }),
  };
}

function isCheckRunNode(node: Record<string, unknown>): boolean {
  return (
    node.__typename === "CheckRun" ||
    (node.__typename !== "StatusContext" &&
      typeof node.name === "string" &&
      typeof node.status === "string")
  );
}

function parseCheckRunNode(rawNode: unknown): Record<string, unknown> | null {
  if (!rawNode || typeof rawNode !== "object") return null;
  const node = rawNode as Record<string, unknown>;
  if (!isCheckRunNode(node)) return null;
  const name = typeof node.name === "string" ? node.name.trim() : "";
  const status = typeof node.status === "string" ? node.status.trim() : "";
  if (!name || !status) return null;
  const url =
    typeof node.detailsUrl === "string" && /^https?:\/\//iu.test(node.detailsUrl)
      ? node.detailsUrl
      : undefined;
  const app = extractCheckRunApp(node);
  return {
    name,
    status,
    conclusion: typeof node.conclusion === "string" ? node.conclusion.trim() : null,
    ...(url ? { url } : {}),
    ...(app ? { app } : {}),
    ...(typeof node.startedAt === "string" ? { started_at: node.startedAt } : {}),
    ...(typeof node.completedAt === "string" ? { completed_at: node.completedAt } : {}),
  };
}

function parseGraphqlStatusContexts(rollup: Record<string, unknown>): {
  readonly contexts: LiveCheckEntry[];
  readonly checkRuns: LiveCheckEntry[];
  readonly hasContexts: boolean;
  readonly truncated: boolean;
} {
  const conn = rollup.contexts;
  const nodes = conn && typeof conn === "object" ? (conn as { nodes?: unknown }).nodes : undefined;
  if (!Array.isArray(nodes)) {
    return { contexts: [], checkRuns: [], hasContexts: false, truncated: false };
  }
  const seen = new Map<string, LiveCheckEntry>();
  const rawCheckRuns: Record<string, unknown>[] = [];
  for (const rawNode of nodes) {
    const statusEntry = parseStatusContextNode(rawNode);
    if (statusEntry && typeof statusEntry.name === "string" && !seen.has(statusEntry.name)) {
      seen.set(statusEntry.name, statusEntry);
      continue;
    }
    const checkRun = parseCheckRunNode(rawNode);
    if (checkRun) rawCheckRuns.push(checkRun);
  }
  const checkRuns: LiveCheckEntry[] = deduplicateLatestCheckRuns(rawCheckRuns).map((run) => ({
    name: run.name,
    status: run.status,
    conclusion: run.conclusion,
    ...(typeof run.url === "string" ? { url: run.url } : {}),
  }));
  const pageInfo = (conn as { pageInfo?: { hasNextPage?: unknown } }).pageInfo;
  return {
    contexts: [...seen.values()],
    checkRuns,
    hasContexts: true,
    truncated: Boolean(pageInfo?.hasNextPage),
  };
}

interface CommitRollupEntry {
  readonly oid: unknown;
  readonly rollupObj: Record<string, unknown>;
  readonly upperState: string | null;
}

function readCommitRollupEntry(entry: unknown): CommitRollupEntry | null {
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
  headCheckRuns: LiveCheckEntry[];
  hasHeadContexts: boolean;
  headContextsTruncated: boolean;
}

function applyCommitRollupEntry(entry: unknown, headSha: string, acc: RollupSignalsBuilder): void {
  const parsedEntry = readCommitRollupEntry(entry);
  if (!parsedEntry) return;
  if (typeof parsedEntry.oid === "string" && parsedEntry.oid === headSha) {
    if (parsedEntry.upperState) acc.headRollupState = parsedEntry.upperState;
    const parsed = parseGraphqlStatusContexts(parsedEntry.rollupObj);
    if (parsed.hasContexts) {
      acc.hasHeadContexts = true;
      acc.headStatusContexts = parsed.contexts;
      acc.headCheckRuns = parsed.checkRuns;
      acc.headContextsTruncated = parsed.truncated;
    }
    return;
  }
  if (parsedEntry.upperState) {
    acc.priorCommitRollups.push(parsedEntry.upperState);
  }
}

export function extractCommitRollupSignals(
  record: Record<string, unknown> | undefined,
  headSha: string,
): CommitRollupSignals {
  const acc: RollupSignalsBuilder = {
    priorCommitRollups: [],
    headRollupState: null,
    headStatusContexts: [],
    headCheckRuns: [],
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

export function canSkipRestCheckRuns(signals: CommitRollupSignals): boolean {
  return (
    signals.hasHeadContexts &&
    !signals.headContextsTruncated &&
    ((signals.headCheckRuns?.length ?? 0) > 0 ||
      signals.headStatusContexts.length > 0 ||
      signals.headRollupState === null)
  );
}

function applyRollupStateFallback(checks: LiveCheckEntry[], rollupState: string | null): void {
  if (!rollupState) return;
  const states = checks.map((check) => normalizeRawPrCheckState(check.status, check.conclusion));
  const hasFailure = states.includes("FAILURE");
  const hasPending = states.includes("PENDING");
  const isUnexplained =
    rollupState === "FAILURE" || rollupState === "ERROR"
      ? !hasFailure
      : rollupState === "PENDING" || rollupState === "EXPECTED"
        ? !hasFailure && !hasPending
        : rollupState === "SUCCESS" && checks.length === 0;
  if (isUnexplained) checks.push(normalizeCommitStatusToCheck("commit-status-rollup", rollupState));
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

interface RestCommitStatuses {
  readonly rawStatuses: Record<string, unknown>[];
  readonly combinedState: string | null;
}

async function fetchRestCommitStatuses(
  params: CollectLiveStatusChecksParams,
): Promise<RestCommitStatuses> {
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

async function mergeRestStatusesWithFallback(
  params: CollectLiveStatusChecksParams,
  combined: LiveCheckEntry[],
): Promise<string | null> {
  const { rollupSignals, onIncompleteChecks } = params;
  try {
    const rest = await fetchRestCommitStatuses(params);
    appendNormalizedRestStatuses(rest.rawStatuses, combined);
    return rest.combinedState;
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (rollupSignals.hasHeadContexts) {
      onIncompleteChecks("Only 100 commit status contexts observed");
      combined.push(...rollupSignals.headStatusContexts);
      return null;
    }
    if (msg.includes("HTTP 404")) return null;
    throw error;
  }
}

export async function mergeCommitStatusChecks(
  params: CollectLiveStatusChecksParams,
): Promise<LiveCheckEntry[]> {
  const { existingChecks, rollupSignals } = params;
  const combined: LiveCheckEntry[] = [...existingChecks];
  let restCombinedState: string | null = null;

  if (rollupSignals.hasHeadContexts && !rollupSignals.headContextsTruncated) {
    combined.push(...rollupSignals.headStatusContexts);
  } else {
    restCombinedState = await mergeRestStatusesWithFallback(params, combined);
  }

  applyRollupStateFallback(combined, rollupSignals.headRollupState ?? restCombinedState);
  return combined;
}

/**
 * Paginated default-branch (`main`) CI workflow run fetcher with 404 and
 * non-qualifying inferred-primary fallback to repo-wide `event=push` runs.
 */

import { normalizeWorkflowStem } from "../../shared/taxonomy-resolver.ts";
import type { OrgRegistrySnapshot } from "../../shared/types.ts";
import type { GitHubEtagClient } from "./github-etag-client.ts";
import { slimWorkflowRunsResponse } from "./github-payload-slim.ts";
import {
  extractMainBranchCiEvents,
  hasCompleteMainWindowCoverage,
  MAIN_BRANCH_RUNS_PER_PAGE,
} from "./main-branch-red.ts";
import { mergeAndDedupeRuns } from "./workflow-pages.ts";

const MAIN_BRANCH_RUNS_MAX_PAGES = 5;
export const PRIMARY_MAIN_CI_WORKFLOW_FILE = "pr-require-checks.yml";

export interface FetchMainBranchRunsResult {
  readonly runs: Record<string, unknown>[];
  readonly incompleteCoverage: boolean;
}

interface PaginateMainBranchRunsParams {
  readonly client: GitHubEtagClient;
  readonly basePath: string;
  readonly defaultBranch: string;
  readonly observedAt: string;
  readonly singleWorkflow: boolean;
  readonly registry: OrgRegistrySnapshot;
  readonly onWarning?: ((message: string) => void) | undefined;
}

type MainPageResult =
  | { readonly ok: true; readonly runs: Record<string, unknown>[] }
  | { readonly ok: false; readonly notFound: boolean; readonly message: string };

async function fetchMainBranchPage(client: GitHubEtagClient, url: string): Promise<MainPageResult> {
  try {
    const res = await client.getJson<{ workflow_runs?: Record<string, unknown>[] }>(url, {
      project: slimWorkflowRunsResponse,
    });
    return { ok: true, runs: Array.isArray(res.data?.workflow_runs) ? res.data.workflow_runs : [] };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    return { ok: false, notFound: msg.includes("HTTP 404"), message: msg };
  }
}

async function paginateMainBranchRuns(
  params: PaginateMainBranchRunsParams,
): Promise<FetchMainBranchRunsResult & { readonly missingWorkflow?: boolean }> {
  const { client, basePath, defaultBranch, observedAt, singleWorkflow, registry, onWarning } =
    params;
  const pageLists: Record<string, unknown>[][] = [];

  for (let page = 1; page <= MAIN_BRANCH_RUNS_MAX_PAGES; page += 1) {
    const pageRes = await fetchMainBranchPage(client, `${basePath}&page=${page}`);
    if (!pageRes.ok) {
      if (pageRes.notFound) {
        if (singleWorkflow && page === 1) {
          return { runs: [], incompleteCoverage: false, missingWorkflow: true };
        }
        return { runs: mergeAndDedupeRuns(pageLists), incompleteCoverage: page > 1 };
      }
      onWarning?.(`main-branch workflow runs fetch failed (page ${page}): ${pageRes.message}`);
      return { runs: [], incompleteCoverage: true };
    }

    pageLists.push(pageRes.runs);
    const pageComplete = singleWorkflow
      ? hasCompleteMainWindowCoverage(
          pageRes.runs,
          observedAt,
          MAIN_BRANCH_RUNS_PER_PAGE,
          defaultBranch,
          registry,
        )
      : pageRes.runs.length < MAIN_BRANCH_RUNS_PER_PAGE;
    if (pageComplete) {
      return { runs: mergeAndDedupeRuns(pageLists), incompleteCoverage: false };
    }
  }

  return { runs: mergeAndDedupeRuns(pageLists), incompleteCoverage: true };
}

/**
 * Fetch completed default-branch CI workflow runs for the resolved primary workflow,
 * falling back to repo-wide `branch=<default>&event=push` runs on 404 or when an
 * inferred non-default primary workflow yields zero qualifying main-branch CI events.
 */
export async function fetchMainBranchRuns(params: {
  readonly client: GitHubEtagClient;
  readonly owner: string;
  readonly repo: string;
  readonly repoKey: string;
  readonly defaultBranch: string;
  readonly observedAt: string;
  readonly registry: OrgRegistrySnapshot;
  readonly primaryWorkflowFile?: string;
  readonly onWarning?: (message: string) => void;
}): Promise<FetchMainBranchRunsResult> {
  const { client, owner, repo, repoKey, defaultBranch, observedAt, registry, onWarning } = params;
  const primaryFile = params.primaryWorkflowFile ?? PRIMARY_MAIN_CI_WORKFLOW_FILE;
  const repoPrefix = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  const branchParam = encodeURIComponent(defaultBranch);
  const primaryPath = `${repoPrefix}/actions/workflows/${encodeURIComponent(primaryFile)}/runs?branch=${branchParam}&status=completed&per_page=${MAIN_BRANCH_RUNS_PER_PAGE}`;

  const primary = await paginateMainBranchRuns({
    client,
    basePath: primaryPath,
    defaultBranch,
    observedAt,
    singleWorkflow: true,
    registry,
    onWarning,
  });
  const isCanonicalFallback =
    normalizeWorkflowStem(primaryFile) === normalizeWorkflowStem(PRIMARY_MAIN_CI_WORKFLOW_FILE);
  const hasQualifyingPrimary =
    primary.runs.length > 0 &&
    extractMainBranchCiEvents(primary.runs, repoKey, defaultBranch, observedAt, registry).length >
      0;
  if (
    !primary.missingWorkflow &&
    (isCanonicalFallback || primary.incompleteCoverage || hasQualifyingPrimary)
  ) {
    return { runs: primary.runs, incompleteCoverage: primary.incompleteCoverage };
  }

  const fallbackPath = `${repoPrefix}/actions/runs?branch=${branchParam}&event=push&status=completed&per_page=${MAIN_BRANCH_RUNS_PER_PAGE}`;
  return paginateMainBranchRuns({
    client,
    basePath: fallbackPath,
    defaultBranch,
    observedAt,
    singleWorkflow: false,
    registry,
    onWarning,
  });
}

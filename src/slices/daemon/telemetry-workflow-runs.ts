/**
 * Live GitHub Actions workflow run fetcher for `slices/daemon`, including dedicated
 * conditional-ETag requests for `triage-work-item.yml`, `explore.yml`, and `research.yml`
 * so high-volume PR pipelines never crowd out Intake/Context stage telemetry.
 */

import { compactObject } from "../../shared/guards.ts";
import { DEFAULT_ORG_REGISTRY } from "../../shared/registry-defaults.ts";
import type {
  OrgRegistrySnapshot,
  RepoCapabilities,
  RepoConventionSummary,
  RepoLiveMetadata,
  RepoSnapshotInput,
} from "../../shared/types.ts";
import { collectPositiveRunTimings, type WorkflowRunTiming } from "./artifact-timing.ts";
import type { GitHubEtagClient } from "./github-etag-client.ts";
import { slimWorkflowRunsResponse } from "./github-payload-slim.ts";
import type { JobTimingFetcher } from "./job-timing-fetcher.ts";
import {
  buildMainBranchCoverageEvent,
  extractMainBranchCiEvents,
  hasCompleteMainWindowCoverage,
  MAIN_BRANCH_RUNS_PER_PAGE,
} from "./main-branch-red.ts";
import { resolvePrimaryCiWorkflowFile } from "./repo-capability-provider.ts";
import type { RunBillingFetcher } from "./run-billing-fetcher.ts";
import { extractWorkflowStem, mapWorkflowRunsToEvents } from "./telemetry-mappers.ts";
import { isIsoAtOrAfterCutoff, parseSinceCutoff } from "./telemetry-since.ts";
import { fetchWorkflowFileRuns, mergeAndDedupeRuns } from "./workflow-pages.ts";
import { classifyWorkflowStem } from "./workflow-taxonomy.ts";

const GENERAL_RUNS_PER_PAGE = 50;

const MAIN_BRANCH_RUNS_MAX_PAGES = 5;
const PRIMARY_MAIN_CI_WORKFLOW_FILE = "pr-require-checks.yml";
const DEDICATED_STAGE_TUPLES = Object.freeze([
  ["intake", "work-triage", "triage-work-item"],
  ["dossier", "exploration", "explore"],
  ["dossier", "research", "research"],
] as const);

export interface CollectRepoWorkflowRunsParams {
  readonly client: GitHubEtagClient;
  readonly owner: string;
  readonly repo: string;
  readonly repoKey: string;
  readonly defaultBranch?: string;
  readonly snapshot?: RepoSnapshotInput;
  readonly convention?: RepoConventionSummary;
  readonly registry?: OrgRegistrySnapshot;
  readonly repoMetadata?: RepoLiveMetadata;
  readonly capabilities?: RepoCapabilities;
  readonly artifactSpanRunIds: ReadonlySet<string>;
  readonly artifactLaneOutcomeRunIds: ReadonlySet<string>;
  readonly artifactFailedSpanRunIds?: ReadonlySet<string>;
  readonly observedAt: string;
  readonly since?: string;
  readonly jobTimingFetcher?: JobTimingFetcher;
  readonly runBillingFetcher?: RunBillingFetcher;
  readonly billingColdBudget?: { remaining: number };
  readonly onLimit?: (repository: string, message: string) => void;
  readonly onWarning?: (repository: string, message: string) => void;
}

function hasCompletedStageRun(runs: readonly Record<string, unknown>[], stem: string): boolean {
  return runs.some(
    (run) =>
      typeof run?.status === "string" &&
      run.status.toLowerCase() === "completed" &&
      extractWorkflowStem(run) === stem,
  );
}

function shouldFetchStageWorkflow(
  item: (typeof DEDICATED_STAGE_TUPLES)[number],
  generalRuns: readonly Record<string, unknown>[],
  snapshot: RepoSnapshotInput | undefined,
  convention: RepoConventionSummary | undefined,
): boolean {
  const [stage, capability, stem] = item;
  const candidates: readonly string[] = [stage, stem, capability];
  const explicitEnabled = convention?.explicitEnabledStages;
  const activeEnabled =
    explicitEnabled && explicitEnabled.length > 0 ? explicitEnabled : convention?.enabledStages;
  if (convention?.disabledStages.some((name) => candidates.includes(name))) return false;
  if (hasCompletedStageRun(generalRuns, stem)) return false;
  if (activeEnabled?.some((name) => candidates.includes(name))) return true;
  if (explicitEnabled?.length) return false;
  return (snapshot?.prs.length ?? 0) > 0 || Boolean(convention?.hasAutomationConfig);
}

function isDiscoveredStageAllowed(
  candidates: readonly string[],
  convention: RepoConventionSummary | undefined,
): boolean {
  if (convention?.disabledStages.some((name) => candidates.includes(name))) return false;
  const explicitEnabled = convention?.explicitEnabledStages;
  if (explicitEnabled?.length) return explicitEnabled.some((name) => candidates.includes(name));
  return true;
}

function shouldPollDiscoveredWorkflow(
  wf: { readonly state: string; readonly stem: string },
  generalRuns: readonly Record<string, unknown>[],
  convention: RepoConventionSummary | undefined,
  registry: OrgRegistrySnapshot,
): boolean {
  if (wf.state !== "active" || hasCompletedStageRun(generalRuns, wf.stem)) return false;
  const cls = classifyWorkflowStem(wf.stem, registry);
  if (cls?.lifecycleStage !== "intake" && cls?.lifecycleStage !== "dossier") return false;
  return isDiscoveredStageAllowed(
    [cls.lifecycleStage, cls.rawStage, cls.capability, wf.stem],
    convention,
  );
}

function resolveDedicatedWorkflowFiles(
  generalRuns: readonly Record<string, unknown>[],
  snapshot: RepoSnapshotInput | undefined,
  convention: RepoConventionSummary | undefined,
  repoMetadata: RepoLiveMetadata | undefined,
  registry: OrgRegistrySnapshot,
): readonly string[] {
  const discovered = repoMetadata?.workflows ?? convention?.discoveredWorkflows;
  if (discovered?.length) {
    return discovered
      .filter((wf) => shouldPollDiscoveredWorkflow(wf, generalRuns, convention, registry))
      .map((wf) => wf.fileName);
  }
  return DEDICATED_STAGE_TUPLES.filter((item) =>
    shouldFetchStageWorkflow(item, generalRuns, snapshot, convention),
  ).map(([, , stem]) => `${stem}.yml`);
}

function isRunAtOrAfterCutoff(run: Record<string, unknown>, cutoffMs: number): boolean {
  const raw = run.updated_at || run.run_started_at || run.created_at || "";
  return isIsoAtOrAfterCutoff(raw, cutoffMs);
}

interface FetchMainBranchRunsResult {
  readonly runs: Record<string, unknown>[];
  readonly incompleteCoverage: boolean;
}

interface PaginateMainBranchRunsParams {
  readonly client: GitHubEtagClient;
  readonly basePath: string;
  readonly defaultBranch: string;
  readonly observedAt: string;
  readonly singleWorkflow: boolean;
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
  const { client, basePath, defaultBranch, observedAt, singleWorkflow, onWarning } = params;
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
        )
      : pageRes.runs.length < MAIN_BRANCH_RUNS_PER_PAGE;
    if (pageComplete) {
      return { runs: mergeAndDedupeRuns(pageLists), incompleteCoverage: false };
    }
  }

  return { runs: mergeAndDedupeRuns(pageLists), incompleteCoverage: true };
}

async function fetchMainBranchRuns(params: {
  readonly client: GitHubEtagClient;
  readonly owner: string;
  readonly repo: string;
  readonly defaultBranch: string;
  readonly observedAt: string;
  readonly primaryWorkflowFile?: string;
  readonly onWarning?: (message: string) => void;
}): Promise<FetchMainBranchRunsResult> {
  const { client, owner, repo, defaultBranch, observedAt, onWarning } = params;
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
    onWarning,
  });
  const emptyInferredPrimary =
    primaryFile !== PRIMARY_MAIN_CI_WORKFLOW_FILE &&
    !primary.incompleteCoverage &&
    primary.runs.length === 0;
  if (!primary.missingWorkflow && !emptyInferredPrimary) {
    return { runs: primary.runs, incompleteCoverage: primary.incompleteCoverage };
  }

  const fallbackPath = `${repoPrefix}/actions/runs?branch=${branchParam}&event=push&status=completed&per_page=${MAIN_BRANCH_RUNS_PER_PAGE}`;
  return paginateMainBranchRuns({
    client,
    basePath: fallbackPath,
    defaultBranch,
    observedAt,
    singleWorkflow: false,
    onWarning,
  });
}

export interface CollectedWorkflowRunsResult {
  readonly events: Record<string, unknown>[];
  readonly runTimingById: ReadonlyMap<string, WorkflowRunTiming>;
}

async function fetchGeneralRuns(params: CollectRepoWorkflowRunsParams): Promise<{
  readonly ok: boolean;
  readonly more?: boolean | undefined;
  readonly runs: Record<string, unknown>[];
}> {
  const { client, owner, repo, repoKey, onWarning } = params;
  try {
    const res = await client.getJson<{ workflow_runs?: Record<string, unknown>[] }>(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/runs?per_page=${GENERAL_RUNS_PER_PAGE}`,
      { project: slimWorkflowRunsResponse },
    );
    return {
      ok: true,
      more: res.hasNextPage,
      runs: Array.isArray(res.data?.workflow_runs) ? res.data.workflow_runs : [],
    };
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    if (!msg.includes("HTTP 404")) onWarning?.(repoKey, `workflow runs fetch failed: ${msg}`);
    return { ok: false, runs: [] };
  }
}

async function fetchDedicatedStageRunLists(
  params: CollectRepoWorkflowRunsParams,
  workflowFiles: readonly string[],
): Promise<Record<string, unknown>[][]> {
  if (workflowFiles.length === 0) return [];
  const { client, owner, repo, repoKey, onWarning } = params;
  return Promise.all(
    workflowFiles.map((workflowFile) =>
      fetchWorkflowFileRuns({
        client,
        owner,
        repo,
        workflowFile,
        onLimit: (msg) => params.onLimit?.(repoKey, msg),
        ...(onWarning ? { onWarning: (msg) => onWarning(repoKey, msg) } : {}),
      }),
    ),
  );
}

/**
 * Fetch recent general workflow runs plus dedicated stage workflow runs, dedupe by `run.id`,
 * apply optional `since` cutover filtering, and return canonical telemetry events,
 * default-branch `main-branch-ci` events, and positive run timings by `runId`.
 */
export async function collectRepoWorkflowRunsWithTiming(
  params: CollectRepoWorkflowRunsParams,
): Promise<CollectedWorkflowRunsResult> {
  const { client, owner, repo, repoKey, snapshot, observedAt, onWarning } = params;
  const registry = params.registry ?? DEFAULT_ORG_REGISTRY;
  const convention = params.convention ?? snapshot?.convention;
  const cutoff = parseSinceCutoff(params.since);
  const resolvedBranch = params.defaultBranch?.trim() || "main";

  const primaryWorkflowFile = resolvePrimaryCiWorkflowFile(
    params.capabilities,
    params.repoMetadata,
    PRIMARY_MAIN_CI_WORKFLOW_FILE,
  );
  const [generalResult, mainBranchResult] = await Promise.all([
    fetchGeneralRuns(params),
    fetchMainBranchRuns({
      client,
      owner,
      repo,
      defaultBranch: resolvedBranch,
      observedAt,
      primaryWorkflowFile,
      ...(onWarning ? { onWarning: (msg) => onWarning(repoKey, msg) } : {}),
    }),
  ]);

  if (mainBranchResult.incompleteCoverage) {
    params.onLimit?.(repoKey, "Main branch · incomplete history");
  }
  const mainCiEvents = mainBranchResult.incompleteCoverage
    ? [buildMainBranchCoverageEvent(repoKey, resolvedBranch, false, observedAt)]
    : extractMainBranchCiEvents(
        mainBranchResult.runs,
        repoKey,
        resolvedBranch,
        observedAt,
        registry,
      );
  if (!generalResult.ok) return { events: mainCiEvents, runTimingById: new Map() };

  const generalRuns = generalResult.runs;
  if (
    generalResult.more ||
    (generalResult.more === undefined && generalRuns.length >= GENERAL_RUNS_PER_PAGE)
  ) {
    params.onLimit?.(repoKey, `Workflows · ${generalRuns.length} recent runs`);
  }
  const neededWorkflowFiles = resolveDedicatedWorkflowFiles(
    generalRuns,
    snapshot,
    convention,
    params.repoMetadata,
    registry,
  );
  const stageRunLists = await fetchDedicatedStageRunLists(params, neededWorkflowFiles);
  const dedupedRuns = mergeAndDedupeRuns([generalRuns, ...stageRunLists]);
  const mergedRuns = cutoff
    ? dedupedRuns.filter((run) => isRunAtOrAfterCutoff(run, cutoff.ms))
    : dedupedRuns;
  const observedAtMs = Date.parse(observedAt);
  const [jobTimingsByRunKey, billingByRunId] = await Promise.all([
    params.jobTimingFetcher?.collectForRuns({
      owner,
      repo,
      repoKey,
      runs: mergedRuns,
      observedAtMs: Number.isFinite(observedAtMs) ? observedAtMs : Date.now(),
    }),
    params.runBillingFetcher?.collectForRuns({
      owner,
      repo,
      repoKey,
      runs: mergedRuns,
      ...compactObject({ coldBudget: params.billingColdBudget }),
    }),
  ]);
  const runEvents = mapWorkflowRunsToEvents({
    runs: mergedRuns,
    repoKey,
    artifactSpanRunIds: params.artifactSpanRunIds,
    artifactLaneOutcomeRunIds: params.artifactLaneOutcomeRunIds,
    observedAt,
    registry,
    ...compactObject({
      artifactFailedSpanRunIds: params.artifactFailedSpanRunIds,
      defaultHarness: convention?.defaultAdapter || undefined,
      jobTimingsByRunKey,
      billingByRunId: billingByRunId && billingByRunId.size > 0 ? billingByRunId : undefined,
    }),
  });
  return {
    events: [...runEvents, ...mainCiEvents],
    runTimingById: collectPositiveRunTimings(mergedRuns),
  };
}

/**
 * Live GitHub Actions workflow run fetcher for `slices/daemon`, including dedicated
 * conditional-ETag requests for `triage-work-item.yml`, `explore.yml`, and `research.yml`
 * so high-volume PR pipelines never crowd out Intake/Context stage telemetry.
 */

import { DEFAULT_ORG_REGISTRY } from "../../shared/registry-defaults.ts";
import type {
  OrgRegistrySnapshot,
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
import { extractWorkflowStem, mapWorkflowRunsToEvents } from "./telemetry-mappers.ts";
import { isIsoAtOrAfterCutoff, parseSinceCutoff, type SinceCutoff } from "./telemetry-since.ts";
import { classifyWorkflowStem } from "./workflow-taxonomy.ts";

export { parseSinceCutoff, type SinceCutoff };

const GENERAL_RUNS_PER_PAGE = 50;

import { fetchWorkflowFileRuns, mergeAndDedupeRuns } from "./workflow-pages.ts";

export { mergeAndDedupeRuns };

const MAIN_BRANCH_RUNS_MAX_PAGES = 5;
const PRIMARY_MAIN_CI_WORKFLOW_FILE = "pr-require-checks.yml";
const DEDICATED_STAGE_WORKFLOWS = Object.freeze([
  Object.freeze({
    stage: "intake" as const,
    capability: "work-triage" as const,
    stem: "triage-work-item",
    workflowFile: "triage-work-item.yml",
  }),
  Object.freeze({
    stage: "dossier" as const,
    capability: "exploration" as const,
    stem: "explore",
    workflowFile: "explore.yml",
  }),
  Object.freeze({
    stage: "dossier" as const,
    capability: "research" as const,
    stem: "research",
    workflowFile: "research.yml",
  }),
]);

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
  readonly artifactSpanRunIds: ReadonlySet<string>;
  readonly artifactLaneOutcomeRunIds: ReadonlySet<string>;
  readonly artifactFailedSpanRunIds?: ReadonlySet<string>;
  readonly observedAt: string;
  readonly since?: string;
  readonly jobTimingFetcher?: JobTimingFetcher;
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
  item: (typeof DEDICATED_STAGE_WORKFLOWS)[number],
  generalRuns: readonly Record<string, unknown>[],
  snapshot: RepoSnapshotInput | undefined,
  convention: RepoConventionSummary | undefined,
): boolean {
  const candidates: readonly string[] = [item.stage, item.stem, item.capability];
  const explicitEnabled = convention?.explicitEnabledStages;
  const activeEnabled = explicitEnabled ?? convention?.enabledStages;
  if (activeEnabled?.some((name) => candidates.includes(name))) {
    return true;
  }
  if (hasCompletedStageRun(generalRuns, item.stem)) return false;
  if (convention?.disabledStages.some((name) => candidates.includes(name))) {
    return false;
  }
  if (explicitEnabled !== undefined && explicitEnabled.length > 0) {
    return false;
  }
  return (snapshot?.prs.length ?? 0) > 0 || Boolean(convention?.hasAutomationConfig);
}

function resolveDedicatedWorkflowFiles(
  generalRuns: readonly Record<string, unknown>[],
  snapshot: RepoSnapshotInput | undefined,
  convention: RepoConventionSummary | undefined,
  repoMetadata: RepoLiveMetadata | undefined,
  registry: OrgRegistrySnapshot,
): readonly string[] {
  const discovered = repoMetadata?.workflows ?? convention?.discoveredWorkflows;
  if (discovered && discovered.length > 0) {
    const out: string[] = [];
    for (const wf of discovered) {
      if (wf.state !== "active") continue;
      const cls = classifyWorkflowStem(wf.stem, registry);
      if (cls?.lifecycleStage !== "intake" && cls?.lifecycleStage !== "dossier") continue;
      if (hasCompletedStageRun(generalRuns, wf.stem)) continue;
      out.push(wf.fileName);
    }
    return out;
  }
  return DEDICATED_STAGE_WORKFLOWS.filter((item) =>
    shouldFetchStageWorkflow(item, generalRuns, snapshot, convention),
  ).map((item) => item.workflowFile);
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

async function paginateMainBranchRuns(
  params: PaginateMainBranchRunsParams,
): Promise<FetchMainBranchRunsResult & { readonly missingWorkflow?: boolean }> {
  const { client, basePath, defaultBranch, observedAt, singleWorkflow, onWarning } = params;
  const pageLists: Record<string, unknown>[][] = [];

  for (let page = 1; page <= MAIN_BRANCH_RUNS_MAX_PAGES; page += 1) {
    let pageRuns: Record<string, unknown>[];
    try {
      const res = await client.getJson<{
        workflow_runs?: Record<string, unknown>[];
      }>(`${basePath}&page=${page}`, { project: slimWorkflowRunsResponse });
      pageRuns = Array.isArray(res.data?.workflow_runs) ? res.data.workflow_runs : [];
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (msg.includes("HTTP 404")) {
        if (singleWorkflow && page === 1) {
          return { runs: [], incompleteCoverage: false, missingWorkflow: true };
        }
        return {
          runs: mergeAndDedupeRuns(pageLists),
          incompleteCoverage: page > 1,
        };
      }
      onWarning?.(`main-branch workflow runs fetch failed (page ${page}): ${msg}`);
      return { runs: [], incompleteCoverage: true };
    }

    pageLists.push(pageRuns);
    // Single-workflow listings are chronologically complete back to `oldestMs <= windowStartMs`,
    // whereas mixed-workflow `/actions/runs` pages can span 7d via one chatty workflow while an
    // older failing workflow sits on an unread page, so fallback only completes on a short page.
    const pageComplete = singleWorkflow
      ? hasCompleteMainWindowCoverage(
          pageRuns,
          observedAt,
          MAIN_BRANCH_RUNS_PER_PAGE,
          defaultBranch,
        )
      : pageRuns.length < MAIN_BRANCH_RUNS_PER_PAGE;
    if (pageComplete) {
      return {
        runs: mergeAndDedupeRuns(pageLists),
        incompleteCoverage: false,
      };
    }
  }

  return {
    runs: mergeAndDedupeRuns(pageLists),
    incompleteCoverage: true,
  };
}

async function fetchMainBranchRuns(params: {
  readonly client: GitHubEtagClient;
  readonly owner: string;
  readonly repo: string;
  readonly defaultBranch: string;
  readonly observedAt: string;
  readonly onWarning?: (message: string) => void;
}): Promise<FetchMainBranchRunsResult> {
  const { client, owner, repo, defaultBranch, observedAt, onWarning } = params;
  const repoPrefix = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  const branchParam = encodeURIComponent(defaultBranch);
  const primaryPath = `${repoPrefix}/actions/workflows/${encodeURIComponent(PRIMARY_MAIN_CI_WORKFLOW_FILE)}/runs?branch=${branchParam}&status=completed&per_page=${MAIN_BRANCH_RUNS_PER_PAGE}`;

  const primary = await paginateMainBranchRuns({
    client,
    basePath: primaryPath,
    defaultBranch,
    observedAt,
    singleWorkflow: true,
    onWarning,
  });
  if (!primary.missingWorkflow) {
    return {
      runs: primary.runs,
      incompleteCoverage: primary.incompleteCoverage,
    };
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

/**
 * Fetch recent general workflow runs plus dedicated `triage-work-item.yml` /
 * `explore.yml` / `research.yml` runs (when enabled or missing from top-50), dedupe by `run.id`,
 * apply optional `since` cutover filtering, and return canonical telemetry events,
 * default-branch `main-branch-ci` events, and positive run timings by `runId`.
 */
export async function collectRepoWorkflowRunsWithTiming(
  params: CollectRepoWorkflowRunsParams,
): Promise<CollectedWorkflowRunsResult> {
  const {
    client,
    owner,
    repo,
    repoKey,
    defaultBranch,
    snapshot,
    artifactSpanRunIds,
    artifactLaneOutcomeRunIds,
    observedAt,
    since,
    onWarning,
  } = params;
  const registry = params.registry ?? DEFAULT_ORG_REGISTRY;
  const convention = params.convention ?? snapshot?.convention;
  const cutoff = parseSinceCutoff(since);

  const resolvedBranch = defaultBranch?.trim() || "main";
  const [generalResult, mainBranchResult] = await Promise.all([
    client
      .getJson<{ workflow_runs?: Record<string, unknown>[] }>(
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/runs?per_page=${GENERAL_RUNS_PER_PAGE}`,
        { project: slimWorkflowRunsResponse },
      )
      .then((res) => ({
        ok: true as const,
        more: res.hasNextPage,
        runs: Array.isArray(res.data?.workflow_runs) ? res.data.workflow_runs : [],
      }))
      .catch((error: unknown) => {
        const msg = error instanceof Error ? error.message : String(error);
        if (!msg.includes("HTTP 404")) {
          onWarning?.(repoKey, `workflow runs fetch failed: ${msg}`);
        }
        return { ok: false as const, runs: [] as Record<string, unknown>[] };
      }),
    fetchMainBranchRuns({
      client,
      owner,
      repo,
      defaultBranch: resolvedBranch,
      observedAt,
      ...(onWarning ? { onWarning: (msg) => onWarning(repoKey, msg) } : {}),
    }),
  ]);

  if (mainBranchResult.incompleteCoverage)
    params.onLimit?.(repoKey, "Main branch · incomplete history");

  const mainCoverageComplete = !mainBranchResult.incompleteCoverage;
  const mainCiEvents = mainCoverageComplete
    ? extractMainBranchCiEvents(
        mainBranchResult.runs,
        repoKey,
        resolvedBranch,
        observedAt,
        registry,
      )
    : [buildMainBranchCoverageEvent(repoKey, resolvedBranch, false, observedAt)];

  if (!generalResult.ok) {
    return { events: mainCiEvents, runTimingById: new Map() };
  }
  const generalRuns = generalResult.runs;
  if (
    generalResult.more ||
    (generalResult.more === undefined && generalRuns.length >= GENERAL_RUNS_PER_PAGE)
  )
    params.onLimit?.(repoKey, `Workflows · ${generalRuns.length} recent runs`);

  const neededWorkflowFiles = resolveDedicatedWorkflowFiles(
    generalRuns,
    snapshot,
    convention,
    params.repoMetadata,
    registry,
  );

  const stageRunLists =
    neededWorkflowFiles.length > 0
      ? await Promise.all(
          neededWorkflowFiles.map((workflowFile) =>
            fetchWorkflowFileRuns({
              client,
              owner,
              repo,
              workflowFile,
              onLimit: (msg) => params.onLimit?.(repoKey, msg),
              ...(onWarning ? { onWarning: (msg) => onWarning(repoKey, msg) } : {}),
            }),
          ),
        )
      : [];

  const dedupedRuns = mergeAndDedupeRuns([generalRuns, ...stageRunLists]);
  const mergedRuns = cutoff
    ? dedupedRuns.filter((run) => isRunAtOrAfterCutoff(run, cutoff.ms))
    : dedupedRuns;
  const observedAtMs = Date.parse(observedAt);
  const jobTimingsByRunKey = params.jobTimingFetcher
    ? await params.jobTimingFetcher.collectForRuns({
        owner,
        repo,
        repoKey,
        runs: mergedRuns,
        observedAtMs: Number.isFinite(observedAtMs) ? observedAtMs : Date.now(),
      })
    : undefined;
  const runEvents = mapWorkflowRunsToEvents({
    runs: mergedRuns,
    repoKey,
    artifactSpanRunIds,
    artifactLaneOutcomeRunIds,
    ...(params.artifactFailedSpanRunIds
      ? { artifactFailedSpanRunIds: params.artifactFailedSpanRunIds }
      : {}),
    observedAt,
    registry,
    ...(convention?.defaultAdapter ? { defaultHarness: convention.defaultAdapter } : {}),
    ...(jobTimingsByRunKey ? { jobTimingsByRunKey } : {}),
  });
  return {
    events: [...runEvents, ...mainCiEvents],
    runTimingById: collectPositiveRunTimings(mergedRuns),
  };
}

/**
 * Fetch recent general and dedicated stage workflow runs and map into canonical telemetry events.
 */
export async function collectRepoWorkflowRuns(
  params: CollectRepoWorkflowRunsParams,
): Promise<Record<string, unknown>[]> {
  const result = await collectRepoWorkflowRunsWithTiming(params);
  return result.events;
}

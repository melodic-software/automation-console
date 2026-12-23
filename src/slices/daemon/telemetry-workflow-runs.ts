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
import {
  collectPositiveRunTimings,
  parseIsoMs,
  type WorkflowRunTiming,
} from "./artifact-timing.ts";
import type { GitHubEtagClient } from "./github-etag-client.ts";
import type { JobTimingFetcher } from "./job-timing-fetcher.ts";
import { buildMainBranchCoverageEvent, extractMainBranchCiEvents } from "./main-branch-red.ts";
import { fetchMainBranchRuns, PRIMARY_MAIN_CI_WORKFLOW_FILE } from "./main-branch-runs-fetcher.ts";
import { resolvePrimaryCiWorkflowFile } from "./repo-capability-provider.ts";
import type { RunBillingFetcher } from "./run-billing-fetcher.ts";
import { extractWorkflowStem, mapWorkflowRunsToEvents } from "./telemetry-mappers.ts";
import { isIsoAtOrAfterCutoff, parseSinceCutoff } from "./telemetry-since.ts";
import {
  fetchWorkflowFileRuns,
  fetchWorkflowRunsPage,
  mergeAndDedupeRuns,
} from "./workflow-pages.ts";
import { classifyWorkflowStem } from "./workflow-taxonomy.ts";

const GENERAL_RUNS_PER_PAGE = 50;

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

function collectCompletedStems(runs: readonly Record<string, unknown>[]): ReadonlySet<string> {
  return new Set(
    runs
      .filter((run) => typeof run?.status === "string" && run.status.toLowerCase() === "completed")
      .map(extractWorkflowStem),
  );
}

function shouldFetchStageWorkflow(
  item: (typeof DEDICATED_STAGE_TUPLES)[number],
  completedStems: ReadonlySet<string>,
  snapshot: RepoSnapshotInput | undefined,
  convention: RepoConventionSummary | undefined,
): boolean {
  const [stage, capability, stem] = item;
  const candidates: readonly string[] = [stage, stem, capability];
  const explicitEnabled = convention?.explicitEnabledStages;
  const activeEnabled =
    explicitEnabled && explicitEnabled.length > 0 ? explicitEnabled : convention?.enabledStages;
  if (convention?.disabledStages.some((name) => candidates.includes(name))) return false;
  if (completedStems.has(stem)) return false;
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
  completedStems: ReadonlySet<string>,
  convention: RepoConventionSummary | undefined,
  registry: OrgRegistrySnapshot,
): boolean {
  if (wf.state !== "active" || completedStems.has(wf.stem)) return false;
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
  const completedStems = collectCompletedStems(generalRuns);
  const discovered = repoMetadata?.workflows ?? convention?.discoveredWorkflows;
  if (discovered?.length) {
    return discovered
      .filter((wf) => shouldPollDiscoveredWorkflow(wf, completedStems, convention, registry))
      .map((wf) => wf.fileName);
  }
  return DEDICATED_STAGE_TUPLES.filter((item) =>
    shouldFetchStageWorkflow(item, completedStems, snapshot, convention),
  ).map(([, , stem]) => `${stem}.yml`);
}

function isRunAtOrAfterCutoff(run: Record<string, unknown>, cutoffMs: number): boolean {
  const raw = run.updated_at || run.run_started_at || run.created_at || "";
  return isIsoAtOrAfterCutoff(raw, cutoffMs);
}

export interface CollectedWorkflowRunsResult {
  readonly events: Record<string, unknown>[];
  readonly runTimingById: ReadonlyMap<string, WorkflowRunTiming>;
  readonly rawRuns: readonly Record<string, unknown>[];
  readonly releaseWindowStartMs: number | null;
  readonly mainEvents: Record<string, unknown>[];
  readonly generalFailed: boolean;
  readonly mainFailed: boolean;
}

function computeReleaseWindowStartMs(
  generalRuns: readonly Record<string, unknown>[],
  truncated: boolean,
): number | null {
  if (!truncated) return null;
  let oldest = Number.POSITIVE_INFINITY;
  for (const run of generalRuns) {
    const ts = parseIsoMs(run?.created_at ?? run?.run_started_at ?? run?.updated_at);
    if (ts !== null && ts < oldest) oldest = ts;
  }
  return oldest;
}

async function fetchGeneralRuns(params: CollectRepoWorkflowRunsParams): Promise<{
  readonly ok: boolean;
  readonly failed: boolean;
  readonly hasMore: boolean;
  readonly runs: Record<string, unknown>[];
}> {
  const { client, owner, repo, repoKey, onWarning } = params;
  try {
    const page = await fetchWorkflowRunsPage(
      client,
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/runs?per_page=${GENERAL_RUNS_PER_PAGE}`,
      GENERAL_RUNS_PER_PAGE,
    );
    return { ok: true, failed: false, ...page };
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    const failed = !msg.includes("HTTP 404");
    if (failed) onWarning?.(repoKey, `workflow runs fetch failed: ${msg}`);
    return { ok: false, failed, hasMore: false, runs: [] };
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
    registry,
  );
  let mainFailed = false;
  const [generalResult, mainBranchResult] = await Promise.all([
    fetchGeneralRuns(params),
    fetchMainBranchRuns({
      client,
      owner,
      repo,
      repoKey,
      defaultBranch: resolvedBranch,
      observedAt,
      registry,
      primaryWorkflowFile,
      onWarning: (msg) => {
        mainFailed = true;
        onWarning?.(repoKey, msg);
      },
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
  if (!generalResult.ok) {
    return {
      events: [],
      mainEvents: mainCiEvents,
      generalFailed: generalResult.failed,
      mainFailed,
      runTimingById: new Map(),
      rawRuns: [],
      releaseWindowStartMs: Number.POSITIVE_INFINITY,
    };
  }

  const generalRuns = generalResult.runs;
  const generalRunsTruncated = generalResult.hasMore;
  if (generalRunsTruncated) {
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
    events: runEvents,
    mainEvents: mainCiEvents,
    generalFailed: false,
    mainFailed,
    runTimingById: collectPositiveRunTimings(mergedRuns),
    rawRuns: mergedRuns,
    releaseWindowStartMs: computeReleaseWindowStartMs(generalRuns, generalRunsTruncated),
  };
}

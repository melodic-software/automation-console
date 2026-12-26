import { execFile } from "node:child_process";

import { type HilExecFileImpl, isValidRepositoryName } from "../hil-validators.ts";
import {
  type NormalizedInventoryLabel,
  type NormalizedInventoryWorkflow,
  normalizeInventoryLabel,
  normalizeInventoryWorkflow,
  sortInventoryWorkflows,
} from "../hil-workflow-schema.ts";
import type { RepoConventionSummary } from "../terminal-shared.ts";
import {
  describeBrokenGhOutput,
  type HandoffCheckpoint,
  isPlainObject,
  normalizeWorkStatus,
  parseHandoffCheckpoint,
  tryParseJson,
} from "../terminal-shared.ts";
import {
  extractEntityOptionals,
  fetchGitHubPreviewSourceViaGh,
  fetchGitHubSubIssuesViaGh,
  type GitHubPreviewDeployment,
  type GitHubPreviewUrls,
  type GitHubSubIssueItem,
  hasRawFallbackPreviewUrl,
  hasRawPreviewMarker,
} from "./github-sub-issues.ts";
import {
  type AsyncResumeRequest,
  type CreatedGitHubIssue,
  type EntityActivityItem,
  executeAsyncResumeComment,
  executeCreateGitHubIssue,
  executeJobRerun,
  fetchGitHubIssuesListViaGh,
  type GitHubIssueListItem,
  type JobRerunRequest,
  normalizeEntityActivity,
} from "./hil-issue-actions.ts";

const GH_ENTITY_TIMEOUT_MS = 15_000;

interface GitHubEntitySnapshot {
  readonly kind: "pull_request" | "issue";
  readonly repository: string;
  readonly number: number;
  readonly title: string;
  readonly state: string;
  readonly url: string;
  readonly author?: string | undefined;
  readonly createdAt?: string | undefined;
  readonly updatedAt?: string | undefined;
  readonly body: string;
  readonly workStatus: string | null;
  readonly labels: readonly NormalizedInventoryLabel[];
  readonly handoffCheckpoint: HandoffCheckpoint | null;
  readonly activity?: readonly EntityActivityItem[] | undefined;
  readonly checks?: readonly Record<string, unknown>[] | undefined;
  readonly reviewThreads?: readonly Record<string, unknown>[] | undefined;
  readonly diffFiles?: readonly Record<string, unknown>[] | undefined;
  readonly subIssues?: readonly GitHubSubIssueItem[] | undefined;
  readonly previews?: readonly GitHubPreviewDeployment[] | undefined;
  readonly previewUrls?: GitHubPreviewUrls | undefined;
}

interface RepoInventoryData {
  readonly labels: readonly NormalizedInventoryLabel[];
  readonly workflows: readonly NormalizedInventoryWorkflow[];
  readonly source: string;
}

interface GitHubJobDetails {
  readonly name: string;
  readonly workflowName?: string | undefined;
  readonly workflowPath?: string | undefined;
  readonly runJobNames?: readonly string[] | undefined;
}

/** Injectable GitHub read/action adapter for entity inspection, reruns, and Async HIL resume. */
export interface HilEntityClient {
  readonly fetchInventory?: (repository: string) => Promise<RepoInventoryData>;
  readonly fetchPrEntity?: (repository: string, prNumber: number) => Promise<GitHubEntitySnapshot>;
  readonly fetchIssueEntity?: (
    repository: string,
    issueNumber: number,
  ) => Promise<GitHubEntitySnapshot>;
  readonly fetchIssuesList?: (
    repository: string,
    state: "open" | "closed" | "all",
  ) => Promise<readonly GitHubIssueListItem[]>;
  readonly createIssue?: (params: {
    readonly repository: string;
    readonly title: string;
    readonly body: string;
    readonly labels: readonly string[];
  }) => Promise<CreatedGitHubIssue>;
  readonly fetchJobDetails?: (repository: string, jobId: number) => Promise<GitHubJobDetails>;
  readonly rerunJob?: (params: JobRerunRequest) => Promise<void>;
  readonly postAsyncResume?: (params: AsyncResumeRequest) => Promise<void>;
}

const GH_ENTITY_MAX_BUFFER_BYTES = 8 * 1024 * 1024;

/** Default `gh` CLI subprocess executor with `shell: false`. */
export const defaultExecGh: HilExecFileImpl = (file, args, options) =>
  new Promise((resolve, reject) => {
    execFile(
      file,
      [...args],
      { shell: false, timeout: options.timeout, maxBuffer: GH_ENTITY_MAX_BUFFER_BYTES },
      (err, stdout, stderr) => {
        if (err) reject(Object.assign(err, { stdout, stderr }));
        else resolve({ stdout, stderr });
      },
    );
  });

async function runGhJson<T>(execImpl: HilExecFileImpl, args: readonly string[]): Promise<T> {
  const res = await execImpl("gh", args, { shell: false, timeout: GH_ENTITY_TIMEOUT_MS });
  const reply = tryParseJson(res?.stdout ?? "{}");
  if (!reply.ok) throw new Error(describeBrokenGhOutput(`gh ${args.slice(0, 2).join(" ")}`));
  return reply.value as T;
}

function normalizeSortedLabels(raw: readonly Record<string, unknown>[]) {
  return Object.freeze(
    raw
      .map((l) => normalizeInventoryLabel(l))
      .filter((l) => l.name !== "")
      .sort((a, b) => a.name.localeCompare(b.name)),
  );
}

function toNormalizedWorkflow(w: Record<string, unknown>, requireExplicitDispatch = false) {
  const hasWorkflowDispatch =
    typeof w.hasWorkflowDispatch === "boolean" ? w.hasWorkflowDispatch : !requireExplicitDispatch;
  return normalizeInventoryWorkflow({
    id: typeof w.id === "number" ? w.id : null,
    ...(typeof w.name === "string" ? { name: w.name } : {}),
    ...(typeof w.fileName === "string" ? { fileName: w.fileName } : {}),
    ...(typeof w.path === "string" ? { path: w.path } : {}),
    state: typeof w.state === "string" ? w.state : "active",
    html_url: typeof w.html_url === "string" ? w.html_url : "",
    ...(typeof w.yaml === "string" ? { yaml: w.yaml } : { hasWorkflowDispatch }),
  });
}

async function fetchWorkflowYaml(
  execFileImpl: HilExecFileImpl,
  repo: string,
  wfPath: string,
): Promise<string | null> {
  if (!wfPath.startsWith(".github/workflows/") || !/\.ya?ml$/iu.test(wfPath)) return null;
  const fileName = wfPath.split("/").at(-1) ?? "";
  if (fileName.startsWith("_")) return null;
  try {
    const raw = await runGhJson<Record<string, unknown>>(execFileImpl, [
      "api",
      `/repos/${repo}/contents/${wfPath}`,
    ]);
    if (typeof raw.content !== "string") return null;
    const encoding = raw.encoding === "base64" || !raw.encoding ? "base64" : "utf8";
    return Buffer.from(raw.content.replace(/\s+/gu, ""), encoding).toString("utf8");
  } catch {
    return null;
  }
}

async function hydrateLiveWorkflows(
  execFileImpl: HilExecFileImpl,
  repo: string,
  workflows: readonly Record<string, unknown>[],
): Promise<readonly NormalizedInventoryWorkflow[]> {
  const hydrated = await Promise.all(
    workflows.map(async (w) => {
      const wfPath = typeof w.path === "string" ? w.path : "";
      const active = (typeof w.state === "string" ? w.state : "active") === "active";
      const yaml = active ? await fetchWorkflowYaml(execFileImpl, repo, wfPath) : null;
      return toNormalizedWorkflow(
        yaml === null ? { ...w, hasWorkflowDispatch: false } : { ...w, yaml },
        true,
      );
    }),
  );
  return sortInventoryWorkflows(hydrated);
}

/** Resolve live or snapshot-fallback label and dispatchable workflow inventory for a repository. */
export async function resolveRepoInventoryData(params: {
  readonly repo: string;
  readonly entityClient?: HilEntityClient | undefined;
  readonly execFileImpl?: HilExecFileImpl | undefined;
  readonly conventions: readonly RepoConventionSummary[];
}): Promise<RepoInventoryData> {
  const { repo, entityClient, execFileImpl, conventions } = params;
  if (entityClient?.fetchInventory) return entityClient.fetchInventory(repo);
  if (isValidRepositoryName(repo) && execFileImpl) {
    try {
      const [rawLabels, rawWf] = await Promise.all([
        runGhJson<readonly Record<string, unknown>[]>(execFileImpl, [
          "api",
          `/repos/${repo}/labels?per_page=100`,
        ]),
        runGhJson<{ readonly workflows?: readonly Record<string, unknown>[] }>(execFileImpl, [
          "api",
          `/repos/${repo}/actions/workflows?per_page=100`,
        ]),
      ]);
      return {
        labels: normalizeSortedLabels(Array.isArray(rawLabels) ? rawLabels : []),
        workflows: await hydrateLiveWorkflows(
          execFileImpl,
          repo,
          Array.isArray(rawWf?.workflows) ? rawWf.workflows : [],
        ),
        source: "github-live",
      };
    } catch {
      void 0;
    }
  }
  const lower = repo.toLowerCase();
  const conv = conventions.find(
    (c) =>
      c.repository.toLowerCase() === lower ||
      c.repository.split("/").at(-1)?.toLowerCase() === lower,
  );
  const wfs = (conv?.discoveredWorkflows ?? []).map((w) =>
    toNormalizedWorkflow({ ...w, path: `.github/workflows/${w.fileName}` }),
  );
  return {
    labels: normalizeSortedLabels(
      (conv?.discoveredLabels ?? []) as unknown as readonly Record<string, unknown>[],
    ),
    workflows: sortInventoryWorkflows(wfs),
    source: conv ? "snapshot-repo-convention" : "empty-fallback",
  };
}

function deriveEntityWorkStatus(
  raw: Record<string, unknown>,
  labels: readonly NormalizedInventoryLabel[],
): string | null {
  const direct = normalizeWorkStatus(typeof raw.workStatus === "string" ? raw.workStatus : null);
  if (direct) return direct;
  for (const label of labels) {
    const matched =
      normalizeWorkStatus(label.name) ??
      normalizeWorkStatus(label.name.replace(/^status[:/]/iu, ""));
    if (matched) return matched;
  }
  return labels.some((l) => l.role === "human-gate") ? "needs-human" : null;
}

/** Fetch a live pull request or issue entity snapshot via `gh` CLI (`shell: false`). */
export async function fetchGitHubEntityViaGh(
  kind: "pull_request" | "issue",
  repository: string,
  num: number,
  execImpl: HilExecFileImpl,
): Promise<GitHubEntitySnapshot> {
  const fields =
    kind === "pull_request"
      ? "number,title,state,url,body,author,createdAt,updatedAt,labels,comments,reviews,statusCheckRollup,files"
      : "number,title,state,url,body,author,createdAt,updatedAt,labels,comments";
  const [raw, subIssues] = await Promise.all([
    runGhJson<Record<string, unknown>>(execImpl, [
      kind === "pull_request" ? "pr" : "issue",
      "view",
      String(num),
      "--repo",
      repository,
      "--json",
      fields,
    ]),
    kind === "issue" ? fetchGitHubSubIssuesViaGh(repository, num, execImpl) : Promise.resolve([]),
  ]);
  const previewSource =
    hasRawPreviewMarker(raw) || hasRawFallbackPreviewUrl(raw)
      ? await fetchGitHubPreviewSourceViaGh(kind, repository, num, execImpl)
      : null;
  const body = typeof raw.body === "string" ? raw.body : "";
  const labels = (Array.isArray(raw.labels) ? raw.labels : []).map((l) =>
    normalizeInventoryLabel(isPlainObject(l) ? l : {}),
  );
  return Object.freeze({
    kind,
    repository,
    number: num,
    title: String(raw.title ?? `${kind} #${num}`),
    state: String(raw.state ?? "OPEN"),
    url: String(raw.url ?? ""),
    body,
    workStatus: deriveEntityWorkStatus(raw, labels),
    labels: Object.freeze(labels),
    handoffCheckpoint: parseHandoffCheckpoint(body),
    ...extractEntityOptionals(raw, normalizeEntityActivity(raw), subIssues, previewSource),
  });
}

function extractJobNames(jobs: unknown): readonly string[] {
  if (!Array.isArray(jobs)) return [];
  return jobs
    .map((j) => (isPlainObject(j) && typeof j.name === "string" ? j.name.trim() : ""))
    .filter(Boolean);
}

async function fetchAllRunJobNames(
  repository: string,
  runId: number,
  execImpl: HilExecFileImpl,
): Promise<readonly string[]> {
  const names: string[] = [];
  let totalCount = 0;
  for (let page = 1; page <= 10; page += 1) {
    const res = await runGhJson<{ readonly total_count?: number; readonly jobs?: unknown }>(
      execImpl,
      ["api", `/repos/${repository}/actions/runs/${runId}/jobs?per_page=100&page=${page}`],
    );
    const batch = extractJobNames(res?.jobs);
    if (typeof res?.total_count === "number") totalCount = res.total_count;
    names.push(...batch);
    if (batch.length < 100 || (totalCount > 0 && names.length >= totalCount)) break;
  }
  if (totalCount > names.length) {
    throw new Error(`Incomplete run job list (${names.length} of ${totalCount}) for run ${runId}`);
  }
  return Object.freeze(names);
}

/** Fetch authoritative job, run workflow path, and sibling run jobs before permitting any rerun. */
export async function fetchGitHubJobViaGh(
  repository: string,
  jobId: number,
  execImpl: HilExecFileImpl,
): Promise<GitHubJobDetails> {
  const raw = await runGhJson<Record<string, unknown>>(execImpl, [
    "api",
    `/repos/${repository}/actions/jobs/${jobId}`,
  ]);
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  const workflowName = typeof raw.workflow_name === "string" ? raw.workflow_name.trim() : undefined;
  const runId = typeof raw.run_id === "number" && Number.isSafeInteger(raw.run_id) ? raw.run_id : 0;
  if (!name || runId <= 0) {
    throw new Error(`Incomplete authoritative job metadata for job ${jobId}`);
  }
  const [run, runJobNames] = await Promise.all([
    runGhJson<Record<string, unknown>>(execImpl, [
      "api",
      `/repos/${repository}/actions/runs/${runId}`,
    ]),
    fetchAllRunJobNames(repository, runId, execImpl),
  ]);
  const workflowPath = typeof run.path === "string" ? run.path.trim() : "";
  if (!workflowPath) throw new Error(`Missing workflow path for run ${runId}`);
  return Object.freeze({ name, workflowName, workflowPath, runJobNames });
}

export type ResolvedEntityClient = Required<Omit<HilEntityClient, "fetchInventory">>;

/** Fill each action an injected client leaves out with its `gh` CLI version. */
export function resolveEntityClient(
  injected: HilEntityClient | undefined,
  execImpl: HilExecFileImpl,
): ResolvedEntityClient {
  return {
    fetchPrEntity: (repo, num) =>
      injected?.fetchPrEntity
        ? injected.fetchPrEntity(repo, num)
        : fetchGitHubEntityViaGh("pull_request", repo, num, execImpl),
    fetchIssueEntity: (repo, num) =>
      injected?.fetchIssueEntity
        ? injected.fetchIssueEntity(repo, num)
        : fetchGitHubEntityViaGh("issue", repo, num, execImpl),
    fetchIssuesList: (repo, state) =>
      injected?.fetchIssuesList
        ? injected.fetchIssuesList(repo, state)
        : fetchGitHubIssuesListViaGh(repo, state, execImpl),
    createIssue: (params) =>
      injected?.createIssue
        ? injected.createIssue(params)
        : executeCreateGitHubIssue({ ...params, execImpl }),
    fetchJobDetails: (repo, jobId) =>
      injected?.fetchJobDetails
        ? injected.fetchJobDetails(repo, jobId)
        : fetchGitHubJobViaGh(repo, jobId, execImpl),
    rerunJob: (params) =>
      injected?.rerunJob ? injected.rerunJob(params) : executeJobRerun({ ...params, execImpl }),
    postAsyncResume: (params) =>
      injected?.postAsyncResume
        ? injected.postAsyncResume(params)
        : executeAsyncResumeComment({ ...params, execImpl }),
  };
}

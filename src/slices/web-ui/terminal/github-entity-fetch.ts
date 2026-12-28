import { execFile } from "node:child_process";

import { type HilExecFileImpl, isValidRepositoryName } from "../hil-validators.ts";
import {
  type NormalizedInventoryLabel,
  type NormalizedInventoryWorkflow,
  normalizeInventoryLabel,
  normalizeInventoryWorkflow,
  sortInventoryWorkflows,
} from "../hil-workflow-schema.ts";
import {
  type HandoffCheckpoint,
  isPlainObject,
  normalizeWorkStatus,
  parseHandoffCheckpoint,
  type RepoConventionSummary,
} from "../terminal-shared.ts";
import { readEntityAttachments } from "./entity-attachments-reader.ts";
import { discoverEntityPreviews, readHistoricalPreviews } from "./entity-preview-discovery.ts";
import { ENTITY_PAGE_SIZE, type EntityTarget, readEntityJson } from "./entity-read.ts";
import type { PreviewUrls } from "./github-preview-fallback.ts";
import type { PreviewDeployment } from "./github-preview-markers.ts";
import { fetchSubIssues, type GitHubSubIssueItem } from "./github-sub-issues.ts";
import {
  type AsyncResumeRequest,
  type CreatedGitHubIssue,
  type EntityActivityItem,
  executeAsyncResumeComment,
  executeCreateGitHubIssue,
  executeJobRerun,
  executePlainComment,
  fetchGitHubIssuesListViaGh,
  type GitHubIssueListItem,
  type JobRerunRequest,
  normalizeEntityActivity,
  type PlainCommentRequest,
} from "./hil-issue-actions.ts";
import { latestHoldReason } from "./pr-hold-reason.ts";

interface GitHubEntitySnapshot extends EntityTarget {
  readonly headSha?: string;
  readonly holdReason?: string | undefined;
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
  readonly previews?: readonly PreviewDeployment[] | undefined;
  readonly previewUrls?: PreviewUrls | undefined;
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
  readonly postComment?: (params: PlainCommentRequest) => Promise<void>;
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
    const raw = await readEntityJson<Record<string, unknown>>(execFileImpl, [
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
        readEntityJson<readonly Record<string, unknown>[]>(execFileImpl, [
          "api",
          `/repos/${repo}/labels?per_page=${ENTITY_PAGE_SIZE}`,
        ]),
        readEntityJson<{ readonly workflows?: readonly Record<string, unknown>[] }>(execFileImpl, [
          "api",
          `/repos/${repo}/actions/workflows?per_page=${ENTITY_PAGE_SIZE}`,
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

const ENTITY_FIELDS = "number,title,state,url,body,author,createdAt,updatedAt,labels,comments";
const PR_FIELDS = `${ENTITY_FIELDS},headRefOid,reviews,statusCheckRollup,files`;

async function readEntityView(target: EntityTarget, execImpl: HilExecFileImpl) {
  const isPr = target.kind === "pull_request";
  const raw = await readEntityJson<Record<string, unknown>>(execImpl, [
    isPr ? "pr" : "issue",
    "view",
    String(target.number),
    "--repo",
    target.repository,
    "--json",
    isPr ? PR_FIELDS : ENTITY_FIELDS,
  ]);
  const activity = normalizeEntityActivity(raw);
  const history = await readHistoricalPreviews(target, raw, activity, execImpl);
  return { raw, activity, history };
}

/** Fetch a live pull request or issue entity snapshot via `gh` CLI (`shell: false`). */
export async function fetchGitHubEntityViaGh(
  kind: EntityTarget["kind"],
  repository: string,
  num: number,
  execImpl: HilExecFileImpl,
): Promise<GitHubEntitySnapshot> {
  const target = { kind, repository, number: num };
  const [{ raw, activity, history }, subIssues, attachments] = await Promise.all([
    readEntityView(target, execImpl),
    fetchSubIssues(target, execImpl),
    readEntityAttachments(target, execImpl),
  ]);
  const author =
    isPlainObject(raw.author) && typeof raw.author.login === "string"
      ? raw.author.login
      : undefined;
  const body = typeof raw.body === "string" ? raw.body : "";
  const labels = (Array.isArray(raw.labels) ? raw.labels : []).map((l) =>
    normalizeInventoryLabel(isPlainObject(l) ? l : {}),
  );
  return Object.freeze({
    ...target,
    title: String(raw.title ?? `${kind} #${num}`),
    state: String(raw.state ?? "OPEN"),
    url: String(raw.url ?? ""),
    body,
    workStatus: deriveEntityWorkStatus(raw, labels),
    holdReason: latestHoldReason(raw.comments, raw.headRefOid),
    ...(typeof raw.headRefOid === "string" ? { headSha: raw.headRefOid } : {}),
    labels: Object.freeze(labels),
    handoffCheckpoint: parseHandoffCheckpoint(body),
    ...(author ? { author } : {}),
    ...(typeof raw.createdAt === "string" ? { createdAt: raw.createdAt } : {}),
    ...(typeof raw.updatedAt === "string" ? { updatedAt: raw.updatedAt } : {}),
    ...(activity.length > 0 ? { activity } : {}),
    ...(Array.isArray(raw.statusCheckRollup)
      ? { checks: raw.statusCheckRollup.filter(isPlainObject) }
      : {}),
    ...(Array.isArray(raw.files) ? { diffFiles: raw.files.filter(isPlainObject) } : {}),
    ...(subIssues.length > 0 ? { subIssues } : {}),
    ...discoverEntityPreviews(attachments, history),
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
    const res = await readEntityJson<{ readonly total_count?: number; readonly jobs?: unknown }>(
      execImpl,
      [
        "api",
        `/repos/${repository}/actions/runs/${runId}/jobs?per_page=${ENTITY_PAGE_SIZE}&page=${page}`,
      ],
    );
    const batch = extractJobNames(res?.jobs);
    if (typeof res?.total_count === "number") totalCount = res.total_count;
    names.push(...batch);
    if (batch.length < ENTITY_PAGE_SIZE || (totalCount > 0 && names.length >= totalCount)) break;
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
  const raw = await readEntityJson<Record<string, unknown>>(execImpl, [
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
    readEntityJson<Record<string, unknown>>(execImpl, [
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
      injected?.fetchPrEntity?.(repo, num) ??
      fetchGitHubEntityViaGh("pull_request", repo, num, execImpl),
    fetchIssueEntity: (repo, num) =>
      injected?.fetchIssueEntity?.(repo, num) ??
      fetchGitHubEntityViaGh("issue", repo, num, execImpl),
    fetchIssuesList: (repo, state) =>
      injected?.fetchIssuesList?.(repo, state) ?? fetchGitHubIssuesListViaGh(repo, state, execImpl),
    createIssue: (params) =>
      injected?.createIssue?.(params) ?? executeCreateGitHubIssue({ ...params, execImpl }),
    fetchJobDetails: (repo, jobId) =>
      injected?.fetchJobDetails?.(repo, jobId) ?? fetchGitHubJobViaGh(repo, jobId, execImpl),
    rerunJob: (params) => injected?.rerunJob?.(params) ?? executeJobRerun({ ...params, execImpl }),
    postComment: (params) =>
      injected?.postComment?.(params) ?? executePlainComment({ ...params, execImpl }),
    postAsyncResume: (params) =>
      injected?.postAsyncResume?.(params) ?? executeAsyncResumeComment({ ...params, execImpl }),
  };
}

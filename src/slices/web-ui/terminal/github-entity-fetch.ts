import { execFile } from "node:child_process";

import { type HilExecFileImpl, isValidRepositoryName } from "../hil-validators.ts";
import {
  type NormalizedInventoryLabel,
  type NormalizedInventoryWorkflow,
  normalizeInventoryLabel,
  normalizeInventoryWorkflow,
  parseWorkflowDispatchInputs,
  sortInventoryWorkflows,
} from "../hil-workflow-schema.ts";
import type { RepoConventionSummary } from "../terminal-shared.ts";
import {
  type HandoffCheckpoint,
  isPlainObject,
  normalizeWorkStatus,
  parseHandoffCheckpoint,
} from "../terminal-shared.ts";

const GH_ENTITY_TIMEOUT_MS = 15_000;

interface GitHubEntitySnapshot {
  readonly kind: "pull_request" | "issue";
  readonly repository: string;
  readonly number: number;
  readonly title: string;
  readonly state: string;
  readonly url: string;
  readonly body: string;
  readonly workStatus: string | null;
  readonly labels: readonly NormalizedInventoryLabel[];
  readonly handoffCheckpoint: HandoffCheckpoint | null;
  readonly checks?: readonly Record<string, unknown>[] | undefined;
  readonly reviewThreads?: readonly Record<string, unknown>[] | undefined;
  readonly diffFiles?: readonly Record<string, unknown>[] | undefined;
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
  readonly fetchJobDetails?: (repository: string, jobId: number) => Promise<GitHubJobDetails>;
  readonly rerunJob?: (params: {
    readonly repository: string;
    readonly jobId: number;
    readonly runId?: number | undefined;
    readonly jobName: string;
  }) => Promise<void>;
  readonly postAsyncResume?: (params: {
    readonly repository: string;
    readonly targetKind: "issue" | "pull_request";
    readonly targetNumber: number;
    readonly decision: string;
    readonly commentBody: string;
    readonly checkpointId?: string | undefined;
  }) => Promise<void>;
}

/** Default `gh` CLI subprocess executor with `shell: false`. */
export const defaultExecGh: HilExecFileImpl = (file, args, options) =>
  new Promise((resolve, reject) => {
    execFile(file, [...args], { shell: false, timeout: options.timeout }, (err, stdout, stderr) => {
      if (err) reject(err);
      else resolve({ stdout, stderr });
    });
  });

async function runGhJson<T>(execImpl: HilExecFileImpl, args: readonly string[]): Promise<T> {
  const res = await execImpl("gh", args, { shell: false, timeout: GH_ENTITY_TIMEOUT_MS });
  return JSON.parse(res?.stdout ?? "{}") as T;
}

function normalizeSortedLabels(raw: readonly Record<string, unknown>[]) {
  return Object.freeze(
    raw
      .map((l) => normalizeInventoryLabel(l))
      .filter((l) => l.name !== "")
      .sort((a, b) => a.name.localeCompare(b.name)),
  );
}

function toNormalizedWorkflow(w: Record<string, unknown>) {
  return normalizeInventoryWorkflow({
    id: typeof w.id === "number" ? w.id : null,
    ...(typeof w.name === "string" ? { name: w.name } : {}),
    ...(typeof w.fileName === "string" ? { fileName: w.fileName } : {}),
    ...(typeof w.path === "string" ? { path: w.path } : {}),
    state: typeof w.state === "string" ? w.state : "active",
    html_url: typeof w.html_url === "string" ? w.html_url : "",
    inputs: typeof w.yaml === "string" ? parseWorkflowDispatchInputs(w.yaml) : [],
  });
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
        workflows: sortInventoryWorkflows(
          (Array.isArray(rawWf?.workflows) ? rawWf.workflows : []).map(toNormalizedWorkflow),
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

/** Fetch a live pull request or issue entity snapshot via `gh` CLI (`shell: false`). */
export async function fetchGitHubEntityViaGh(
  kind: "pull_request" | "issue",
  repository: string,
  num: number,
  execImpl: HilExecFileImpl,
): Promise<GitHubEntitySnapshot> {
  const fields =
    kind === "pull_request"
      ? "number,title,state,url,body,labels,statusCheckRollup,files"
      : "number,title,state,url,body,labels";
  const raw = await runGhJson<Record<string, unknown>>(execImpl, [
    kind === "pull_request" ? "pr" : "issue",
    "view",
    String(num),
    "--repo",
    repository,
    "--json",
    fields,
  ]);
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
    workStatus: normalizeWorkStatus(typeof raw.workStatus === "string" ? raw.workStatus : null),
    labels: Object.freeze(labels),
    handoffCheckpoint: parseHandoffCheckpoint(body),
    ...(Array.isArray(raw.statusCheckRollup)
      ? { checks: raw.statusCheckRollup.filter(isPlainObject) }
      : {}),
    ...(Array.isArray(raw.files) ? { diffFiles: raw.files.filter(isPlainObject) } : {}),
  });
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
  const [run, runJobs] = await Promise.all([
    runGhJson<Record<string, unknown>>(execImpl, [
      "api",
      `/repos/${repository}/actions/runs/${runId}`,
    ]),
    runGhJson<{ readonly jobs?: readonly Record<string, unknown>[] }>(execImpl, [
      "api",
      `/repos/${repository}/actions/runs/${runId}/jobs?per_page=100`,
    ]),
  ]);
  const workflowPath = typeof run.path === "string" ? run.path.trim() : "";
  if (!workflowPath) {
    throw new Error(`Missing workflow path for run ${runId}`);
  }
  const runJobNames = (Array.isArray(runJobs?.jobs) ? runJobs.jobs : [])
    .map((j) => (typeof j.name === "string" ? j.name.trim() : ""))
    .filter(Boolean);
  return Object.freeze({
    name,
    workflowName,
    workflowPath,
    runJobNames: Object.freeze(runJobNames),
  });
}

/** Build an escaped Async HIL resume comment body with neutralized HTML comment markers. */
export function buildAsyncResumeComment(params: {
  readonly decision: string;
  readonly checkpointId?: string | undefined;
  readonly rawNote: string;
  readonly resumedAt: string;
}): string {
  const note = params.rawNote.replaceAll("<!--", "<\\!--").replaceAll("-->", "--\\>");
  const envelope = JSON.stringify({
    decision: params.decision,
    ...(params.checkpointId ? { checkpointId: params.checkpointId } : {}),
    resumedAt: params.resumedAt,
  })
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e");
  return `<!-- async-hil-resume:v1 ${envelope} -->\n\nHuman decision: **${params.decision}**${note ? `\n\n${note}` : ""}`;
}

/** Execute a verified non-deploy job rerun via client adapter or `gh run rerun`. */
export async function executeJobRerun(params: {
  readonly entityClient?: HilEntityClient | undefined;
  readonly execImpl: HilExecFileImpl;
  readonly repository: string;
  readonly jobId: number;
  readonly runId?: number | undefined;
  readonly jobName: string;
}): Promise<void> {
  if (params.entityClient?.rerunJob) {
    await params.entityClient.rerunJob({
      repository: params.repository,
      jobId: params.jobId,
      runId: params.runId,
      jobName: params.jobName,
    });
    return;
  }
  await params.execImpl(
    "gh",
    ["run", "rerun", "--repo", params.repository, "--job", String(params.jobId)],
    { shell: false, timeout: GH_ENTITY_TIMEOUT_MS },
  );
}

/** Post an Async HIL resume comment via client adapter or `gh issue/pr comment`. */
export async function executeAsyncResumeComment(params: {
  readonly entityClient?: HilEntityClient | undefined;
  readonly execImpl: HilExecFileImpl;
  readonly repository: string;
  readonly targetKind: "issue" | "pull_request";
  readonly targetNumber: number;
  readonly decision: string;
  readonly commentBody: string;
  readonly checkpointId?: string | undefined;
}): Promise<void> {
  if (params.entityClient?.postAsyncResume) {
    await params.entityClient.postAsyncResume({
      repository: params.repository,
      targetKind: params.targetKind,
      targetNumber: params.targetNumber,
      decision: params.decision,
      commentBody: params.commentBody,
      checkpointId: params.checkpointId,
    });
    return;
  }
  await params.execImpl(
    "gh",
    [
      params.targetKind === "issue" ? "issue" : "pr",
      "comment",
      String(params.targetNumber),
      "--repo",
      params.repository,
      "--body",
      params.commentBody,
    ],
    { shell: false, timeout: GH_ENTITY_TIMEOUT_MS },
  );
}

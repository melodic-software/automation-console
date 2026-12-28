import { type HilExecFileImpl, isValidRepositoryName } from "../hil-validators.ts";
import { isPlainObject } from "../terminal-shared.ts";
import { ENTITY_PAGE_SIZE, readEntityJson } from "./entity-read.ts";
import type { ActiveRun } from "./sub-issue-status.ts";

const MAX_RUN_REPOSITORIES = 5;
const ACTIVE_RUN_STATUSES = ["in_progress", "queued"] as const;

function toActiveRun(repository: string, raw: Record<string, unknown>): ActiveRun {
  return {
    repository,
    branch: String(raw.head_branch ?? ""),
    title: String(raw.display_title ?? ""),
  };
}

/** Read one page of runs in a status; a failed read contributes no runs. */
async function readRuns(
  repository: string,
  status: string,
  execImpl: HilExecFileImpl,
): Promise<readonly ActiveRun[]> {
  try {
    const reply = await readEntityJson(execImpl, [
      "api",
      `/repos/${repository}/actions/runs?status=${status}&per_page=${ENTITY_PAGE_SIZE}`,
    ]);
    const runs =
      isPlainObject(reply) && Array.isArray(reply.workflow_runs) ? reply.workflow_runs : [];
    return runs.filter(isPlainObject).map((run) => toActiveRun(repository, run));
  } catch {
    return [];
  }
}

/** Queued and running workflow runs of the given repositories, bounded and fail-soft. */
export async function fetchActiveRuns(
  repositories: readonly string[],
  execImpl: HilExecFileImpl,
): Promise<readonly ActiveRun[]> {
  const targets = [...new Set(repositories)]
    .filter(isValidRepositoryName)
    .slice(0, MAX_RUN_REPOSITORIES);
  const pages = await Promise.all(
    targets.flatMap((repository) =>
      ACTIVE_RUN_STATUSES.map((status) => readRuns(repository, status, execImpl)),
    ),
  );
  return pages.flat();
}

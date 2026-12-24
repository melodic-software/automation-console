import type { GitHubEtagClient } from "./github-etag-client.ts";
import { slimWorkflowRunsResponse } from "./github-payload-slim.ts";

const STAGE_RUNS_PER_PAGE = 10;

function isLaterAttempt(
  run: Record<string, unknown>,
  known: Record<string, unknown> | undefined,
): boolean {
  return Number(run.run_attempt ?? 1) > Number(known?.run_attempt ?? 1);
}

export function mergeAndDedupeRuns(
  runLists: readonly (readonly Record<string, unknown>[])[],
): Record<string, unknown>[] {
  const seenIds = new Map<number, number>();
  const merged: Record<string, unknown>[] = [];
  for (const run of runLists.flat()) {
    if (!run || typeof run !== "object") continue;
    const id = typeof run.id === "number" ? run.id : null;
    const index = id === null ? undefined : seenIds.get(id);
    if (index === undefined) {
      if (id !== null) seenIds.set(id, merged.length);
      merged.push(run);
    } else if (isLaterAttempt(run, merged[index])) {
      merged[index] = run;
    }
  }
  return merged;
}

export async function fetchWorkflowRunsPage(
  client: GitHubEtagClient,
  route: string,
  perPage: number,
): Promise<{ readonly runs: Record<string, unknown>[]; readonly hasMore: boolean }> {
  const res = await client.getJson<{ workflow_runs?: Record<string, unknown>[] }>(route, {
    project: slimWorkflowRunsResponse,
  });
  const runs = Array.isArray(res.data?.workflow_runs) ? res.data.workflow_runs : [];
  return { runs, hasMore: res.hasNextPage ?? runs.length >= perPage };
}

export async function fetchWorkflowFileRuns(params: {
  readonly client: GitHubEtagClient;
  readonly owner: string;
  readonly repo: string;
  readonly workflowFile: string;
  readonly onLimit?: (message: string) => void;
  readonly onWarning?: (message: string) => void;
}): Promise<Record<string, unknown>[]> {
  const { client, owner, repo, workflowFile, onWarning } = params;
  try {
    const { runs, hasMore } = await fetchWorkflowRunsPage(
      client,
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/workflows/${encodeURIComponent(workflowFile)}/runs?per_page=${STAGE_RUNS_PER_PAGE}`,
      STAGE_RUNS_PER_PAGE,
    );
    if (hasMore) params.onLimit?.(`${workflowFile} · ${runs.length} recent runs`);
    return runs;
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (!msg.includes("HTTP 404")) {
      onWarning?.(`workflow ${workflowFile} runs fetch failed: ${msg}`);
    }
    return [];
  }
}

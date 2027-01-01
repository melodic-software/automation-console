import { readGraphqlData } from "../../shared/graphql-answer.ts";
import { describeBrokenGhOutput, tryParseJson } from "../../shared/guards.ts";
import { asObj } from "../../shared/telemetry-usage.ts";

export interface HilDispatchResult {
  readonly workflowRunId?: number | undefined;
  readonly runUrl?: string | undefined;
  readonly htmlUrl?: string | undefined;
}

export function parseDispatchRunDetails(raw: unknown): HilDispatchResult {
  const obj = asObj(raw);
  if (!obj) return {};
  const id =
    typeof obj.workflow_run_id === "number" &&
    Number.isSafeInteger(obj.workflow_run_id) &&
    obj.workflow_run_id > 0
      ? obj.workflow_run_id
      : undefined;
  const runUrl =
    typeof obj.run_url === "string" && /^https?:\/\//iu.test(obj.run_url.trim())
      ? obj.run_url.trim()
      : undefined;
  const htmlUrl =
    typeof obj.html_url === "string" && /^https?:\/\//iu.test(obj.html_url.trim())
      ? obj.html_url.trim()
      : undefined;
  return {
    ...(id === undefined ? {} : { workflowRunId: id }),
    ...(runUrl === undefined ? {} : { runUrl }),
    ...(htmlUrl === undefined ? {} : { htmlUrl }),
  };
}

export function splitRepository(repository: string): readonly [string, string] {
  const [owner, repo] = repository.split("/");
  if (!owner || !repo) {
    throw new Error("Invalid repository slug for GitHub mutation");
  }
  return [owner, repo] as const;
}

export function parseGraphqlData(stdout: string): Record<string, unknown> {
  const reply = tryParseJson(stdout);
  if (!reply.ok) throw new Error(describeBrokenGhOutput("gh api graphql"));
  return readGraphqlData(reply.value, "GH_HOST");
}

import { describeBrokenGhOutput, tryParseJson } from "../../shared/guards.ts";
import { asObj } from "../../shared/telemetry-usage.ts";

export const FIELD_LOOKUP_QUERY = `
query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    issue(number: $number) {
      id
    }
    issueFields(first: 25) {
      nodes {
        ... on IssueFieldSingleSelect {
          id
          name
          options {
            id
            name
          }
        }
      }
    }
  }
}
`.trim();

export const SET_FIELD_MUTATION = `
mutation($issueId: ID!, $fieldId: ID!, $optionId: ID!) {
  setIssueFieldValue(
    input: {
      issueId: $issueId
      issueFieldId: $fieldId
      singleSelectOptionId: $optionId
    }
  ) {
    issue {
      id
    }
  }
}
`.trim();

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

function findOptionByName(options: readonly unknown[], wantedOption: string): string | null {
  for (const opt of options) {
    const o = asObj(opt);
    const optId = typeof o?.id === "string" ? o.id : "";
    const optName = typeof o?.name === "string" ? o.name.trim().toLowerCase() : "";
    if (optId && optName === wantedOption) return optId;
  }
  return null;
}

function findSingleSelectOption(
  nodes: readonly unknown[],
  fieldName: string,
  optionValue: string,
): { readonly fieldId: string; readonly optionId: string } {
  const wantedField = fieldName.trim().toLowerCase();
  const wantedOption = optionValue.trim().toLowerCase();
  for (const node of nodes) {
    const f = asObj(node);
    const fieldId = typeof f?.id === "string" ? f.id : "";
    const name = typeof f?.name === "string" ? f.name.trim().toLowerCase() : "";
    if (!fieldId || name !== wantedField) continue;
    const options = Array.isArray(f?.options) ? f.options : [];
    const optionId = findOptionByName(options, wantedOption);
    if (optionId) return { fieldId, optionId };
    throw new Error(`Issue field "${fieldName}" does not define option "${optionValue}"`);
  }
  throw new Error(`Repository does not define single-select issue field "${fieldName}"`);
}

export function resolveIssueFieldTarget(
  repository: unknown,
  fieldName: string,
  optionValue: string,
): { readonly issueId: string; readonly fieldId: string; readonly optionId: string } {
  const repo = asObj(repository);
  const issueId = asObj(repo?.issue)?.id;
  if (typeof issueId !== "string" || !issueId) {
    throw new Error("Could not resolve GitHub issue node ID for issue field update");
  }
  const nodes = asObj(repo?.issueFields)?.nodes;
  return {
    issueId,
    ...findSingleSelectOption(Array.isArray(nodes) ? nodes : [], fieldName, optionValue),
  };
}

export function assertIssueFieldUpdated(data: unknown): void {
  const updatedId = asObj(asObj(asObj(data)?.setIssueFieldValue)?.issue)?.id;
  if (typeof updatedId !== "string" || !updatedId.trim()) {
    throw new Error("GitHub issue field update did not return an updated issue ID");
  }
}

export function parseGraphqlData(stdout: string): Record<string, unknown> | null {
  const reply = tryParseJson(stdout);
  if (!reply.ok) throw new Error(describeBrokenGhOutput("gh api graphql"));
  const parsed = asObj(reply.value);
  if (Array.isArray(parsed?.errors) && parsed.errors.length > 0) {
    const message = asObj(parsed.errors[0])?.message;
    throw new Error(
      (typeof message === "string" && message.trim()) || "GitHub GraphQL returned an error",
    );
  }
  return asObj(parsed?.data);
}

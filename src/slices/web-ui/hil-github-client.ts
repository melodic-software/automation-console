/**
 * Transport-backed HTTP/GraphQL mutation client for local HIL routes so daemon reads
 * and HIL writes share host configuration, API version headers, and per-scope credentials.
 */

import { asObj } from "../../shared/telemetry-usage.ts";

export interface HilExecFileResult {
  readonly stdout?: string | undefined;
  readonly stderr?: string | undefined;
}

export type HilExecFileImpl = (
  file: string,
  args: readonly string[],
  options: { readonly shell: false; readonly timeout?: number | undefined },
) => Promise<HilExecFileResult | undefined>;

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

export interface GitHubMutationTransport {
  readonly requestJson: <T = unknown>(params: {
    readonly routePath: string;
    readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    readonly owner?: string | undefined;
    readonly body?: unknown;
    readonly apiVersion?: string | undefined;
    readonly timeoutMs?: number | undefined;
  }) => Promise<{ readonly status: number; readonly data: T }>;
  readonly postGraphql: <T = unknown>(
    query: string,
    variables: Record<string, unknown>,
    options?: {
      readonly owner?: string | undefined;
      readonly apiVersion?: string | undefined;
      readonly timeoutMs?: number | undefined;
    },
  ) => Promise<T>;
}

export interface HilMutationClient {
  readonly dispatchWorkflow: (params: {
    readonly repository: string;
    readonly workflow: string;
    readonly ref: string;
    readonly inputs: Readonly<Record<string, string>>;
  }) => Promise<void>;
  readonly updateLabel: (params: {
    readonly repository: string;
    readonly targetKind: "issue" | "pull_request";
    readonly targetNumber: number;
    readonly action: "add-label" | "remove-label";
    readonly label: string;
  }) => Promise<void>;
  readonly setIssueField: (params: {
    readonly repository: string;
    readonly targetNumber: number;
    readonly field: string;
    readonly value: string;
  }) => Promise<void>;
}

function splitRepository(repository: string): readonly [string, string] {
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

/**
 * Create a transport-backed HIL mutation client using GitHub REST & GraphQL APIs directly.
 */
export function createTransportHilMutationClient(
  transport: GitHubMutationTransport,
): HilMutationClient {
  const client: HilMutationClient = {
    async dispatchWorkflow(params): Promise<void> {
      const [owner, repo] = splitRepository(params.repository);
      const routePath = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/workflows/${encodeURIComponent(params.workflow)}/dispatches`;
      await transport.requestJson({
        routePath,
        method: "POST",
        owner,
        body: { ref: params.ref, inputs: params.inputs },
      });
    },

    async updateLabel(params): Promise<void> {
      const [owner, repo] = splitRepository(params.repository);
      const basePath = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${params.targetNumber}/labels`;
      if (params.action === "add-label") {
        await transport.requestJson({
          routePath: basePath,
          method: "POST",
          owner,
          body: { labels: [params.label] },
        });
        return;
      }
      await transport.requestJson({
        routePath: `${basePath}/${encodeURIComponent(params.label)}`,
        method: "DELETE",
        owner,
      });
    },

    async setIssueField(params): Promise<void> {
      const [owner, repo] = splitRepository(params.repository);
      const lookup = await transport.postGraphql<Record<string, unknown>>(
        FIELD_LOOKUP_QUERY,
        { owner, repo, number: params.targetNumber },
        { owner },
      );
      const target = resolveIssueFieldTarget(lookup?.repository, params.field, params.value);
      const result = await transport.postGraphql<Record<string, unknown>>(
        SET_FIELD_MUTATION,
        { ...target },
        { owner },
      );
      assertIssueFieldUpdated(result);
    },
  };
  return Object.freeze(client);
}

export async function executeHilWorkflowDispatch(params: {
  readonly repository: string;
  readonly workflow: string;
  readonly ref: string;
  readonly inputs: Readonly<Record<string, string>>;
  readonly mutationClient?: HilMutationClient | undefined;
  readonly execImpl: HilExecFileImpl;
  readonly timeoutMs: number;
}): Promise<void> {
  if (params.mutationClient) {
    await params.mutationClient.dispatchWorkflow({
      repository: params.repository,
      workflow: params.workflow,
      ref: params.ref,
      inputs: params.inputs,
    });
    return;
  }
  const args: string[] = [
    "workflow",
    "run",
    params.workflow,
    "--repo",
    params.repository,
    "--ref",
    params.ref,
  ];
  for (const [key, value] of Object.entries(params.inputs)) {
    args.push("-f", `${key}=${value}`);
  }
  await params.execImpl("gh", args, { shell: false, timeout: params.timeoutMs });
}

export async function executeHilLabelUpdate(params: {
  readonly repository: string;
  readonly targetKind: "issue" | "pull_request";
  readonly targetNumber: number;
  readonly action: "add-label" | "remove-label";
  readonly label: string;
  readonly mutationClient?: HilMutationClient | undefined;
  readonly execImpl: HilExecFileImpl;
  readonly timeoutMs: number;
}): Promise<void> {
  if (params.mutationClient) {
    await params.mutationClient.updateLabel({
      repository: params.repository,
      targetKind: params.targetKind,
      targetNumber: params.targetNumber,
      action: params.action,
      label: params.label,
    });
    return;
  }
  const args = [
    params.targetKind === "issue" ? "issue" : "pr",
    "edit",
    String(params.targetNumber),
    "--repo",
    params.repository,
    params.action === "add-label" ? "--add-label" : "--remove-label",
    params.label,
  ];
  await params.execImpl("gh", args, { shell: false, timeout: params.timeoutMs });
}

import { tryParseJson } from "../../shared/guards.ts";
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

const FIELD_LOOKUP_QUERY = `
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

const SET_FIELD_MUTATION = `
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

function resolveIssueFieldTarget(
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

function assertIssueFieldUpdated(data: unknown): void {
  const updatedId = asObj(asObj(asObj(data)?.setIssueFieldValue)?.issue)?.id;
  if (typeof updatedId !== "string" || !updatedId.trim()) {
    throw new Error("GitHub issue field update did not return an updated issue ID");
  }
}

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

function parseGraphqlData(stdout: string): Record<string, unknown> | null {
  const reply = tryParseJson(stdout);
  if (!reply.ok) {
    throw new Error(
      "the output of gh api graphql is not valid JSON. Fix: unset GH_FORCE_TTY and CLICOLOR_FORCE, set GH_HOST to a GitHub server, and remove any proxy or sign-in page that answers in its place. Not a fix: sending the same request again",
    );
  }
  const parsed = asObj(reply.value);
  if (Array.isArray(parsed?.errors) && parsed.errors.length > 0) {
    const message = asObj(parsed.errors[0])?.message;
    throw new Error(
      (typeof message === "string" && message.trim()) || "GitHub GraphQL returned an error",
    );
  }
  return asObj(parsed?.data);
}

export function createGhHilMutationClient(
  execImpl: HilExecFileImpl,
  timeoutMs: number,
): HilMutationClient {
  const runGh = (args: readonly string[]): Promise<HilExecFileResult | undefined> =>
    execImpl("gh", args, { shell: false, timeout: timeoutMs });
  const runGraphql = async (
    query: string,
    fields: readonly string[],
  ): Promise<Record<string, unknown> | null> => {
    const result = await runGh(["api", "graphql", "-f", `query=${query}`, ...fields]);
    return parseGraphqlData(result?.stdout ?? "{}");
  };
  const client: HilMutationClient = {
    async dispatchWorkflow({ repository, workflow, ref, inputs }): Promise<void> {
      const inputArgs = Object.entries(inputs).flatMap(([key, value]) => ["-f", `${key}=${value}`]);
      await runGh(["workflow", "run", workflow, "--repo", repository, "--ref", ref, ...inputArgs]);
    },

    async updateLabel({ repository, targetKind, targetNumber, action, label }): Promise<void> {
      const command = targetKind === "issue" ? "issue" : "pr";
      await runGh([command, "edit", `${targetNumber}`, "--repo", repository, `--${action}`, label]);
    },

    async setIssueField({ repository, targetNumber, field, value }): Promise<void> {
      const [owner, repo] = splitRepository(repository);
      const lookup = await runGraphql(FIELD_LOOKUP_QUERY, [
        "-f",
        `owner=${owner}`,
        "-f",
        `repo=${repo}`,
        "-F",
        `number=${targetNumber}`,
      ]);
      const target = resolveIssueFieldTarget(lookup?.repository, field, value);
      const updated = await runGraphql(SET_FIELD_MUTATION, [
        "-f",
        `issueId=${target.issueId}`,
        "-f",
        `fieldId=${target.fieldId}`,
        "-f",
        `optionId=${target.optionId}`,
      ]);
      assertIssueFieldUpdated(updated);
    },
  };
  return Object.freeze(client);
}

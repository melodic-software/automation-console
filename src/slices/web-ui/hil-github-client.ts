import { tryParseJson } from "../../shared/guards.ts";
import { scrubSecretText } from "../../shared/secret-text.ts";
import { parseVerifiedRepoMeta, type ResolvedRepoMeta } from "./ad-hoc-context-resolve.ts";
import {
  assertIssueFieldUpdated,
  FIELD_LOOKUP_QUERY,
  type HilDispatchResult,
  parseDispatchRunDetails,
  parseGraphqlData,
  resolveIssueFieldTarget,
  SET_FIELD_MUTATION,
  splitRepository,
} from "./hil-github-field-helpers.ts";

export interface HilExecFileResult {
  readonly stdout?: string | undefined;
  readonly stderr?: string | undefined;
}

export type HilExecFileImpl = (
  file: string,
  args: readonly string[],
  options: { readonly shell: false; readonly timeout?: number | undefined },
) => Promise<HilExecFileResult | undefined>;

export interface GitHubMutationTransport {
  readonly requestJson: (params: {
    readonly routePath: string;
    readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    readonly owner?: string | undefined;
    readonly body?: unknown;
    readonly apiVersion?: string | undefined;
    readonly timeoutMs?: number | undefined;
  }) => Promise<{ readonly status: number; readonly data: unknown }>;
  readonly postGraphql: (
    query: string,
    variables: Record<string, unknown>,
    options?: {
      readonly owner?: string | undefined;
      readonly apiVersion?: string | undefined;
      readonly timeoutMs?: number | undefined;
    },
  ) => Promise<Record<string, unknown>>;
}

export interface HilMutationClient {
  readonly dispatchWorkflow: (params: {
    readonly repository: string;
    readonly workflow: string;
    readonly ref: string;
    readonly inputs: Readonly<Record<string, string>>;
  }) => Promise<HilDispatchResult | undefined>;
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
  readonly resolveRepositoryMeta?: (repository: string) => Promise<ResolvedRepoMeta>;
  readonly cancelRun?: (params: {
    readonly repository: string;
    readonly runId: number;
  }) => Promise<void>;
  readonly deleteRun?: (params: {
    readonly repository: string;
    readonly runId: number;
  }) => Promise<void>;
  readonly deleteArtifact?: (params: {
    readonly repository: string;
    readonly artifactId: number;
  }) => Promise<void>;
}

export function createTransportHilMutationClient(
  transport: GitHubMutationTransport,
): HilMutationClient {
  const client: HilMutationClient = {
    async dispatchWorkflow(params): Promise<HilDispatchResult> {
      const [owner, repo] = splitRepository(params.repository);
      const routePath = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/workflows/${encodeURIComponent(params.workflow)}/dispatches`;
      const res = await transport.requestJson({
        routePath,
        method: "POST",
        owner,
        body: { ref: params.ref, inputs: params.inputs, return_run_details: true },
      });
      return parseDispatchRunDetails(res?.data);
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
      const lookup = await transport.postGraphql(
        FIELD_LOOKUP_QUERY,
        { owner, repo, number: params.targetNumber },
        { owner },
      );
      const target = resolveIssueFieldTarget(lookup?.repository, params.field, params.value);
      const result = await transport.postGraphql(SET_FIELD_MUTATION, { ...target }, { owner });
      assertIssueFieldUpdated(result);
    },

    async resolveRepositoryMeta(repository): Promise<ResolvedRepoMeta> {
      const [owner, repo] = splitRepository(repository);
      const res = await transport.requestJson({
        routePath: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
        method: "GET",
        owner,
      });
      return parseVerifiedRepoMeta(repository, res?.data);
    },

    async cancelRun({ repository, runId }): Promise<void> {
      const [owner, repo] = splitRepository(repository);
      await transport.requestJson({
        routePath: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/runs/${runId}/cancel`,
        method: "POST",
        owner,
      });
    },

    async deleteRun({ repository, runId }): Promise<void> {
      const [owner, repo] = splitRepository(repository);
      await transport.requestJson({
        routePath: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/runs/${runId}`,
        method: "DELETE",
        owner,
      });
    },

    async deleteArtifact({ repository, artifactId }): Promise<void> {
      const [owner, repo] = splitRepository(repository);
      await transport.requestJson({
        routePath: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/artifacts/${artifactId}`,
        method: "DELETE",
        owner,
      });
    },
  };
  return Object.freeze(client);
}

interface GhBounds {
  readonly timeoutMs: number;
  readonly nonIdempotent?: boolean | undefined;
}

function formatBoundedGhError(op: string, err: unknown, bounds: GhBounds): Error {
  const e = err as { code?: unknown; killed?: unknown; signal?: unknown; stderr?: unknown };
  const timedOut =
    (typeof e?.killed === "boolean" && e.killed) ||
    e?.code === "ETIMEDOUT" ||
    e?.signal === "SIGTERM";
  if (timedOut) {
    return new Error(
      bounds.nonIdempotent
        ? `${op} timed out; the write may have completed on GitHub—verify before retrying`
        : `${op} timed out after ${Math.round(bounds.timeoutMs / 1000)}s`,
    );
  }
  if (e?.code === "ENOENT") {
    return new Error(
      "gh was not found. Fix: install the GitHub CLI and start the console with its folder in PATH. Not a fix: sending the same request again",
    );
  }
  const code = typeof e?.code === "number" || typeof e?.code === "string" ? String(e.code) : "1";
  const detail =
    typeof e?.stderr === "string" ? scrubSecretText(e.stderr).trim().slice(0, 240) : "";
  return new Error(
    detail ? `${op} failed (code ${code}): ${detail}` : `${op} failed (code ${code})`,
  );
}

export async function runBoundedGh(
  execImpl: HilExecFileImpl,
  args: readonly string[],
  op: string,
  bounds: GhBounds,
): ReturnType<HilExecFileImpl> {
  try {
    return await execImpl("gh", args, { shell: false, timeout: bounds.timeoutMs });
  } catch (err) {
    throw formatBoundedGhError(op, err, bounds);
  }
}

export function createGhHilMutationClient(
  execImpl: HilExecFileImpl,
  timeoutMs: number,
): HilMutationClient {
  const runGh = (op: string, args: readonly string[]): ReturnType<HilExecFileImpl> =>
    runBoundedGh(execImpl, args, op, { timeoutMs });
  const runRest = (
    method: "POST" | "DELETE",
    route: string,
    fields: readonly string[] = [],
    nonIdempotent = false,
  ): ReturnType<HilExecFileImpl> =>
    runBoundedGh(
      execImpl,
      ["api", "--method", method, route, ...fields],
      `gh api ${method} ${route}`,
      { timeoutMs, nonIdempotent },
    );
  const runGraphql = async (
    purpose: string,
    query: string,
    fields: readonly string[],
  ): Promise<Record<string, unknown>> => {
    const args = ["api", "graphql", "-f", `query=${query}`, ...fields];
    const result = await runGh(`gh api graphql (${purpose})`, args);
    return parseGraphqlData(result?.stdout ?? "{}");
  };
  const client: HilMutationClient = {
    async dispatchWorkflow({ repository, workflow, ref, inputs }): Promise<HilDispatchResult> {
      const [owner, repo] = splitRepository(repository);
      const route = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/workflows/${encodeURIComponent(workflow)}/dispatches`;
      const inputArgs = Object.entries(inputs).flatMap(([key, value]) => [
        "-f",
        `inputs[${key}]=${value}`,
      ]);
      const fields = ["-f", `ref=${ref}`, "-F", "return_run_details=true", ...inputArgs];
      const result = await runRest("POST", route, fields, true);
      const stdout = (result?.stdout ?? "").trim();
      if (!stdout) return {};
      const parsed = tryParseJson(stdout);
      return parsed.ok ? parseDispatchRunDetails(parsed.value) : {};
    },

    async updateLabel({ repository, targetKind, targetNumber, action, label }): Promise<void> {
      const command = targetKind === "issue" ? "issue" : "pr";
      await runGh(`gh ${command} edit ${repository}#${targetNumber}`, [
        command,
        "edit",
        `${targetNumber}`,
        "--repo",
        repository,
        `--${action}`,
        label,
      ]);
    },

    async setIssueField({ repository, targetNumber, field, value }): Promise<void> {
      const [owner, repo] = splitRepository(repository);
      const issue = `${repository}#${targetNumber}`;
      const lookup = await runGraphql(`read fields of ${issue}`, FIELD_LOOKUP_QUERY, [
        "-f",
        `owner=${owner}`,
        "-f",
        `repo=${repo}`,
        "-F",
        `number=${targetNumber}`,
      ]);
      const target = resolveIssueFieldTarget(lookup?.repository, field, value);
      const updated = await runGraphql(`set field of ${issue}`, SET_FIELD_MUTATION, [
        "-f",
        `issueId=${target.issueId}`,
        "-f",
        `fieldId=${target.fieldId}`,
        "-f",
        `optionId=${target.optionId}`,
      ]);
      assertIssueFieldUpdated(updated);
    },

    async resolveRepositoryMeta(repository): Promise<ResolvedRepoMeta> {
      const [owner, repo] = splitRepository(repository);
      const route = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
      const result = await runGh(`gh api GET ${route}`, ["api", route]);
      const parsed = tryParseJson(result?.stdout ?? "{}");
      if (!parsed.ok) throw new Error(`Invalid JSON returned while resolving "${repository}"`);
      return parseVerifiedRepoMeta(repository, parsed.value);
    },

    async cancelRun({ repository, runId }): Promise<void> {
      const [owner, repo] = splitRepository(repository);
      await runRest(
        "POST",
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/runs/${runId}/cancel`,
      );
    },

    async deleteRun({ repository, runId }): Promise<void> {
      const [owner, repo] = splitRepository(repository);
      await runRest(
        "DELETE",
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/runs/${runId}`,
      );
    },

    async deleteArtifact({ repository, artifactId }): Promise<void> {
      const [owner, repo] = splitRepository(repository);
      await runRest(
        "DELETE",
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/artifacts/${artifactId}`,
      );
    },
  };
  return Object.freeze(client);
}

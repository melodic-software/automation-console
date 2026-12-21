/**
 * Safe zero-shell GitHub GraphQL helper and route handler for `action: "set-field"`
 * on native Issue Fields (e.g. `Work status = agent-ready`), fail-closed against allowlists.
 */

import { execFile } from "node:child_process";

import {
  buildSignalLifecycleEvent,
  type HilExecFileImpl,
  type HilExecFileResult,
  type HilRouteOptions,
} from "./hil-validators.ts";
import { buildHttpErrorPayload, type HttpErrorCode } from "./http-errors.ts";
import { scrubSecrets } from "./secret-scrub.ts";

export const GH_EXEC_TIMEOUT_MS = 15_000;

const DEFAULT_ALLOWED_ISSUE_FIELDS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  "Work status": Object.freeze(["agent-ready", "needs-triage", "needs-human", "deferred"]),
});

export function resolveAllowedIssueFields(
  hil: HilRouteOptions | undefined,
): Readonly<Record<string, readonly string[]>> {
  return hil?.allowedIssueFields ?? DEFAULT_ALLOWED_ISSUE_FIELDS;
}

export function defaultHilExecFile(
  file: string,
  args: readonly string[],
  options: { readonly shell: false; readonly timeout?: number | undefined },
): Promise<HilExecFileResult> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      [...args],
      { shell: false, timeout: options.timeout ?? GH_EXEC_TIMEOUT_MS },
      (error, stdout, stderr) => {
        if (error) {
          reject(error);
          return;
        }
        resolve({ stdout, stderr });
      },
    );
  });
}

export function sendHilJsonError(
  sendJson: (statusCode: number, payload: Record<string, unknown>) => void,
  statusCode: number,
  code: HttpErrorCode,
  message: string,
  hint?: string,
): void {
  const payload = buildHttpErrorPayload({ code, message, ...(hint ? { hint } : {}) });
  sendJson(statusCode, scrubSecrets(payload) as unknown as Record<string, unknown>);
}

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

interface IssueFieldSignalParams {
  readonly repository: string;
  readonly targetNumber: number;
  readonly field: string;
  readonly value: string;
  readonly execImpl: HilExecFileImpl;
  readonly timeoutMs: number;
}

interface ParsedFieldLookup {
  readonly issueId: string;
  readonly fieldId: string;
  readonly optionId: string;
}

function asObj(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function extractGraphqlError(parsed: Record<string, unknown> | null): string | null {
  if (!Array.isArray(parsed?.errors) || parsed.errors.length === 0) return null;
  const first = asObj(parsed.errors[0]);
  const msg = typeof first?.message === "string" ? first.message.trim() : "";
  return msg || "GitHub GraphQL returned an error";
}

function findSingleSelectField(
  nodes: readonly unknown[],
  wantedField: string,
): { readonly id: string; readonly options: readonly unknown[] } | null {
  for (const node of nodes) {
    const f = asObj(node);
    const id = typeof f?.id === "string" ? f.id : "";
    const name = typeof f?.name === "string" ? f.name.trim().toLowerCase() : "";
    if (id && name === wantedField) {
      return { id, options: Array.isArray(f?.options) ? f.options : [] };
    }
  }
  return null;
}

function findOptionId(options: readonly unknown[], wantedOption: string): string | null {
  for (const opt of options) {
    const o = asObj(opt);
    const optId = typeof o?.id === "string" ? o.id : "";
    const optName = typeof o?.name === "string" ? o.name.trim().toLowerCase() : "";
    if (optId && optName === wantedOption) return optId;
  }
  return null;
}

function parseFieldLookupResponse(
  stdout: string,
  fieldName: string,
  optionValue: string,
): ParsedFieldLookup {
  const parsed = asObj(JSON.parse(stdout) as unknown);
  const gqlErr = extractGraphqlError(parsed);
  if (gqlErr) throw new Error(gqlErr);
  const repo = asObj(asObj(parsed?.data)?.repository);
  const issueObj = asObj(repo?.issue);
  const issueId = typeof issueObj?.id === "string" ? issueObj.id : "";
  if (!issueId) {
    throw new Error("Could not resolve GitHub issue node ID for issue field update");
  }
  const fieldsObj = asObj(repo?.issueFields);
  const nodes = Array.isArray(fieldsObj?.nodes) ? fieldsObj.nodes : [];
  const matchedField = findSingleSelectField(nodes, fieldName.trim().toLowerCase());
  if (!matchedField) {
    throw new Error(`Repository does not define single-select issue field "${fieldName}"`);
  }
  const optionId = findOptionId(matchedField.options, optionValue.trim().toLowerCase());
  if (!optionId) {
    throw new Error(`Issue field "${fieldName}" does not define option "${optionValue}"`);
  }
  return { issueId, fieldId: matchedField.id, optionId };
}

function validateSetFieldMutationResponse(stdout: string): void {
  const parsed = asObj(JSON.parse(stdout) as unknown);
  const gqlErr = extractGraphqlError(parsed);
  if (gqlErr) throw new Error(gqlErr);
  const updatedIssue = asObj(asObj(asObj(parsed?.data)?.setIssueFieldValue)?.issue);
  const updatedId = typeof updatedIssue?.id === "string" ? updatedIssue.id.trim() : "";
  if (!updatedId) {
    throw new Error("GitHub issue field update did not return an updated issue ID");
  }
}

/**
 * Execute an allowlisted single-select GitHub Issue Field update via `gh api graphql`.
 */
async function executeIssueFieldSignal(params: IssueFieldSignalParams): Promise<void> {
  const [owner, repo] = params.repository.split("/");
  if (!owner || !repo) {
    throw new Error("Invalid repository slug for issue field update");
  }
  const lookup = await params.execImpl(
    "gh",
    [
      "api",
      "graphql",
      "-f",
      `query=${FIELD_LOOKUP_QUERY}`,
      "-f",
      `owner=${owner}`,
      "-f",
      `repo=${repo}`,
      "-F",
      `number=${params.targetNumber}`,
    ],
    { shell: false, timeout: params.timeoutMs },
  );
  const resolved = parseFieldLookupResponse(lookup?.stdout ?? "{}", params.field, params.value);
  const mutation = await params.execImpl(
    "gh",
    [
      "api",
      "graphql",
      "-f",
      `query=${SET_FIELD_MUTATION}`,
      "-f",
      `issueId=${resolved.issueId}`,
      "-f",
      `fieldId=${resolved.fieldId}`,
      "-f",
      `optionId=${resolved.optionId}`,
    ],
    { shell: false, timeout: params.timeoutMs },
  );
  validateSetFieldMutationResponse(mutation?.stdout ?? "{}");
}

export async function handleSetFieldSignal(
  ctx: {
    readonly hil?: HilRouteOptions | undefined;
    readonly sseHub: {
      readonly publishEvent: (
        ev: ReturnType<typeof buildSignalLifecycleEvent>,
      ) => { readonly data: unknown } | null;
    };
    readonly sendJson: (statusCode: number, payload: Record<string, unknown>) => void;
  },
  params: {
    readonly repository: string;
    readonly targetKind: "issue" | "pull_request";
    readonly targetNumber: number;
    readonly field: unknown;
    readonly value: unknown;
  },
): Promise<void> {
  if (params.targetKind !== "issue") {
    sendHilJsonError(
      ctx.sendJson,
      400,
      "BAD_REQUEST",
      'action "set-field" is only supported for targetKind "issue"',
    );
    return;
  }
  const allowedFields = resolveAllowedIssueFields(ctx.hil);
  const field = typeof params.field === "string" ? params.field.trim() : "";
  const value = typeof params.value === "string" ? params.value.trim() : "";
  const allowedValues =
    field && Object.hasOwn(allowedFields, field) ? allowedFields[field] : undefined;
  if (!Array.isArray(allowedValues) || !allowedValues.includes(value)) {
    sendHilJsonError(
      ctx.sendJson,
      400,
      "BAD_REQUEST",
      "Issue field or value is not in the HIL allowlist",
      "Inspect GET /api/session allowedIssueFields for supported fields and values.",
    );
    return;
  }
  const mutationClient = ctx.hil?.mutationClient;
  const execImpl = ctx.hil?.execFileImpl ?? defaultHilExecFile;
  try {
    if (mutationClient) {
      await mutationClient.setIssueField({
        repository: params.repository,
        targetNumber: params.targetNumber,
        field,
        value,
      });
    } else {
      await executeIssueFieldSignal({
        repository: params.repository,
        targetNumber: params.targetNumber,
        field,
        value,
        execImpl,
        timeoutMs: GH_EXEC_TIMEOUT_MS,
      });
    }
  } catch (error) {
    sendHilJsonError(
      ctx.sendJson,
      502,
      "UPSTREAM_FAILED",
      `gh issue field update failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    return;
  }
  const nowIso = (ctx.hil?.nowIso ?? (() => new Date().toISOString()))();
  const event = buildSignalLifecycleEvent({
    repository: params.repository,
    targetKind: "issue",
    targetNumber: params.targetNumber,
    action: "set-field",
    field,
    value,
    nowIso,
    webBaseUrl: ctx.hil?.webBaseUrl,
  });
  const published = ctx.sseHub.publishEvent(event);
  ctx.sendJson(
    200,
    scrubSecrets({
      schemaVersion: 1,
      ok: true,
      repository: params.repository,
      targetKind: "issue",
      targetNumber: params.targetNumber,
      action: "set-field",
      field,
      value,
      event: published?.data ?? event,
    }),
  );
}

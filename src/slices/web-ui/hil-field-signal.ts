/**
 * Safe zero-shell GitHub GraphQL helper and route handler for `action: "set-field"`
 * on native Issue Fields (e.g. `Work status = agent-ready`), fail-closed against allowlists.
 */

import { execFile } from "node:child_process";

import { errorMessage } from "../../shared/guards.ts";
import { asObj } from "../../shared/telemetry-usage.ts";
import {
  assertIssueFieldUpdated,
  FIELD_LOOKUP_QUERY,
  resolveIssueFieldTarget,
  SET_FIELD_MUTATION,
} from "./hil-github-client.ts";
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

interface HilResponseContext {
  readonly hil?: HilRouteOptions | undefined;
  readonly sseHub: {
    readonly publishEvent: (
      ev: ReturnType<typeof buildSignalLifecycleEvent>,
    ) => { readonly data: unknown } | null;
  };
  readonly sendJson: (statusCode: number, payload: Record<string, unknown>) => void;
}

export async function runHilMutation(
  ctx: HilResponseContext,
  actionLabel: string,
  run: () => Promise<void>,
): Promise<boolean> {
  try {
    await run();
    return true;
  } catch (error) {
    sendHilJsonError(
      ctx.sendJson,
      502,
      "UPSTREAM_FAILED",
      `gh ${actionLabel} failed: ${errorMessage(error)}`,
    );
    return false;
  }
}

export function publishHilResponse(
  ctx: HilResponseContext,
  statusCode: number,
  event: ReturnType<typeof buildSignalLifecycleEvent>,
  fields: Record<string, unknown>,
): void {
  const published = ctx.sseHub.publishEvent(event);
  ctx.sendJson(
    statusCode,
    scrubSecrets({ schemaVersion: 1, ok: true, ...fields, event: published?.data ?? event }),
  );
}

export function hilNowIso(hil: HilRouteOptions | undefined): string {
  return hil?.nowIso?.() ?? new Date().toISOString();
}

interface IssueFieldSignalParams {
  readonly repository: string;
  readonly targetNumber: number;
  readonly field: string;
  readonly value: string;
  readonly execImpl: HilExecFileImpl;
  readonly timeoutMs: number;
}

function extractGraphqlError(parsed: Record<string, unknown> | null): string | null {
  if (!Array.isArray(parsed?.errors) || parsed.errors.length === 0) return null;
  const first = asObj(parsed.errors[0]);
  const msg = typeof first?.message === "string" ? first.message.trim() : "";
  return msg || "GitHub GraphQL returned an error";
}

function parseGraphqlData(stdout: string): Record<string, unknown> | null {
  const parsed = asObj(JSON.parse(stdout) as unknown);
  const gqlErr = extractGraphqlError(parsed);
  if (gqlErr) throw new Error(gqlErr);
  return asObj(parsed?.data);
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
  const resolved = resolveIssueFieldTarget(
    parseGraphqlData(lookup?.stdout ?? "{}")?.repository,
    params.field,
    params.value,
  );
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
  assertIssueFieldUpdated(parseGraphqlData(mutation?.stdout ?? "{}"));
}

export async function handleSetFieldSignal(
  ctx: HilResponseContext,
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
  const { repository, targetNumber } = params;
  const ok = await runHilMutation(ctx, "issue field update", () =>
    mutationClient
      ? mutationClient.setIssueField({ repository, targetNumber, field, value })
      : executeIssueFieldSignal({
          repository,
          targetNumber,
          field,
          value,
          execImpl,
          timeoutMs: GH_EXEC_TIMEOUT_MS,
        }),
  );
  if (!ok) return;
  const signal = { repository, targetKind: "issue", targetNumber, action: "set-field" } as const;
  const event = buildSignalLifecycleEvent({
    ...signal,
    field,
    value,
    nowIso: hilNowIso(ctx.hil),
    webBaseUrl: ctx.hil?.webBaseUrl,
  });
  publishHilResponse(ctx, 200, event, { ...signal, field, value });
}

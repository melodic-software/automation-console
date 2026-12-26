import { execFile } from "node:child_process";

import { errorMessage } from "../../shared/guards.ts";
import type { RepoConventionSummary } from "../../shared/types.ts";
import type { SseEventPublisher } from "./console-types.ts";
import { createGhHilMutationClient, type HilMutationClient } from "./hil-github-client.ts";
import {
  buildSignalLifecycleEvent,
  type HilExecFileResult,
  type HilRouteOptions,
} from "./hil-validators.ts";
import { buildHttpErrorPayload, type HttpErrorCode } from "./http-errors.ts";
import { scrubSecrets } from "./secret-scrub.ts";

const GH_EXEC_TIMEOUT_MS = 15_000;

const DEFAULT_ALLOWED_ISSUE_FIELDS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  "Work status": Object.freeze(["agent-ready", "needs-triage", "needs-human", "deferred"]),
});

export function resolveAllowedIssueFields(
  hil: HilRouteOptions | undefined,
): Readonly<Record<string, readonly string[]>> {
  return hil?.allowedIssueFields ?? DEFAULT_ALLOWED_ISSUE_FIELDS;
}

function defaultHilExecFile(
  file: string,
  args: readonly string[],
  options: { readonly shell: false; readonly timeout?: number | undefined },
): Promise<HilExecFileResult> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      [...args],
      { shell: false, timeout: options.timeout },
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

export function resolveHilMutationClient(hil: HilRouteOptions | undefined): HilMutationClient {
  return (
    hil?.mutationClient ??
    createGhHilMutationClient(hil?.execFileImpl ?? defaultHilExecFile, GH_EXEC_TIMEOUT_MS)
  );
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

export interface HilHandlerContext {
  readonly port: number;
  readonly csrfToken: string;
  readonly sseHub: SseEventPublisher;
  readonly sendJson: (statusCode: number, payload: Record<string, unknown>) => void;
  readonly hil?: HilRouteOptions | undefined;
  readonly getRepoConventions?: (() => readonly RepoConventionSummary[]) | undefined;
  readonly onRepoMutated?: ((repository: string) => void) | undefined;
}

interface HilResponseContext {
  readonly hil?: HilRouteOptions | undefined;
  readonly onRepoMutated?: ((repository: string) => void) | undefined;
  readonly sseHub: {
    readonly publishEvent: (
      ev: ReturnType<typeof buildSignalLifecycleEvent>,
    ) => { readonly data: unknown } | null;
  };
  readonly sendJson: (statusCode: number, payload: Record<string, unknown>) => void;
}

export async function runHilMutationResult<T>(
  ctx: HilResponseContext,
  actionLabel: string,
  run: () => Promise<T>,
): Promise<{ readonly ok: true; readonly value: T } | { readonly ok: false }> {
  try {
    return { ok: true, value: await run() };
  } catch (error) {
    sendHilJsonError(
      ctx.sendJson,
      502,
      "UPSTREAM_FAILED",
      `gh ${actionLabel} failed: ${errorMessage(error)}`,
    );
    return { ok: false };
  }
}

export async function runHilMutation(
  ctx: HilResponseContext,
  actionLabel: string,
  run: () => Promise<void>,
): Promise<boolean> {
  return (await runHilMutationResult(ctx, actionLabel, run)).ok;
}

export function publishHilResponse(
  ctx: HilResponseContext,
  statusCode: number,
  event: ReturnType<typeof buildSignalLifecycleEvent>,
  fields: Record<string, unknown>,
): void {
  const published = ctx.sseHub.publishEvent(event);
  if (typeof fields.repository === "string") ctx.onRepoMutated?.(fields.repository);
  ctx.sendJson(
    statusCode,
    scrubSecrets({ schemaVersion: 1, ok: true, ...fields, event: published?.data ?? event }),
  );
}

export function hilNowIso(hil: HilRouteOptions | undefined): string {
  return hil?.nowIso?.() ?? new Date().toISOString();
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
  const { repository, targetNumber } = params;
  const ok = await runHilMutation(ctx, "issue field update", () =>
    resolveHilMutationClient(ctx.hil).setIssueField({ repository, targetNumber, field, value }),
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

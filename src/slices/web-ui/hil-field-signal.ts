import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";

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

/** Minimal SSE + refresh sink for event-driven HIL write-through notifications. */
export interface HilMutationRefreshContext {
  readonly hil?: HilRouteOptions | undefined;
  readonly onRepoMutated?: ((repository: string) => void) | undefined;
  readonly sseHub?:
    | {
        readonly publishEvent: (
          ev: Record<string, unknown>,
          opts?: { readonly eventName?: string; readonly id?: string },
        ) => { readonly data: unknown } | null;
        readonly publishSnapshotUpdated?:
          | ((observedAt: string, cycleCount?: number) => unknown)
          | undefined;
      }
    | undefined;
}

export interface HilHandlerContext {
  readonly port: number;
  readonly csrfToken: string;
  readonly sseHub: SseEventPublisher & {
    readonly publishSnapshotUpdated?:
      | ((observedAt: string, cycleCount?: number) => unknown)
      | undefined;
  };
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
    readonly publishSnapshotUpdated?:
      | ((observedAt: string, cycleCount?: number) => unknown)
      | undefined;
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

/** Publish an immediate SSE lifecycle + snapshot update and trigger non-blocking repo refresh. */
export function emitHilMutationRefresh(
  ctx: HilMutationRefreshContext,
  params: {
    readonly repository: string;
    readonly eventType: "stage.queued" | "signal.applied";
    readonly stage: string;
    readonly status: string;
    readonly dispatchMetadata: Readonly<Record<string, unknown>>;
    readonly targetUrl?: string | undefined;
  },
): { readonly data: unknown } | null {
  const timestamp = hilNowIso(ctx.hil);
  const event: Record<string, unknown> = {
    schemaVersion: 1,
    eventId: randomUUID(),
    eventType: params.eventType,
    timestamp,
    repository: params.repository,
    stage: params.stage,
    status: params.status,
    ...(params.targetUrl ? { deepLinks: [{ label: params.stage, url: params.targetUrl }] } : {}),
    dispatchMetadata: params.dispatchMetadata,
  };
  const published = ctx.sseHub?.publishEvent(event, { eventName: params.eventType }) ?? null;
  ctx.sseHub?.publishSnapshotUpdated?.(timestamp);
  try {
    ctx.onRepoMutated?.(params.repository);
  } catch {
    void 0;
  }
  return published;
}

export function publishHilResponse(
  ctx: HilResponseContext,
  statusCode: number,
  event: ReturnType<typeof buildSignalLifecycleEvent>,
  fields: Record<string, unknown>,
): void {
  const published = ctx.sseHub.publishEvent(event);
  ctx.sseHub.publishSnapshotUpdated?.(event.timestamp);
  if (typeof fields.repository === "string") {
    try {
      ctx.onRepoMutated?.(fields.repository);
    } catch {
      void 0;
    }
  }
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

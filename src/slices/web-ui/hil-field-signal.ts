import { randomUUID } from "node:crypto";

import { errorMessage, trimTrailingSlashes } from "../../shared/guards.ts";
import type { RepoConventionSummary } from "../../shared/types.ts";
import type { LifecycleEvent, SseEventPublisher } from "./console-types.ts";
import { defaultExecGh } from "./github/entity-fetch.ts";
import { createGhHilMutationClient, type HilMutationClient } from "./hil-github-client.ts";
import {
  type buildSignalLifecycleEvent,
  createTraceparent,
  type HilRouteOptions,
} from "./hil-validators.ts";
import { buildHttpErrorPayload, type HttpErrorCode } from "./http-errors.ts";
import { scrubSecrets } from "./secret-scrub.ts";

export const GH_EXEC_TIMEOUT_MS = 15_000;

export function resolveHilMutationClient(hil: HilRouteOptions | undefined): HilMutationClient {
  return (
    hil?.mutationClient ??
    createGhHilMutationClient(hil?.execFileImpl ?? defaultExecGh, GH_EXEC_TIMEOUT_MS)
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

export interface HilMutationRefreshContext {
  readonly hil?: HilRouteOptions | undefined;
  readonly onRepoMutated?: ((repository: string) => void) | undefined;
  readonly sseHub?:
    | {
        readonly publishEvent: (
          ev: LifecycleEvent,
          opts?: { readonly eventName?: string; readonly id?: string },
        ) => { readonly data: unknown } | null;
      }
    | undefined;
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

export function emitHilMutationRefresh(
  ctx: HilMutationRefreshContext,
  params: {
    readonly repository: string;
    readonly eventType: "stage.queued" | "signal.applied";
    readonly stage: string;
    readonly status: "queued" | "completed";
    readonly dispatchMetadata: Readonly<Record<string, unknown>>;
    readonly targetUrl?: string | undefined;
  },
): { readonly data: unknown } | null {
  const timestamp = hilNowIso(ctx.hil);
  const eventId = `${params.stage}-${randomUUID()}`;
  const baseUrl = trimTrailingSlashes(ctx.hil?.webBaseUrl?.trim() || "https://github.com");
  const repoUrl = `${baseUrl}/${params.repository}`;
  const runUrl = params.targetUrl ?? repoUrl;
  const event: LifecycleEvent = {
    schemaVersion: 1,
    eventId,
    eventType: params.eventType,
    timestamp,
    traceparent: createTraceparent(),
    repository: params.repository,
    stage: params.stage,
    status: params.status,
    runRef: { id: eventId, url: runUrl, runner: "hil-console", attempt: 1 },
    deepLinks: params.targetUrl ? [{ label: params.stage, url: params.targetUrl }] : [],
    dispatchMetadata: { source: "hil-console", ...params.dispatchMetadata },
  };
  const published = ctx.sseHub?.publishEvent(event, { eventName: params.eventType }) ?? null;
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

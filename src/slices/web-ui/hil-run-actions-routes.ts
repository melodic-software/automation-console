import type http from "node:http";

import { errorMessage } from "../../shared/guards.ts";
import { formatHilRepoAllowlistHint } from "../../shared/hil-hints.ts";
import type { AuditActionKind, AuditLogger } from "./audit-log.ts";
import {
  emitHilMutationRefresh,
  type HilMutationRefreshContext,
  resolveHilMutationClient,
} from "./hil-field-signal.ts";
import { readHilRequest } from "./hil-request-gate.ts";
import { type HilRouteOptions, isValidRepositoryName, resolveHilAccess } from "./hil-validators.ts";
import type { createRequestResponder } from "./http-errors.ts";
import { validateCsrfAndOrigin } from "./loopback-security.ts";
import { runAuditedMutation, tryRecordAudit } from "./terminal/hil-entity-auth.ts";

type Responder = ReturnType<typeof createRequestResponder>;

const MAX_RUN_ACTION_BODY_BYTES = 8 * 1024;
const CANCEL_RUN_PATH = "/api/hil/cancel-run";
const DELETE_RUN_RE = /^\/api\/hil\/runs\/([^/]+)(?:\/([^/]+))?\/(\d{1,20})$/u;
const DELETE_ARTIFACT_RE = /^\/api\/hil\/artifacts\/([^/]+)(?:\/([^/]+))?\/(\d{1,20})$/u;

export interface HilRunActionsRouteContext {
  readonly req: http.IncomingMessage;
  readonly res: http.ServerResponse;
  readonly method: string;
  readonly url: URL;
  readonly listeningPort: number;
  readonly csrfToken: string;
  readonly responder: Responder;
  readonly hil?: HilRouteOptions | undefined;
  readonly onRepoMutated?: ((repository: string) => void) | undefined;
  readonly sseHub?: HilMutationRefreshContext["sseHub"] | undefined;
  readonly auditLog: AuditLogger;
}

export function resolveHilRunActionsAllowedMethods(pathname: string): string | null {
  if (pathname === CANCEL_RUN_PATH) return "POST";
  if (DELETE_RUN_RE.test(pathname) || DELETE_ARTIFACT_RE.test(pathname)) return "DELETE";
  return null;
}

function parsePositiveId(value: unknown): number | null {
  const num = typeof value === "string" && /^\d{1,20}$/u.test(value) ? Number(value) : value;
  return typeof num === "number" && Number.isSafeInteger(num) && num > 0 ? num : null;
}

function decodeRepoParts(part1: string, part2: string | undefined): string | null {
  try {
    const repo = part2
      ? `${decodeURIComponent(part1).trim()}/${decodeURIComponent(part2).trim()}`
      : decodeURIComponent(part1).trim();
    return isValidRepositoryName(repo) ? repo : null;
  } catch {
    return null;
  }
}

function ensureDispatchPolicy(
  ctx: HilRunActionsRouteContext,
  action: AuditActionKind,
  repository: string,
  target?: string,
): boolean {
  const access = resolveHilAccess(ctx.hil);
  if (access.dispatch && access.isRepoAllowed(repository)) return true;
  tryRecordAudit(ctx.auditLog, {
    action,
    outcome: "denied",
    repository,
    ...(target ? { target } : {}),
    reason: "repo-not-allowlisted",
  });
  ctx.responder.sendError(
    403,
    "FORBIDDEN_POLICY",
    "Forbidden (repository not allowlisted or dispatch disabled)",
    { hint: formatHilRepoAllowlistHint(repository) },
  );
  return false;
}

async function handleCancelRunPost(ctx: HilRunActionsRouteContext): Promise<void> {
  const request = await readHilRequest(ctx.req, {
    port: ctx.listeningPort,
    csrfToken: ctx.csrfToken,
    maxBodyBytes: MAX_RUN_ACTION_BODY_BYTES,
    requireJsonContentType: true,
  });
  if (!request.ok) {
    ctx.responder.sendError(request.status, request.code, request.error, {
      ...(request.hint ? { hint: request.hint } : {}),
    });
    return;
  }
  const { repository, body } = request;
  const runId = parsePositiveId(body.runId);
  if (runId === null) {
    ctx.responder.sendError(400, "BAD_REQUEST", "runId must be a positive integer");
    return;
  }
  if (!ensureDispatchPolicy(ctx, "hil.cancel-run", repository, `run:${runId}`)) return;
  const cancelRun = resolveHilMutationClient(ctx.hil).cancelRun;
  if (!cancelRun) {
    ctx.responder.sendError(503, "SERVICE_UNAVAILABLE", "Run cancellation is not supported");
    return;
  }
  await runAuditedMutation(
    ctx,
    { action: "hil.cancel-run", repository, target: `run:${runId}`, details: { runId } },
    () => cancelRun({ repository, runId }),
  );
  emitHilMutationRefresh(ctx, {
    repository,
    eventType: "signal.applied",
    stage: "hil-cancel-run",
    status: "completed",
    dispatchMetadata: { runId },
  });
  ctx.responder.sendJson(202, {
    schemaVersion: 1,
    ok: true,
    canceled: true,
    repository,
    runId,
  });
}

function resolveDeleteAction(
  hil: HilRouteOptions | undefined,
  kind: "run" | "artifact",
  repository: string,
  id: number,
): (() => Promise<void>) | null {
  const client = resolveHilMutationClient(hil);
  if (kind === "run") {
    return client.deleteRun
      ? async () => void (await client.deleteRun?.({ repository, runId: id }))
      : null;
  }
  return client.deleteArtifact
    ? async () => void (await client.deleteArtifact?.({ repository, artifactId: id }))
    : null;
}

async function handleDeleteTarget(
  ctx: HilRunActionsRouteContext,
  kind: "run" | "artifact",
  match: RegExpExecArray,
): Promise<void> {
  const auth = validateCsrfAndOrigin(ctx.req.headers, ctx.listeningPort, ctx.csrfToken);
  if (!auth.ok) {
    ctx.req.resume();
    ctx.responder.sendError(auth.status, auth.code, auth.error);
    return;
  }
  const repository = decodeRepoParts(match[1] ?? "", match[2]);
  if (!repository) {
    ctx.responder.sendError(400, "BAD_REQUEST", "Invalid repository format (expected owner/repo)");
    return;
  }
  const id = parsePositiveId(match[3]);
  if (id === null) {
    ctx.responder.sendError(400, "BAD_REQUEST", `${kind}Id must be a positive integer`);
    return;
  }
  const action: AuditActionKind = kind === "run" ? "hil.delete-run" : "hil.delete-artifact";
  if (!ensureDispatchPolicy(ctx, action, repository, `${kind}:${id}`)) return;
  const runDelete = resolveDeleteAction(ctx.hil, kind, repository, id);
  if (!runDelete) {
    ctx.responder.sendError(503, "SERVICE_UNAVAILABLE", `Deleting ${kind}s is not supported`);
    return;
  }
  const idField = kind === "run" ? { runId: id } : { artifactId: id };
  await runAuditedMutation(
    ctx,
    { action, repository, target: `${kind}:${id}`, details: idField },
    runDelete,
  );
  emitHilMutationRefresh(ctx, {
    repository,
    eventType: "signal.applied",
    stage: kind === "run" ? "hil-delete-run" : "hil-delete-artifact",
    status: "completed",
    dispatchMetadata: idField,
  });
  ctx.responder.sendJson(200, {
    schemaVersion: 1,
    ok: true,
    deleted: true,
    repository,
    ...idField,
  });
}

export function handleHilRunActionsRoute(ctx: HilRunActionsRouteContext): boolean {
  const { pathname } = ctx.url;
  let task: Promise<void> | null = null;
  if (ctx.method === "POST" && pathname === CANCEL_RUN_PATH) {
    task = handleCancelRunPost(ctx);
  } else if (ctx.method === "DELETE") {
    const runMatch = DELETE_RUN_RE.exec(pathname);
    const artifactMatch = runMatch ? null : DELETE_ARTIFACT_RE.exec(pathname);
    if (runMatch) task = handleDeleteTarget(ctx, "run", runMatch);
    else if (artifactMatch) task = handleDeleteTarget(ctx, "artifact", artifactMatch);
  }
  if (!task) return false;
  void task.catch((err: unknown) => {
    if (!ctx.res.headersSent) {
      ctx.responder.sendError(
        502,
        "UPSTREAM_FAILED",
        `HIL run action failed: ${errorMessage(err)}`,
      );
    }
  });
  return true;
}

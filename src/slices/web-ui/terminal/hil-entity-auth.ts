import type http from "node:http";

import type { AuditLogger } from "../audit-log.ts";
import {
  type HilRouteOptions,
  isValidRepositoryName,
  resolveHilAccess,
} from "../hil-validators.ts";
import { isBlockedRerunJobName } from "../hil-workflow-schema.ts";
import type { createRequestResponder } from "../http-errors.ts";
import { readBoundedBody, validateCsrfAndOrigin } from "../loopback-security.ts";
import { errorMessage, isPlainObject, tryParseJson } from "../terminal-shared.ts";
import {
  type defaultExecGh,
  fetchGitHubJobViaGh,
  type HilEntityClient,
} from "./github-entity-fetch.ts";

const MAX_BODY_BYTES = 32 * 1024;
type Responder = ReturnType<typeof createRequestResponder>;

interface ActionAuthContext {
  readonly req: http.IncomingMessage;
  readonly listeningPort: number;
  readonly csrfToken: string;
  readonly responder: Responder;
  readonly hil?: HilRouteOptions | undefined;
  readonly entityClient?: HilEntityClient | undefined;
  readonly auditLog: AuditLogger;
}

export function tryRecordAudit(
  auditLog: AuditLogger,
  entry: Parameters<AuditLogger["record"]>[0],
): void {
  try {
    auditLog.record(entry);
  } catch {
    void 0;
  }
}

export async function parseVerifiedAction(
  ctx: ActionAuthContext,
  cap: "dispatch" | "signal",
  action: "hil.rerun-job" | "hil.async-resume" | "hil.create-issue",
  maxBodyBytes = MAX_BODY_BYTES,
): Promise<{ readonly repository: string; readonly body: Record<string, unknown> } | null> {
  const auth = validateCsrfAndOrigin(ctx.req.headers, ctx.listeningPort, ctx.csrfToken);
  if (!auth.ok) {
    ctx.req.resume();
    ctx.responder.sendError(auth.status, auth.code, auth.error);
    return null;
  }
  const bodyRes = await readBoundedBody(ctx.req, maxBodyBytes);
  if (!bodyRes.ok) {
    ctx.responder.sendError(bodyRes.status, bodyRes.code, bodyRes.error);
    return null;
  }
  const json = tryParseJson(bodyRes.body);
  if (!json.ok) {
    ctx.responder.sendError(400, "BAD_REQUEST", "Malformed JSON body");
    return null;
  }
  const body = json.value;
  if (!isPlainObject(body)) {
    ctx.responder.sendError(400, "BAD_REQUEST", "Request body must be a JSON object");
    return null;
  }
  const repository = body.repository;
  if (!isValidRepositoryName(repository)) {
    ctx.responder.sendError(400, "BAD_REQUEST", "Invalid repository format (expected owner/repo)");
    return null;
  }
  const access = resolveHilAccess(ctx.hil);
  if (!access[cap] || !access.isRepoAllowed(repository)) {
    tryRecordAudit(ctx.auditLog, {
      action,
      outcome: "denied",
      repository,
      reason: "repo-not-allowlisted",
    });
    ctx.responder.sendError(403, "FORBIDDEN_POLICY", "Repository not allowlisted for HIL actions");
    return null;
  }
  return { repository, body };
}

interface VerifiedJobMeta {
  readonly name: string;
  readonly workflowName?: string | undefined;
  readonly workflowPath: string;
  readonly runJobNames?: readonly string[] | undefined;
}

function sendAuditDenied(
  ctx: Pick<ActionAuthContext, "auditLog" | "responder">,
  status: 403 | 502,
  code: "FORBIDDEN_POLICY" | "UPSTREAM_FAILED",
  info: {
    readonly repository: string;
    readonly jobId: number;
    readonly reason: string;
    readonly message: string;
    readonly details?: Record<string, unknown> | undefined;
  },
): void {
  tryRecordAudit(ctx.auditLog, {
    action: "hil.rerun-job",
    outcome: "denied",
    repository: info.repository,
    target: `job:${info.jobId}`,
    reason: info.reason,
    ...(info.details ? { details: info.details } : {}),
  });
  ctx.responder.sendError(status, code, info.message);
}

export async function resolveAuthoritativeJob(
  ctx: Pick<ActionAuthContext, "auditLog" | "responder" | "entityClient">,
  repository: string,
  jobId: number,
  execImpl: typeof defaultExecGh,
): Promise<VerifiedJobMeta | null> {
  try {
    const resolved = ctx.entityClient?.fetchJobDetails
      ? await ctx.entityClient.fetchJobDetails(repository, jobId)
      : await fetchGitHubJobViaGh(repository, jobId, execImpl);
    const name = resolved.name.trim();
    const workflowPath = resolved.workflowPath?.trim() ?? "";
    if (!name || !workflowPath) {
      sendAuditDenied(ctx, 403, "FORBIDDEN_POLICY", {
        repository,
        jobId,
        reason: "missing-authoritative-job-metadata",
        message: `Refused to rerun unverified job ${jobId}`,
      });
      return null;
    }
    return { ...resolved, name, workflowPath };
  } catch (err) {
    sendAuditDenied(ctx, 502, "UPSTREAM_FAILED", {
      repository,
      jobId,
      reason: "authoritative-job-lookup-failed",
      message: `Failed to verify job ${jobId} metadata`,
      details: { error: errorMessage(err) },
    });
    return null;
  }
}

export function rejectProtectedRerun(
  ctx: Pick<ActionAuthContext, "auditLog" | "responder">,
  repository: string,
  jobId: number,
  resolved: VerifiedJobMeta,
  clientJobName: string,
): boolean {
  const names = [
    resolved.name,
    resolved.workflowName ?? "",
    resolved.workflowPath,
    clientJobName,
    ...(resolved.runJobNames ?? []),
  ];
  const matched = names.find((c) => c && isBlockedRerunJobName(c));
  if (!matched) return false;
  sendAuditDenied(ctx, 403, "FORBIDDEN_POLICY", {
    repository,
    jobId,
    reason: "blocked-deploy-or-release-job",
    message: `Refused to rerun protected job "${resolved.name}"`,
    details: {
      jobName: resolved.name,
      matchedName: matched,
      workflowPath: resolved.workflowPath,
      ...(resolved.workflowName ? { workflowName: resolved.workflowName } : {}),
    },
  });
  return true;
}

export async function runAuditedMutation<T>(
  ctx: Pick<ActionAuthContext, "auditLog">,
  meta: Omit<Parameters<AuditLogger["record"]>[0], "outcome" | "reason">,
  fn: () => Promise<T>,
): Promise<T> {
  let result: T;
  try {
    result = await fn();
  } catch (err) {
    tryRecordAudit(ctx.auditLog, { ...meta, outcome: "failed", reason: errorMessage(err) });
    throw err;
  }
  tryRecordAudit(ctx.auditLog, { ...meta, outcome: "allowed" });
  return result;
}

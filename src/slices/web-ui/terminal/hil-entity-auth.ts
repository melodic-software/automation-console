import type http from "node:http";

import type { AuditLogger } from "../audit-log.ts";
import {
  type HilRouteOptions,
  isValidRepositoryName,
  resolveHilAccess,
} from "../hil-validators.ts";
import type { createRequestResponder } from "../http-errors.ts";
import { readBoundedBody, validateCsrfAndOrigin } from "../loopback-security.ts";
import { isPlainObject } from "../terminal-shared.ts";

const MAX_BODY_BYTES = 16 * 1024;
type Responder = ReturnType<typeof createRequestResponder>;

interface ActionAuthContext {
  readonly req: http.IncomingMessage;
  readonly listeningPort: number;
  readonly csrfToken: string;
  readonly responder: Responder;
  readonly hil?: HilRouteOptions | undefined;
  readonly auditLog: AuditLogger;
}

/** Record an audit entry without allowing disk I/O errors to fail an HTTP response. */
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

/** Verify loopback origin, CSRF token, bounded JSON body, and repo HIL allowlist for an action. */
export async function parseVerifiedAction(
  ctx: ActionAuthContext,
  cap: "dispatch" | "signal",
  action: "hil.rerun-job" | "hil.async-resume",
): Promise<{ readonly repository: string; readonly body: Record<string, unknown> } | null> {
  const auth = validateCsrfAndOrigin(ctx.req.headers, ctx.listeningPort, ctx.csrfToken);
  if (!auth.ok) {
    ctx.req.resume();
    ctx.responder.sendError(auth.status, auth.code, auth.error);
    return null;
  }
  const bodyRes = await readBoundedBody(ctx.req, MAX_BODY_BYTES);
  if (!bodyRes.ok) {
    ctx.responder.sendError(bodyRes.status, bodyRes.code, bodyRes.error);
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyRes.body) as unknown;
  } catch {
    ctx.responder.sendError(400, "BAD_REQUEST", "Malformed JSON body");
    return null;
  }
  if (!isPlainObject(parsed)) {
    ctx.responder.sendError(400, "BAD_REQUEST", "Request body must be a JSON object");
    return null;
  }
  const repository = parsed.repository;
  if (!isValidRepositoryName(repository)) {
    ctx.responder.sendError(400, "BAD_REQUEST", "Invalid repository format (expected owner/repo)");
    return null;
  }
  const access = resolveHilAccess(ctx.hil);
  if (!access[cap] || !access.allowedRepos.includes(repository)) {
    tryRecordAudit(ctx.auditLog, {
      action,
      outcome: "denied",
      repository,
      reason: "repo-not-allowlisted",
    });
    ctx.responder.sendError(403, "FORBIDDEN_POLICY", "Repository not allowlisted for HIL actions");
    return null;
  }
  return { repository, body: parsed };
}

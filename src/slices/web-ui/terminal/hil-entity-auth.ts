import type http from "node:http";

import type { AuditLogger } from "../audit-log.ts";
import { readHilRequest } from "../hil-request-gate.ts";
import {
  type HilRouteOptions,
  isValidRepositoryName,
  resolveHilAccess,
  resolveLabelPoliciesForRepo,
} from "../hil-validators.ts";
import { isBlockedRerunJobName } from "../hil-workflow-schema.ts";
import type { createRequestResponder } from "../http-errors.ts";
import { readConsoleTokenHeader, verifyCsrfToken } from "../loopback-security.ts";
import {
  errorMessage,
  formatHilRepoAllowlistHint,
  HIL_REPO_NOT_ALLOWLISTED_MESSAGE,
  type RepoConventionSummary,
} from "../terminal-shared.ts";
import type { ResolvedEntityClient } from "./github-entity-fetch.ts";

const MAX_BODY_BYTES = 32 * 1024;
type Responder = ReturnType<typeof createRequestResponder>;

export interface ActionAuthContext {
  readonly req: http.IncomingMessage;
  readonly listeningPort: number;
  readonly csrfToken: string;
  readonly responder: Responder;
  readonly hil?: HilRouteOptions | undefined;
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
  action:
    | "hil.release-hold"
    | "hil.rerun-job"
    | "hil.async-resume"
    | "hil.comment"
    | "hil.create-issue",
  maxBodyBytes = MAX_BODY_BYTES,
): Promise<{ readonly repository: string; readonly body: Record<string, unknown> } | null> {
  const request = await readHilRequest(ctx.req, {
    port: ctx.listeningPort,
    csrfToken: ctx.csrfToken,
    maxBodyBytes,
    requireJsonContentType: action === "hil.release-hold",
    repositoryKey: action === "hil.release-hold" ? "repo" : "repository",
  });
  if (!request.ok) {
    ctx.responder.sendError(request.status, request.code, request.error);
    return null;
  }
  const { repository, body } = request;
  const access = resolveHilAccess(ctx.hil);
  if (!access[cap] || !access.isRepoAllowed(repository)) {
    tryRecordAudit(ctx.auditLog, {
      action,
      outcome: "denied",
      repository,
      reason: "repo-not-allowlisted",
    });
    ctx.responder.sendError(403, "FORBIDDEN_POLICY", "Repository not allowlisted for HIL actions", {
      hint: formatHilRepoAllowlistHint(repository),
    });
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
  ctx: Pick<ActionAuthContext, "auditLog" | "responder">,
  repository: string,
  jobId: number,
  client: ResolvedEntityClient,
): Promise<VerifiedJobMeta | null> {
  try {
    const resolved = await client.fetchJobDetails(repository, jobId);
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

export interface EntityReadAuthContext {
  readonly req: http.IncomingMessage;
  readonly csrfToken: string;
  readonly responder: Responder;
  readonly hil?: HilRouteOptions | undefined;
  readonly getDiscoveredRepositories?: (() => readonly string[]) | undefined;
  readonly getRepoConventions: () => readonly RepoConventionSummary[];
}

function isDiscoveredOrConfiguredRepo(ctx: EntityReadAuthContext, repo: string): boolean {
  const lower = repo.toLowerCase();
  const discovered =
    ctx.getDiscoveredRepositories?.() ?? ctx.hil?.getDiscoveredRepositories?.() ?? [];
  for (const candidate of discovered) {
    if (isValidRepositoryName(candidate) && candidate.toLowerCase() === lower) return true;
  }
  for (const conv of ctx.getRepoConventions()) {
    if (isValidRepositoryName(conv.repository) && conv.repository.toLowerCase() === lower) {
      return true;
    }
  }
  return false;
}

function hasSameOriginOrConsoleToken(
  ctx: Pick<EntityReadAuthContext, "req" | "csrfToken">,
): boolean {
  const secFetchSite = String(ctx.req.headers["sec-fetch-site"] ?? "").toLowerCase();
  if (secFetchSite === "same-origin") return true;
  const headerToken = readConsoleTokenHeader(ctx.req.headers);
  return (
    headerToken.present &&
    headerToken.validShape &&
    verifyCsrfToken(ctx.csrfToken, headerToken.value)
  );
}

/** Allow read-only entity inspection for HIL-allowlisted or same-origin discovered repos. */
export function ensureReadableEntityRepo(ctx: EntityReadAuthContext, repo: string): boolean {
  if (resolveHilAccess(ctx.hil).isRepoAllowed(repo)) return true;
  if (isDiscoveredOrConfiguredRepo(ctx, repo)) {
    if (hasSameOriginOrConsoleToken(ctx)) return true;
    ctx.responder.sendError(
      403,
      "FORBIDDEN_ORIGIN",
      "Read-only entity inspection requires Sec-Fetch-Site: same-origin or valid X-Console-Token",
    );
    return false;
  }
  ctx.responder.sendError(403, "FORBIDDEN_POLICY", HIL_REPO_NOT_ALLOWLISTED_MESSAGE);
  return false;
}

export function parseEntityTargetRef(
  body: Record<string, unknown>,
): { readonly targetKind: "issue" | "pull_request"; readonly targetNumber: number } | null {
  const targetKind = body.targetKind;
  const targetNumber =
    typeof body.targetNumber === "number" &&
    Number.isSafeInteger(body.targetNumber) &&
    body.targetNumber > 0
      ? body.targetNumber
      : null;
  if ((targetKind !== "issue" && targetKind !== "pull_request") || targetNumber === null) {
    return null;
  }
  return { targetKind, targetNumber };
}

export function findDisallowedIssueLabel(
  ctx: Pick<EntityReadAuthContext, "hil" | "getRepoConventions">,
  repository: string,
  labels: readonly string[],
): string | null {
  if (labels.length === 0) return null;
  const policies = resolveLabelPoliciesForRepo(repository, ctx.hil, ctx.getRepoConventions());
  const byName = new Map(policies.map((p) => [p.name, p]));
  for (const label of labels) {
    const policy = byName.get(label);
    if (!policy?.allowedTargets.includes("issue")) return label;
  }
  return null;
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

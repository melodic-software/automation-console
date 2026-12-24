import type http from "node:http";

import { errorMessage, isPlainObject } from "../../shared/guards.ts";
import type { RepoConventionSummary } from "../../shared/types.ts";
import type { AuditLogger } from "./audit-log.ts";
import { type HilRouteOptions, isValidRepositoryName, resolveHilAccess } from "./hil-validators.ts";
import { isBlockedRerunJobName } from "./hil-workflow-schema.ts";
import type { createRequestResponder } from "./http-errors.ts";
import {
  isSameOriginRequest,
  readBoundedBody,
  validateCsrfAndOrigin,
} from "./loopback-security.ts";
import {
  buildAsyncResumeComment,
  defaultExecGh,
  executeAsyncResumeComment,
  executeJobRerun,
  fetchGitHubEntityViaGh,
  fetchGitHubJobViaGh,
  type HilEntityClient,
  resolveRepoInventoryData,
} from "./terminal/github-entity-fetch.ts";

export type { HilEntityClient };

const MAX_BODY_BYTES = 16 * 1024;
const SAFE_DECISIONS = new Set(["approve", "reject", "continue", "revise", "defer"]);
const SAFE_CHECKPOINT_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/u;
type Responder = ReturnType<typeof createRequestResponder>;

/** Context for handling dynamic inventory, entity inspector, and safe HIL action routes. */
export interface HilEntityRouteContext {
  readonly req: http.IncomingMessage;
  readonly res: http.ServerResponse;
  readonly method: string;
  readonly url: URL;
  readonly listeningPort: number;
  readonly csrfToken: string;
  readonly responder: Responder;
  readonly hil?: HilRouteOptions | undefined;
  readonly entityClient?: HilEntityClient | undefined;
  readonly getRepoConventions: () => readonly RepoConventionSummary[];
  readonly auditLog: AuditLogger;
}

const posInt = (v: unknown): number | null =>
  typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : null;

function isHilEntityRoutePath(pathname: string): boolean {
  return (
    pathname.startsWith("/api/inventory/") ||
    pathname === "/api/entity/pr" ||
    pathname === "/api/entity/issue" ||
    pathname === "/api/hil/rerun-job" ||
    pathname === "/api/hil/async-resume"
  );
}

/** Return allowed HTTP methods for an entity/action pathname, or null if unmatched. */
export function resolveHilEntityAllowedMethods(pathname: string): string | null {
  if (pathname === "/api/hil/rerun-job" || pathname === "/api/hil/async-resume") return "POST";
  return isHilEntityRoutePath(pathname) ? "GET, HEAD" : null;
}

function ensureAllowlistedRepo(ctx: HilEntityRouteContext, repo: string): boolean {
  if (resolveHilAccess(ctx.hil).allowedRepos.includes(repo)) return true;
  ctx.responder.sendError(403, "FORBIDDEN_POLICY", "Repository is not in the --hil-repo allowlist");
  return false;
}

async function handleInventoryGet(ctx: HilEntityRouteContext, rawRepo: string): Promise<void> {
  let repo: string;
  try {
    repo = decodeURIComponent(rawRepo).trim();
  } catch {
    ctx.responder.sendError(400, "BAD_REQUEST", "Malformed repository encoding");
    return;
  }
  if (!isValidRepositoryName(repo)) {
    ctx.responder.sendError(400, "BAD_REQUEST", "Invalid repository format (expected owner/repo)");
    return;
  }
  if (!ensureAllowlistedRepo(ctx, repo)) return;
  const inv = await resolveRepoInventoryData({
    repo,
    entityClient: ctx.entityClient,
    execFileImpl: ctx.hil?.execFileImpl ?? defaultExecGh,
    conventions: ctx.getRepoConventions(),
  });
  const labelRoleCounts = { command: 0, "human-gate": 0, event: 0, taxonomy: 0 };
  for (const l of inv.labels) labelRoleCounts[l.role] += 1;
  ctx.responder.sendJson(200, {
    schemaVersion: 1,
    repository: repo,
    source: inv.source,
    labelRoleCounts,
    dispatchableWorkflowCount: inv.workflows.filter((w) => w.dispatchable).length,
    labels: inv.labels,
    workflows: inv.workflows,
  });
}

async function handleEntityGet(
  ctx: HilEntityRouteContext,
  kind: "pull_request" | "issue",
): Promise<void> {
  const repo = (ctx.url.searchParams.get("repo") ?? "").trim();
  const rawNum = (ctx.url.searchParams.get("number") ?? "").trim();
  const num = /^\d{1,7}$/u.test(rawNum) ? Number.parseInt(rawNum, 10) : 0;
  if (!isValidRepositoryName(repo) || num <= 0) {
    ctx.responder.sendError(400, "BAD_REQUEST", "Valid repo and positive number required");
    return;
  }
  if (!ensureAllowlistedRepo(ctx, repo)) return;
  const custom =
    kind === "pull_request" ? ctx.entityClient?.fetchPrEntity : ctx.entityClient?.fetchIssueEntity;
  const entity = custom
    ? await custom(repo, num)
    : await fetchGitHubEntityViaGh(kind, repo, num, ctx.hil?.execFileImpl ?? defaultExecGh);
  ctx.responder.sendJson(200, { schemaVersion: 1, entity });
}

async function parseVerifiedAction(
  ctx: HilEntityRouteContext,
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
    ctx.auditLog.record({ action, outcome: "denied", repository, reason: "repo-not-allowlisted" });
    ctx.responder.sendError(403, "FORBIDDEN_POLICY", "Repository not allowlisted for HIL actions");
    return null;
  }
  return { repository, body: parsed };
}

interface VerifiedJobMeta {
  readonly name: string;
  readonly workflowName?: string | undefined;
  readonly workflowPath: string;
  readonly runJobNames?: readonly string[] | undefined;
}

function sendAuditDenied(
  ctx: HilEntityRouteContext,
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
  ctx.auditLog.record({
    action: "hil.rerun-job",
    outcome: "denied",
    repository: info.repository,
    target: `job:${info.jobId}`,
    reason: info.reason,
    ...(info.details ? { details: info.details } : {}),
  });
  ctx.responder.sendError(status, code, info.message);
}

async function resolveAuthoritativeJob(
  ctx: HilEntityRouteContext,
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

function rejectProtectedRerun(
  ctx: HilEntityRouteContext,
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

async function handleRerunJobPost(ctx: HilEntityRouteContext): Promise<void> {
  const req = await parseVerifiedAction(ctx, "dispatch", "hil.rerun-job");
  if (!req) return;
  const { repository, body } = req;
  const jobId = posInt(body.jobId);
  const runId = posInt(body.runId) ?? undefined;
  const clientJobName = typeof body.jobName === "string" ? body.jobName.trim() : "";
  if (jobId === null) {
    ctx.responder.sendError(400, "BAD_REQUEST", "Positive integer jobId required");
    return;
  }
  const execImpl = ctx.hil?.execFileImpl ?? defaultExecGh;
  const resolved = await resolveAuthoritativeJob(ctx, repository, jobId, execImpl);
  if (!resolved || rejectProtectedRerun(ctx, repository, jobId, resolved, clientJobName)) return;
  const jobName = resolved.name;
  await executeJobRerun({
    entityClient: ctx.entityClient,
    execImpl,
    repository,
    jobId,
    runId,
    jobName,
  });
  ctx.auditLog.record({
    action: "hil.rerun-job",
    outcome: "allowed",
    repository,
    target: `job:${jobId}`,
    details: { jobName, ...(runId ? { runId } : {}) },
  });
  ctx.responder.sendJson(202, { schemaVersion: 1, ok: true, repository, jobId, jobName });
}

async function handleAsyncResumePost(ctx: HilEntityRouteContext): Promise<void> {
  const req = await parseVerifiedAction(ctx, "signal", "hil.async-resume");
  if (!req) return;
  const { repository, body } = req;
  const targetKind = body.targetKind;
  const targetNumber = posInt(body.targetNumber);
  const decision = typeof body.decision === "string" ? body.decision.trim().toLowerCase() : "";
  if (
    (targetKind !== "issue" && targetKind !== "pull_request") ||
    targetNumber === null ||
    !SAFE_DECISIONS.has(decision)
  ) {
    ctx.responder.sendError(
      400,
      "BAD_REQUEST",
      "Valid targetKind, targetNumber, and decision required",
    );
    return;
  }
  const rawCheckpoint = body.checkpointId;
  if (
    rawCheckpoint !== undefined &&
    (typeof rawCheckpoint !== "string" || !SAFE_CHECKPOINT_ID_RE.test(rawCheckpoint.trim()))
  ) {
    ctx.responder.sendError(400, "BAD_REQUEST", "Invalid checkpointId format");
    return;
  }
  const checkpointId = typeof rawCheckpoint === "string" ? rawCheckpoint.trim() : undefined;
  const commentBody = buildAsyncResumeComment({
    decision,
    checkpointId,
    rawNote: typeof body.comment === "string" ? body.comment.trim().slice(0, 2000) : "",
    resumedAt: ctx.hil?.nowIso?.() ?? new Date().toISOString(),
  });
  await executeAsyncResumeComment({
    entityClient: ctx.entityClient,
    execImpl: ctx.hil?.execFileImpl ?? defaultExecGh,
    repository,
    targetKind,
    targetNumber,
    decision,
    commentBody,
    checkpointId,
  });
  ctx.auditLog.record({
    action: "hil.async-resume",
    outcome: "allowed",
    repository,
    target: `${targetKind}#${targetNumber}`,
    details: { decision },
  });
  ctx.responder.sendJson(200, {
    schemaVersion: 1,
    ok: true,
    repository,
    targetKind,
    targetNumber,
    decision,
  });
}

function dispatchEntityGet(
  ctx: HilEntityRouteContext,
  pathname: string,
  run: (p: Promise<void>) => void,
): void {
  if (!isSameOriginRequest(ctx.req.headers, ctx.listeningPort)) {
    ctx.responder.sendError(403, "FORBIDDEN_ORIGIN", "Forbidden (cross-origin request)");
    return;
  }
  const invMatch = /^\/api\/inventory\/(.+)$/u.exec(pathname);
  if (invMatch?.[1]) run(handleInventoryGet(ctx, invMatch[1]));
  else if (pathname === "/api/entity/pr") run(handleEntityGet(ctx, "pull_request"));
  else if (pathname === "/api/entity/issue") run(handleEntityGet(ctx, "issue"));
  else ctx.responder.sendError(400, "BAD_REQUEST", "Repository required for /api/inventory/:repo");
}

/** Route dynamic GitHub inventory, entity inspection, and safe HIL action HTTP endpoints. */
export function handleHilEntityRoute(ctx: HilEntityRouteContext): boolean {
  const { pathname } = ctx.url;
  if (!isHilEntityRoutePath(pathname)) return false;
  const run = (p: Promise<void>) => {
    void p.catch((e: unknown) => {
      if (!ctx.res.headersSent) {
        ctx.responder.sendError(
          502,
          "UPSTREAM_FAILED",
          `GitHub entity request failed: ${errorMessage(e)}`,
        );
      }
    });
  };
  if (ctx.method === "GET" || ctx.method === "HEAD") {
    dispatchEntityGet(ctx, pathname, run);
    return true;
  }
  if (ctx.method === "POST" && pathname === "/api/hil/rerun-job") run(handleRerunJobPost(ctx));
  else if (ctx.method === "POST" && pathname === "/api/hil/async-resume") {
    run(handleAsyncResumePost(ctx));
  }
  return true;
}

import type http from "node:http";

import { errorMessage } from "../../shared/guards.ts";
import { HIL_REPO_NOT_ALLOWLISTED_MESSAGE } from "../../shared/hil-hints.ts";
import type { RepoConventionSummary } from "../../shared/types.ts";
import type { AuditLogger } from "./audit-log.ts";
import { emitHilMutationRefresh, type HilMutationRefreshContext } from "./hil-field-signal.ts";
import { type HilRouteOptions, isValidRepositoryName, resolveHilAccess } from "./hil-validators.ts";
import type { createRequestResponder } from "./http-errors.ts";
import { isSameOriginRequest } from "./loopback-security.ts";
import {
  defaultExecGh,
  type HilEntityClient,
  resolveEntityClient,
  resolveRepoInventoryData,
} from "./terminal/github-entity-fetch.ts";
import {
  ensureReadableEntityRepo,
  findDisallowedIssueLabel,
  parseEntityTargetRef,
  parseVerifiedAction,
  rejectProtectedRerun,
  resolveAuthoritativeJob,
  runAuditedMutation,
  tryRecordAudit,
} from "./terminal/hil-entity-auth.ts";
import { handleHoldReleasePost } from "./terminal/hil-hold-release.ts";
import {
  buildAsyncResumeComment,
  formatUntrustedFeedbackBlock,
  sanitizeIssueLabels,
} from "./terminal/hil-issue-actions.ts";

export type { HilEntityClient };

const SAFE_DECISIONS = new Set([
  "approve",
  "approve-with-notes",
  "reject",
  "continue",
  "revise",
  "defer",
]);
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
  readonly getDiscoveredRepositories?: (() => readonly string[]) | undefined;
  readonly getRepoConventions: () => readonly RepoConventionSummary[];
  readonly onRepoMutated?: ((repository: string) => void) | undefined;
  readonly sseHub?: HilMutationRefreshContext["sseHub"] | undefined;
  readonly auditLog: AuditLogger;
}

const posInt = (v: unknown): number | null =>
  typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : null;

const execGhFor = (ctx: HilEntityRouteContext) => ctx.hil?.execFileImpl ?? defaultExecGh;

const entityClientFor = (ctx: HilEntityRouteContext) =>
  resolveEntityClient(ctx.entityClient, execGhFor(ctx));

const POST_HANDLERS: ReadonlyMap<string, (ctx: HilEntityRouteContext) => Promise<void>> = new Map([
  ["/api/hil/release-hold", handleHoldReleasePost],
  ["/api/hil/issue", handleCreateIssuePost],
  ["/api/hil/rerun-job", handleRerunJobPost],
  ["/api/hil/comment", handleCommentPost],
  ["/api/hil/async-resume", handleAsyncResumePost],
]);

function isHilEntityRoutePath(pathname: string): boolean {
  return (
    pathname.startsWith("/api/inventory/") ||
    pathname === "/api/entity/pr" ||
    pathname === "/api/entity/issue" ||
    pathname === "/api/entity/issues" ||
    POST_HANDLERS.has(pathname)
  );
}

/** Return allowed HTTP methods for an entity/action pathname, or null if unmatched. */
export function resolveHilEntityAllowedMethods(pathname: string): string | null {
  if (POST_HANDLERS.has(pathname)) return "POST";
  return isHilEntityRoutePath(pathname) ? "GET, HEAD" : null;
}

function ensureAllowlistedRepo(ctx: HilEntityRouteContext, repo: string): boolean {
  if (resolveHilAccess(ctx.hil).isRepoAllowed(repo)) return true;
  ctx.responder.sendError(403, "FORBIDDEN_POLICY", HIL_REPO_NOT_ALLOWLISTED_MESSAGE);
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
    execFileImpl: execGhFor(ctx),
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
  if (!ensureReadableEntityRepo(ctx, repo)) return;
  const client = entityClientFor(ctx);
  const entity = await (kind === "pull_request"
    ? client.fetchPrEntity(repo, num)
    : client.fetchIssueEntity(repo, num));
  ctx.responder.sendJson(200, { schemaVersion: 1, entity });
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
  const client = entityClientFor(ctx);
  const resolved = await resolveAuthoritativeJob(ctx, repository, jobId, client);
  if (!resolved || rejectProtectedRerun(ctx, repository, jobId, resolved, clientJobName)) return;
  const jobName = resolved.name;
  await runAuditedMutation(
    ctx,
    {
      action: "hil.rerun-job",
      repository,
      target: `job:${jobId}`,
      details: { jobName, ...(runId ? { runId } : {}) },
    },
    () => client.rerunJob({ repository, jobId, runId, jobName }),
  );
  emitHilMutationRefresh(ctx, {
    repository,
    eventType: "stage.queued",
    stage: "hil-rerun-job",
    status: "queued",
    dispatchMetadata: { jobId, jobName, ...(runId ? { runId } : {}) },
  });
  ctx.responder.sendJson(202, { schemaVersion: 1, ok: true, repository, jobId, jobName });
}

async function handleCommentPost(ctx: HilEntityRouteContext): Promise<void> {
  const req = await parseVerifiedAction(ctx, "signal", "hil.comment");
  if (!req) return;
  const { repository, body } = req;
  const target = parseEntityTargetRef(body);
  const rawComment = typeof body.comment === "string" ? body.comment.trim() : "";
  if (!target || !rawComment || rawComment.length > 2000) {
    ctx.responder.sendError(
      400,
      "BAD_REQUEST",
      "Valid targetKind, targetNumber, and comment (1-2000 chars) required",
    );
    return;
  }
  const commentBody = formatUntrustedFeedbackBlock(rawComment);
  const { targetKind, targetNumber } = target;
  await runAuditedMutation(
    ctx,
    { action: "hil.comment", repository, target: `${targetKind}#${targetNumber}` },
    () => entityClientFor(ctx).postComment({ repository, targetKind, targetNumber, commentBody }),
  );
  emitHilMutationRefresh(ctx, {
    repository,
    eventType: "signal.applied",
    stage: "hil-comment",
    status: "completed",
    dispatchMetadata: { targetKind, targetNumber },
  });
  ctx.responder.sendJson(200, { schemaVersion: 1, ok: true, repository, targetKind, targetNumber });
}

async function handleAsyncResumePost(ctx: HilEntityRouteContext): Promise<void> {
  const req = await parseVerifiedAction(ctx, "signal", "hil.async-resume");
  if (!req) return;
  const { repository, body } = req;
  const target = parseEntityTargetRef(body);
  const decision = typeof body.decision === "string" ? body.decision.trim().toLowerCase() : "";
  if (!target || !SAFE_DECISIONS.has(decision)) {
    ctx.responder.sendError(
      400,
      "BAD_REQUEST",
      "Valid targetKind, targetNumber, and decision required",
    );
    return;
  }
  const { targetKind, targetNumber } = target;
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
  await runAuditedMutation(
    ctx,
    {
      action: "hil.async-resume",
      repository,
      target: `${targetKind}#${targetNumber}`,
      details: { decision },
    },
    () =>
      entityClientFor(ctx).postAsyncResume({
        repository,
        targetKind,
        targetNumber,
        decision,
        commentBody,
        checkpointId,
      }),
  );
  emitHilMutationRefresh(ctx, {
    repository,
    eventType: "signal.applied",
    stage: "hil-async-resume",
    status: "completed",
    dispatchMetadata: { targetKind, targetNumber, decision },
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

async function handleIssuesListGet(ctx: HilEntityRouteContext): Promise<void> {
  const repo = (ctx.url.searchParams.get("repo") ?? "").trim();
  const rawState = (ctx.url.searchParams.get("state") ?? "open").trim().toLowerCase();
  const state = rawState === "closed" || rawState === "all" ? rawState : "open";
  if (!isValidRepositoryName(repo)) {
    ctx.responder.sendError(400, "BAD_REQUEST", "Valid repo required");
    return;
  }
  if (!ensureAllowlistedRepo(ctx, repo)) return;
  const issues = await entityClientFor(ctx).fetchIssuesList(repo, state);
  ctx.responder.sendJson(200, { schemaVersion: 1, repository: repo, state, issues });
}

const MAX_ISSUE_BODY_CHARS = 16_000;
const MAX_ISSUE_REQUEST_BYTES = 128 * 1024;

async function handleCreateIssuePost(ctx: HilEntityRouteContext): Promise<void> {
  const req = await parseVerifiedAction(ctx, "signal", "hil.create-issue", MAX_ISSUE_REQUEST_BYTES);
  if (!req) return;
  const { repository, body } = req;
  const title = typeof body.title === "string" ? body.title.trim() : "";
  const rawDescription = typeof body.body === "string" ? body.body.trim() : "";
  const description = body.wrapUntrustedFeedback
    ? formatUntrustedFeedbackBlock(rawDescription)
    : rawDescription;
  if (description.length > MAX_ISSUE_BODY_CHARS) {
    ctx.responder.sendError(
      400,
      "BAD_REQUEST",
      `Description must be ${MAX_ISSUE_BODY_CHARS} characters or fewer`,
    );
    return;
  }
  const labels = sanitizeIssueLabels(body.labels);
  if (!title || title.length > 256 || labels === null) {
    ctx.responder.sendError(400, "BAD_REQUEST", "Title (1-256 chars) and valid labels[] required");
    return;
  }
  const disallowed = findDisallowedIssueLabel(ctx, repository, labels);
  if (disallowed !== null) {
    tryRecordAudit(ctx.auditLog, {
      action: "hil.create-issue",
      outcome: "denied",
      repository,
      target: "issue:new",
      reason: `Disallowed issue label: ${disallowed}`,
      details: { title, labels },
    });
    ctx.responder.sendError(
      400,
      "BAD_REQUEST",
      `Label "${disallowed}" is not allowed for issue creation by HIL label policy`,
    );
    return;
  }
  const created = await runAuditedMutation(
    ctx,
    { action: "hil.create-issue", repository, target: "issue:new", details: { title, labels } },
    () => entityClientFor(ctx).createIssue({ repository, title, body: description, labels }),
  );
  emitHilMutationRefresh(ctx, {
    repository,
    eventType: "signal.applied",
    stage: "hil-create-issue",
    status: "completed",
    targetUrl: created.url,
    dispatchMetadata: { issueNumber: created.number, title: created.title, labels },
  });
  ctx.responder.sendJson(201, { schemaVersion: 1, ok: true, issue: created });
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
  else if (pathname === "/api/entity/issues") run(handleIssuesListGet(ctx));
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
  const postHandler = ctx.method === "POST" ? POST_HANDLERS.get(pathname) : undefined;
  if (postHandler) run(postHandler(ctx));
  return true;
}

import type http from "node:http";

import { errorMessage } from "../../shared/guards.ts";
import type { RepoConventionSummary } from "../../shared/types.ts";
import type { AuditLogger } from "./audit-log.ts";
import {
  type HilRouteOptions,
  isValidRepositoryName,
  resolveHilAccess,
  resolveLabelPoliciesForRepo,
} from "./hil-validators.ts";
import type { createRequestResponder } from "./http-errors.ts";
import { isSameOriginRequest } from "./loopback-security.ts";
import {
  defaultExecGh,
  fetchGitHubEntityViaGh,
  type HilEntityClient,
  resolveRepoInventoryData,
} from "./terminal/github-entity-fetch.ts";
import {
  parseVerifiedAction,
  rejectProtectedRerun,
  resolveAuthoritativeJob,
  runAuditedMutation,
  tryRecordAudit,
} from "./terminal/hil-entity-auth.ts";
import {
  buildAsyncResumeComment,
  executeAsyncResumeComment,
  executeCreateGitHubIssue,
  executeJobRerun,
  fetchGitHubIssuesListViaGh,
  sanitizeIssueLabels,
} from "./terminal/hil-issue-actions.ts";

export type { HilEntityClient };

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
    pathname === "/api/entity/issues" ||
    pathname === "/api/hil/issue" ||
    pathname === "/api/hil/rerun-job" ||
    pathname === "/api/hil/async-resume"
  );
}

/** Return allowed HTTP methods for an entity/action pathname, or null if unmatched. */
export function resolveHilEntityAllowedMethods(pathname: string): string | null {
  if (
    pathname === "/api/hil/issue" ||
    pathname === "/api/hil/rerun-job" ||
    pathname === "/api/hil/async-resume"
  ) {
    return "POST";
  }
  return isHilEntityRoutePath(pathname) ? "GET, HEAD" : null;
}

function ensureAllowlistedRepo(ctx: HilEntityRouteContext, repo: string): boolean {
  if (resolveHilAccess(ctx.hil).isRepoAllowed(repo)) return true;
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
  await runAuditedMutation(
    ctx,
    {
      action: "hil.rerun-job",
      repository,
      target: `job:${jobId}`,
      details: { jobName, ...(runId ? { runId } : {}) },
    },
    () =>
      executeJobRerun({
        rerunJob: ctx.entityClient?.rerunJob,
        execImpl,
        repository,
        jobId,
        runId,
        jobName,
      }),
  );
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
  await runAuditedMutation(
    ctx,
    {
      action: "hil.async-resume",
      repository,
      target: `${targetKind}#${targetNumber}`,
      details: { decision },
    },
    () =>
      executeAsyncResumeComment({
        postAsyncResume: ctx.entityClient?.postAsyncResume,
        execImpl: ctx.hil?.execFileImpl ?? defaultExecGh,
        repository,
        targetKind,
        targetNumber,
        decision,
        commentBody,
        checkpointId,
      }),
  );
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
  const issues = ctx.entityClient?.fetchIssuesList
    ? await ctx.entityClient.fetchIssuesList(repo, state)
    : await fetchGitHubIssuesListViaGh(repo, state, ctx.hil?.execFileImpl ?? defaultExecGh);
  ctx.responder.sendJson(200, { schemaVersion: 1, repository: repo, state, issues });
}

const MAX_ISSUE_BODY_CHARS = 16_000;
const MAX_ISSUE_REQUEST_BYTES = 128 * 1024;

function findDisallowedIssueLabel(
  ctx: HilEntityRouteContext,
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

async function handleCreateIssuePost(ctx: HilEntityRouteContext): Promise<void> {
  const req = await parseVerifiedAction(ctx, "signal", "hil.create-issue", MAX_ISSUE_REQUEST_BYTES);
  if (!req) return;
  const { repository, body } = req;
  const title = typeof body.title === "string" ? body.title.trim() : "";
  const description = typeof body.body === "string" ? body.body.trim() : "";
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
  let created: Awaited<ReturnType<typeof executeCreateGitHubIssue>> | null = null;
  await runAuditedMutation(
    ctx,
    { action: "hil.create-issue", repository, target: "issue:new", details: { title, labels } },
    async () => {
      created = ctx.entityClient?.createIssue
        ? await ctx.entityClient.createIssue({ repository, title, body: description, labels })
        : await executeCreateGitHubIssue({
            execImpl: ctx.hil?.execFileImpl ?? defaultExecGh,
            repository,
            title,
            body: description,
            labels,
          });
    },
  );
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
  if (ctx.method === "POST" && pathname === "/api/hil/issue") run(handleCreateIssuePost(ctx));
  else if (ctx.method === "POST" && pathname === "/api/hil/rerun-job") run(handleRerunJobPost(ctx));
  else if (ctx.method === "POST" && pathname === "/api/hil/async-resume") {
    run(handleAsyncResumePost(ctx));
  }
  return true;
}

/**
 * Authenticated local-only Human-in-the-Loop (HIL) HTTP handlers:
 * - `GET /api/session`
 * - `POST /api/hil/dispatch`
 * - `POST /api/hil/signal`
 */

import type http from "node:http";

import type { RepoConventionSummary } from "../../shared/types.ts";
import type { SseEventPublisher } from "./console-types.ts";
import {
  defaultHilExecFile,
  GH_EXEC_TIMEOUT_MS,
  handleSetFieldSignal,
  resolveAllowedIssueFields,
  sendHilJsonError,
} from "./hil-field-signal.ts";
import { executeHilLabelUpdate, executeHilWorkflowDispatch } from "./hil-github-client.ts";
import {
  ALLOWED_DISPATCH_INPUT_KEYS,
  ALLOWED_HIL_LABELS,
  ALLOWED_HIL_WORKFLOWS,
  buildDispatchLifecycleEvent,
  buildHilCapabilities,
  buildSignalLifecycleEvent,
  type HilExecFileImpl,
  type HilExecFileResult,
  type HilRouteOptions,
  isPlainObject,
  isValidGitRef,
  isValidRepositoryName,
  resolveAllowedSet,
  resolveLabelPoliciesForRepo,
  resolveWorkflowsForRepo,
  validateDispatchInputs,
} from "./hil-validators.ts";
import type { HttpErrorCode } from "./http-errors.ts";
import {
  isSameOriginRequest,
  readBoundedBody,
  validateCsrfAndOrigin,
} from "./loopback-security.ts";
import { scrubSecrets } from "./secret-scrub.ts";

export {
  ALLOWED_DISPATCH_INPUT_KEYS,
  ALLOWED_HIL_LABELS,
  ALLOWED_HIL_WORKFLOWS,
  type HilExecFileImpl,
  type HilExecFileResult,
  type HilRouteOptions,
};
export const MAX_HIL_BODY_BYTES = 8 * 1024;
export interface HilHandlerContext {
  readonly port: number;
  readonly csrfToken: string;
  readonly sseHub: SseEventPublisher;
  readonly sendJson: (statusCode: number, payload: Record<string, unknown>) => void;
  readonly hil?: HilRouteOptions | undefined;
  readonly getRepoConventions?: (() => readonly RepoConventionSummary[]) | undefined;
}
function readConventions(ctx: HilHandlerContext): readonly RepoConventionSummary[] {
  return ctx.getRepoConventions?.() ?? ctx.hil?.getRepoConventions?.() ?? [];
}
export function handleSessionGet(req: http.IncomingMessage, ctx: HilHandlerContext): void {
  if (!isSameOriginRequest(req.headers, ctx.port)) {
    sendHilJsonError(
      ctx.sendJson,
      403,
      "FORBIDDEN_ORIGIN",
      "Forbidden (cross-origin session request)",
      "Call GET /api/session from the same loopback origin.",
    );
    return;
  }
  const caps = buildHilCapabilities(ctx.hil, readConventions(ctx));
  ctx.sendJson(200, {
    schemaVersion: 1,
    csrfToken: ctx.csrfToken,
    capabilities: { dispatch: caps.dispatch, signal: caps.signal },
    allowedRepositories: caps.allowedRepos,
    allowedWorkflows: caps.allowedWorkflows,
    allowedWorkflowsByRepo: caps.allowedWorkflowsByRepo,
    allowedLabels: caps.allowedLabels,
    allowedLabelsByRepo: caps.allowedLabelsByRepo,
    allowedIssueFields: resolveAllowedIssueFields(ctx.hil),
  });
}

async function readHilJsonBody(
  req: http.IncomingMessage,
  ctx: HilHandlerContext,
): Promise<Record<string, unknown> | null> {
  const contentType = (req.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase();
  if (contentType !== "application/json") {
    req.resume();
    sendHilJsonError(
      ctx.sendJson,
      415,
      "UNSUPPORTED_MEDIA_TYPE",
      "Unsupported Media Type (use application/json)",
      'Send header "Content-Type: application/json".',
    );
    return null;
  }
  const bodyRes = await readBoundedBody(req, MAX_HIL_BODY_BYTES);
  if (!bodyRes.ok) {
    const code: HttpErrorCode = bodyRes.status === 413 ? "PAYLOAD_TOO_LARGE" : "BAD_REQUEST";
    sendHilJsonError(ctx.sendJson, bodyRes.status, code, bodyRes.error);
    return null;
  }
  try {
    const parsed = JSON.parse(bodyRes.body) as unknown;
    if (!isPlainObject(parsed)) {
      sendHilJsonError(ctx.sendJson, 400, "BAD_REQUEST", "Request body must be a JSON object");
      return null;
    }
    return parsed;
  } catch {
    sendHilJsonError(ctx.sendJson, 400, "BAD_REQUEST", "Malformed JSON body");
    return null;
  }
}

async function authenticateAndParseBody(
  req: http.IncomingMessage,
  ctx: HilHandlerContext,
): Promise<Record<string, unknown> | null> {
  const authCheck = validateCsrfAndOrigin(req.headers, ctx.port, ctx.csrfToken);
  if (!authCheck.ok) {
    req.resume();
    const code: HttpErrorCode = /token/iu.test(authCheck.error)
      ? "FORBIDDEN_CSRF"
      : "FORBIDDEN_ORIGIN";
    sendHilJsonError(ctx.sendJson, authCheck.status, code, authCheck.error);
    return null;
  }
  return readHilJsonBody(req, ctx);
}

function parseAuthorizedRepository(
  body: Record<string, unknown>,
  ctx: HilHandlerContext,
  caps: ReturnType<typeof buildHilCapabilities>,
  capability: "dispatch" | "signal",
): string | null {
  const repository = body.repository;
  if (!isValidRepositoryName(repository)) {
    sendHilJsonError(
      ctx.sendJson,
      400,
      "BAD_REQUEST",
      "Invalid repository format (expected owner/repo)",
    );
    return null;
  }
  if (!caps[capability] || !caps.allowedRepos.includes(repository)) {
    sendHilJsonError(
      ctx.sendJson,
      403,
      "FORBIDDEN_POLICY",
      `Forbidden (repository not allowlisted or ${capability} disabled)`,
      `Start with --hil-repo ${repository} to allowlist this repository.`,
    );
    return null;
  }
  return repository;
}

async function runHilMutation(
  ctx: HilHandlerContext,
  actionLabel: string,
  run: () => Promise<void>,
): Promise<boolean> {
  try {
    await run();
    return true;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    sendHilJsonError(ctx.sendJson, 502, "UPSTREAM_FAILED", `gh ${actionLabel} failed: ${detail}`);
    return false;
  }
}

function publishHilResponse(
  ctx: HilHandlerContext,
  statusCode: number,
  event: ReturnType<typeof buildDispatchLifecycleEvent>,
  fields: Record<string, unknown>,
): void {
  const published = ctx.sseHub.publishEvent(event);
  ctx.sendJson(
    statusCode,
    scrubSecrets({ schemaVersion: 1, ok: true, ...fields, event: published?.data ?? event }),
  );
}

export async function handleHilDispatchPost(
  req: http.IncomingMessage,
  ctx: HilHandlerContext,
): Promise<void> {
  const body = await authenticateAndParseBody(req, ctx);
  if (!body) return;

  const conventions = readConventions(ctx);
  const caps = buildHilCapabilities(ctx.hil, conventions);
  const repository = parseAuthorizedRepository(body, ctx, caps, "dispatch");
  if (!repository) return;
  const allowedRepoWorkflows = new Set(resolveWorkflowsForRepo(repository, ctx.hil, conventions));
  const workflow = body.workflow;
  if (typeof workflow !== "string" || !allowedRepoWorkflows.has(workflow)) {
    sendHilJsonError(
      ctx.sendJson,
      400,
      "BAD_REQUEST",
      "Workflow is not in the HIL dispatch allowlist",
      "Inspect GET /api/session allowedWorkflowsByRepo for active workflows.",
    );
    return;
  }
  const ref = body.ref === undefined ? "main" : body.ref;
  if (!isValidGitRef(ref, ctx.hil?.allowedRefs)) {
    sendHilJsonError(ctx.sendJson, 400, "BAD_REQUEST", "Invalid or disallowed git ref");
    return;
  }
  const inputsCheck = validateDispatchInputs(
    body.inputs,
    resolveAllowedSet(ALLOWED_DISPATCH_INPUT_KEYS, ctx.hil?.allowedDispatchInputs),
  );
  if (!inputsCheck.ok) {
    sendHilJsonError(ctx.sendJson, 400, "BAD_REQUEST", inputsCheck.error);
    return;
  }

  const ok = await runHilMutation(ctx, "workflow dispatch", () =>
    executeHilWorkflowDispatch({
      repository,
      workflow,
      ref,
      inputs: inputsCheck.inputs,
      mutationClient: ctx.hil?.mutationClient,
      execImpl: ctx.hil?.execFileImpl ?? defaultHilExecFile,
      timeoutMs: GH_EXEC_TIMEOUT_MS,
    }),
  );
  if (!ok) return;
  const nowIso = (ctx.hil?.nowIso ?? (() => new Date().toISOString()))();
  const event = buildDispatchLifecycleEvent({
    repository,
    workflow,
    ref,
    inputs: inputsCheck.inputs,
    nowIso,
    webBaseUrl: ctx.hil?.webBaseUrl,
  });
  publishHilResponse(ctx, 202, event, { dispatched: true, repository, workflow, ref });
}

function parseSignalTarget(
  body: Record<string, unknown>,
  ctx: HilHandlerContext,
): { readonly targetKind: "issue" | "pull_request"; readonly targetNumber: number } | null {
  const targetKind = body.targetKind;
  if (targetKind !== "issue" && targetKind !== "pull_request") {
    sendHilJsonError(
      ctx.sendJson,
      400,
      "BAD_REQUEST",
      'targetKind must be "issue" or "pull_request"',
    );
    return null;
  }
  const targetNumber = body.targetNumber;
  if (
    typeof targetNumber !== "number" ||
    !Number.isSafeInteger(targetNumber) ||
    targetNumber <= 0 ||
    targetNumber > 9_999_999
  ) {
    sendHilJsonError(ctx.sendJson, 400, "BAD_REQUEST", "targetNumber must be a positive integer");
    return null;
  }
  return { targetKind, targetNumber };
}

function resolveValidatedLabelPolicy(
  params: {
    readonly repository: string;
    readonly targetKind: "issue" | "pull_request";
    readonly label: unknown;
  },
  ctx: HilHandlerContext,
  conventions: readonly RepoConventionSummary[],
): string | null {
  const policies = resolveLabelPoliciesForRepo(params.repository, ctx.hil, conventions);
  const policy =
    typeof params.label === "string" ? policies.find((p) => p.name === params.label) : undefined;
  if (!policy) {
    const hint =
      params.label === "agent-ready"
        ? 'Use action: "set-field" with field: "Work status" and value: "agent-ready".'
        : "Inspect GET /api/session allowedLabelsByRepo for allowed labels.";
    sendHilJsonError(
      ctx.sendJson,
      400,
      "BAD_REQUEST",
      "label is not in the HIL signal allowlist",
      hint,
    );
    return null;
  }
  if (!policy.allowedTargets.includes(params.targetKind)) {
    sendHilJsonError(
      ctx.sendJson,
      400,
      "BAD_REQUEST",
      `label "${policy.name}" is not allowed on targetKind "${params.targetKind}"`,
      `Allowed target kinds for "${policy.name}": ${policy.allowedTargets.join(", ")}.`,
    );
    return null;
  }
  return policy.name;
}

export async function handleHilSignalPost(
  req: http.IncomingMessage,
  ctx: HilHandlerContext,
): Promise<void> {
  const body = await authenticateAndParseBody(req, ctx);
  if (!body) return;

  const conventions = readConventions(ctx);
  const caps = buildHilCapabilities(ctx.hil, conventions);
  const repository = parseAuthorizedRepository(body, ctx, caps, "signal");
  if (!repository) return;
  const target = parseSignalTarget(body, ctx);
  if (!target) return;
  const action = body.action;
  if (action === "set-field") {
    await handleSetFieldSignal(ctx, {
      repository,
      targetKind: target.targetKind,
      targetNumber: target.targetNumber,
      field: body.field,
      value: body.value,
    });
    return;
  }
  if (action !== "add-label" && action !== "remove-label") {
    sendHilJsonError(
      ctx.sendJson,
      400,
      "BAD_REQUEST",
      'action must be "add-label", "remove-label", or "set-field"',
    );
    return;
  }
  const labelName = resolveValidatedLabelPolicy(
    { repository, targetKind: target.targetKind, label: body.label },
    ctx,
    conventions,
  );
  if (!labelName) return;

  const ok = await runHilMutation(ctx, "signal update", () =>
    executeHilLabelUpdate({
      repository,
      targetKind: target.targetKind,
      targetNumber: target.targetNumber,
      action,
      label: labelName,
      mutationClient: ctx.hil?.mutationClient,
      execImpl: ctx.hil?.execFileImpl ?? defaultHilExecFile,
      timeoutMs: GH_EXEC_TIMEOUT_MS,
    }),
  );
  if (!ok) return;
  const nowIso = (ctx.hil?.nowIso ?? (() => new Date().toISOString()))();
  const event = buildSignalLifecycleEvent({
    repository,
    targetKind: target.targetKind,
    targetNumber: target.targetNumber,
    action,
    label: labelName,
    nowIso,
    webBaseUrl: ctx.hil?.webBaseUrl,
  });
  publishHilResponse(ctx, 200, event, {
    repository,
    targetKind: target.targetKind,
    targetNumber: target.targetNumber,
    action,
    label: labelName,
  });
}

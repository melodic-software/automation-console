import type http from "node:http";

import { formatHilRepoAllowlistHint } from "../../shared/hil-hints.ts";
import { HOLD_LABEL } from "../../shared/needs-you-signals.ts";
import type { RepoConventionSummary } from "../../shared/types.ts";
import { resolveAdHocContextInputs } from "./ad-hoc-context-resolve.ts";
import { buildRepoMetaResolver, handleAdHocDispatchPost } from "./ad-hoc-dispatch-route.ts";
import {
  checkFailoverInputPolicy,
  enforceAdHocExternalContextHold,
  validateDispatchInputs,
} from "./hil-dispatch-inputs.ts";
import {
  type HilHandlerContext,
  handleSetFieldSignal,
  hilNowIso,
  publishHilResponse,
  resolveAllowedIssueFields,
  resolveHilMutationClient,
  runHilMutation,
  runHilMutationResult,
  sendHilJsonError,
} from "./hil-field-signal.ts";
import { readHilRequest } from "./hil-request-gate.ts";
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
  isValidGitRef,
  resolveAllowedSet,
  resolveHilAccess,
  resolveLabelPoliciesForRepo,
  resolveWorkflowsForRepo,
} from "./hil-validators.ts";
import { isSameOriginRequest } from "./loopback-security.ts";

export type { HilHandlerContext };
export {
  ALLOWED_DISPATCH_INPUT_KEYS,
  ALLOWED_HIL_LABELS,
  ALLOWED_HIL_WORKFLOWS,
  type HilExecFileImpl,
  type HilExecFileResult,
  type HilRouteOptions,
};

const MAX_HIL_BODY_BYTES = 64 * 1024;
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
    ...(ctx.hil?.failoverWorkflow ? { failoverWorkflow: ctx.hil.failoverWorkflow } : {}),
    ...(ctx.hil?.failoverRepository ? { failoverRepository: ctx.hil.failoverRepository } : {}),
    ...(ctx.hil?.failoverTargetTiers?.length
      ? { failoverTargetTiers: ctx.hil.failoverTargetTiers }
      : {}),
    ...(ctx.hil?.failoverRollbackTier
      ? { failoverRollbackTier: ctx.hil.failoverRollbackTier }
      : {}),
  });
}

async function readAllowlistedRequest(
  req: http.IncomingMessage,
  ctx: HilHandlerContext,
  capability: "dispatch" | "signal",
): Promise<{ readonly repository: string; readonly body: Record<string, unknown> } | null> {
  const request = await readHilRequest(req, {
    port: ctx.port,
    csrfToken: ctx.csrfToken,
    maxBodyBytes: MAX_HIL_BODY_BYTES,
    requireJsonContentType: true,
  });
  if (!request.ok) {
    sendHilJsonError(ctx.sendJson, request.status, request.code, request.error, request.hint);
    return null;
  }
  const { repository } = request;
  const access = resolveHilAccess(ctx.hil);
  if (!access[capability] || !access.isRepoAllowed(repository)) {
    sendHilJsonError(
      ctx.sendJson,
      403,
      "FORBIDDEN_POLICY",
      `Forbidden (repository not allowlisted or ${capability} disabled)`,
      formatHilRepoAllowlistHint(repository),
    );
    return null;
  }
  return request;
}

async function resolveVerifiedHilDispatchInputs(
  ctx: HilHandlerContext,
  repository: string,
  rawInputs: Record<string, string>,
): Promise<Record<string, string> | null> {
  const hasContext =
    "context_repos" in rawInputs || "context_repo_ids" in rawInputs || "prefetch_urls" in rawInputs;
  if (!hasContext) return rawInputs;
  if (rawInputs.context_repo_ids && !rawInputs.context_repos) {
    sendHilJsonError(
      ctx.sendJson,
      400,
      "BAD_REQUEST",
      'Input "context_repo_ids" requires "context_repos" and cannot be supplied alone',
    );
    return null;
  }
  const res = await resolveAdHocContextInputs({
    targetRepository: repository,
    rawContextRepos: rawInputs.context_repos,
    rawPrefetchUrls: rawInputs.prefetch_urls,
    resolveRepoMeta: buildRepoMetaResolver(ctx),
  });
  if (!res.ok) {
    sendHilJsonError(
      ctx.sendJson,
      res.status,
      res.status === 400 ? "BAD_REQUEST" : "UPSTREAM_FAILED",
      res.error,
    );
    return null;
  }
  const merged = { ...rawInputs };
  delete merged.context_repos;
  delete merged.context_repo_ids;
  delete merged.prefetch_urls;
  return { ...merged, ...res.inputs };
}

export async function handleHilDispatchPost(
  req: http.IncomingMessage,
  ctx: HilHandlerContext,
): Promise<void> {
  const request = await readAllowlistedRequest(req, ctx, "dispatch");
  if (!request) return;

  const { repository, body } = request;
  const conventions = readConventions(ctx);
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
    workflow,
  );
  if (!inputsCheck.ok) {
    sendHilJsonError(ctx.sendJson, 400, "BAD_REQUEST", inputsCheck.error);
    return;
  }
  const policyError = checkFailoverInputPolicy(workflow, inputsCheck.inputs, ctx.hil);
  if (policyError) {
    sendHilJsonError(ctx.sendJson, 400, "BAD_REQUEST", policyError);
    return;
  }
  const verifiedInputs = await resolveVerifiedHilDispatchInputs(
    ctx,
    repository,
    inputsCheck.inputs,
  );
  if (!verifiedInputs) return;
  const finalInputs = enforceAdHocExternalContextHold(workflow, verifiedInputs);

  const dispatchRes = await runHilMutationResult(ctx, "workflow dispatch", () =>
    resolveHilMutationClient(ctx.hil).dispatchWorkflow({
      repository,
      workflow,
      ref,
      inputs: finalInputs,
    }),
  );
  if (!dispatchRes.ok) return;
  const runDetails = dispatchRes.value ?? {};
  const runFields = {
    ...(runDetails.workflowRunId ? { workflowRunId: runDetails.workflowRunId } : {}),
    ...(runDetails.runUrl ? { runUrl: runDetails.runUrl } : {}),
    ...(runDetails.htmlUrl ? { htmlUrl: runDetails.htmlUrl } : {}),
  };
  const event = buildDispatchLifecycleEvent({
    repository,
    workflow,
    ref,
    inputs: finalInputs,
    nowIso: hilNowIso(ctx.hil),
    webBaseUrl: ctx.hil?.webBaseUrl,
    ...runFields,
  });
  publishHilResponse(ctx, 202, event, {
    dispatched: true,
    repository,
    workflow,
    ref,
    ...runFields,
  });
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

export function dispatchHilPostRoute(
  pathname: string,
  req: http.IncomingMessage,
  ctx: HilHandlerContext,
): Promise<void> | null {
  if (pathname === "/api/hil/dispatch") return handleHilDispatchPost(req, ctx);
  if (pathname === "/api/ad-hoc/dispatch") return handleAdHocDispatchPost(req, ctx);
  if (pathname === "/api/hil/signal") return handleHilSignalPost(req, ctx);
  return null;
}

export async function handleHilSignalPost(
  req: http.IncomingMessage,
  ctx: HilHandlerContext,
): Promise<void> {
  const request = await readAllowlistedRequest(req, ctx, "signal");
  if (!request) return;

  const { repository, body } = request;
  const conventions = readConventions(ctx);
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
  if (
    action === "remove-label" &&
    target.targetKind === "pull_request" &&
    labelName.toLowerCase() === HOLD_LABEL
  ) {
    sendHilJsonError(
      ctx.sendJson,
      400,
      "BAD_REQUEST",
      "Use Release Hold in the PR inspector. CI clears the hold.",
    );
    return;
  }

  const ok = await runHilMutation(ctx, "signal update", () =>
    resolveHilMutationClient(ctx.hil).updateLabel({
      repository,
      targetKind: target.targetKind,
      targetNumber: target.targetNumber,
      action,
      label: labelName,
    }),
  );
  if (!ok) return;
  const event = buildSignalLifecycleEvent({
    repository,
    targetKind: target.targetKind,
    targetNumber: target.targetNumber,
    action,
    label: labelName,
    nowIso: hilNowIso(ctx.hil),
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

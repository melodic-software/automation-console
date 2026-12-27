import type http from "node:http";

import { isPlainObject } from "../../shared/guards.ts";
import { formatHilRepoAllowlistHint } from "../../shared/hil-hints.ts";
import {
  parseAndValidateExcludePaths,
  type ResolvedRepoMeta,
  resolveAdHocContextInputs,
} from "./ad-hoc-context-resolve.ts";
import { enforceAdHocExternalContextHold, validateDispatchInputs } from "./hil-dispatch-inputs.ts";
import {
  type HilHandlerContext,
  hilNowIso,
  publishHilResponse,
  resolveHilMutationClient,
  runHilMutationResult,
  sendHilJsonError,
} from "./hil-field-signal.ts";
import { createGhHilMutationClient } from "./hil-github-client.ts";
import { readHilRequest } from "./hil-request-gate.ts";
import {
  ALLOWED_DISPATCH_INPUT_KEYS,
  buildDispatchLifecycleEvent,
  isValidGitRef,
  resolveAllowedSet,
  resolveHilAccess,
  resolveWorkflowsForRepo,
} from "./hil-validators.ts";

const MAX_AD_HOC_BODY_BYTES = 64 * 1024;
const AD_HOC_WORKFLOW_RE = /^(?:on-)?ad-hoc-agent\.ya?ml$/iu;
const ALLOWED_MODES = new Set(["readonly", "draft-pr", "pr"]);
const GH_META_TIMEOUT_MS = 15_000;
export const AD_HOC_DISPATCH_INPUT_KEYS: ReadonlySet<string> = new Set([
  "mode",
  "capability",
  "hold",
  "exclude_paths",
  "base_branch",
  "task_instructions",
  "issue_artifact_ref",
  "context_repos",
  "context_repo_ids",
  "prefetch_urls",
]);

function pickAdHocWorkflow(
  requested: unknown,
  allowedRepoWorkflows: ReadonlySet<string>,
): string | null {
  if (typeof requested === "string" && requested.trim() !== "") {
    const clean = requested.trim();
    return AD_HOC_WORKFLOW_RE.test(clean) && allowedRepoWorkflows.has(clean) ? clean : null;
  }
  if (allowedRepoWorkflows.has("on-ad-hoc-agent.yml")) return "on-ad-hoc-agent.yml";
  if (allowedRepoWorkflows.has("ad-hoc-agent.yml")) return "ad-hoc-agent.yml";
  return null;
}

export function buildRepoMetaResolver(
  ctx: HilHandlerContext,
): (slug: string) => Promise<ResolvedRepoMeta> {
  const resolver = resolveHilMutationClient(ctx.hil).resolveRepositoryMeta;
  if (resolver) return (slug) => resolver(slug);
  const execImpl = ctx.hil?.execFileImpl;
  const ghResolver = execImpl
    ? createGhHilMutationClient(execImpl, GH_META_TIMEOUT_MS).resolveRepositoryMeta
    : undefined;
  if (ghResolver) return (slug) => ghResolver(slug);
  return async () => {
    throw new Error("No GitHub repository resolver configured");
  };
}

function pickTrimmed(...candidates: readonly unknown[]): string {
  for (const val of candidates) {
    if (typeof val === "string" && val.trim() !== "") return val.trim();
  }
  return "";
}

function pickDefined(...candidates: readonly unknown[]): unknown {
  for (const val of candidates) {
    if (val !== undefined && val !== null && val !== "") return val;
  }
  return undefined;
}

function applyOptionalAdHocInputs(
  body: Record<string, unknown>,
  baseInputs: Record<string, unknown>,
  out: Record<string, unknown>,
): string | null {
  const cap = pickTrimmed(body.capability, baseInputs.capability);
  if (cap) out.capability = cap;
  const instructions = pickTrimmed(
    body.taskInstructions,
    body.task_instructions,
    baseInputs.task_instructions,
  );
  if (instructions) out.task_instructions = instructions;
  const artRef = pickTrimmed(
    body.issueArtifactRef,
    body.issue_artifact_ref,
    baseInputs.issue_artifact_ref,
  );
  if (artRef) out.issue_artifact_ref = artRef;
  const rawHold = pickDefined(body.hold, baseInputs.hold);
  if (rawHold !== undefined) out.hold = rawHold;
  const rawExclude = pickDefined(body.excludePaths, body.exclude_paths, baseInputs.exclude_paths);
  if (rawExclude !== undefined) {
    const parsedExclude = parseAndValidateExcludePaths(rawExclude);
    if (!parsedExclude.ok) return parsedExclude.error;
    if (parsedExclude.paths.length > 0) out.exclude_paths = parsedExclude.paths.join("\n");
  }
  const rawBaseBranch = pickDefined(body.baseBranch, body.base_branch, baseInputs.base_branch);
  if (rawBaseBranch !== undefined) {
    out.base_branch =
      typeof rawBaseBranch === "string" ? rawBaseBranch.trim() || rawBaseBranch : rawBaseBranch;
  }
  return null;
}

function collectRawAdHocInputs(
  body: Record<string, unknown>,
):
  | { readonly ok: true; readonly inputs: Record<string, unknown> }
  | { readonly ok: false; readonly error: string } {
  const baseInputs = isPlainObject(body.inputs) ? body.inputs : {};
  for (const key of Object.keys(baseInputs)) {
    if (!AD_HOC_DISPATCH_INPUT_KEYS.has(key)) {
      return { ok: false, error: `Input key "${key}" is not allowed on /api/ad-hoc/dispatch` };
    }
  }
  const mode = pickTrimmed(body.mode, baseInputs.mode) || "readonly";
  if (!ALLOWED_MODES.has(mode)) {
    return { ok: false, error: 'mode must be "readonly", "draft-pr", or "pr"' };
  }
  const out: Record<string, unknown> = { mode };
  const optionalErr = applyOptionalAdHocInputs(body, baseInputs, out);
  if (optionalErr) return { ok: false, error: optionalErr };
  if (!out.capability && !out.task_instructions) {
    return { ok: false, error: "Provide capability or taskInstructions" };
  }
  return { ok: true, inputs: out };
}

async function readValidatedAdHocTarget(
  req: http.IncomingMessage,
  ctx: HilHandlerContext,
): Promise<{
  readonly repository: string;
  readonly body: Record<string, unknown>;
  readonly workflow: string;
  readonly ref: string;
} | null> {
  const request = await readHilRequest(req, {
    port: ctx.port,
    csrfToken: ctx.csrfToken,
    maxBodyBytes: MAX_AD_HOC_BODY_BYTES,
    requireJsonContentType: true,
  });
  if (!request.ok) {
    sendHilJsonError(ctx.sendJson, request.status, request.code, request.error, request.hint);
    return null;
  }
  const { repository, body } = request;
  const access = resolveHilAccess(ctx.hil);
  if (!access.dispatch || !access.isRepoAllowed(repository)) {
    sendHilJsonError(
      ctx.sendJson,
      403,
      "FORBIDDEN_POLICY",
      "Forbidden (repository not allowlisted or dispatch disabled)",
      formatHilRepoAllowlistHint(repository),
    );
    return null;
  }
  const conventions = ctx.getRepoConventions?.() ?? ctx.hil?.getRepoConventions?.() ?? [];
  const workflow = pickAdHocWorkflow(
    body.workflow,
    new Set(resolveWorkflowsForRepo(repository, ctx.hil, conventions)),
  );
  if (!workflow) {
    sendHilJsonError(
      ctx.sendJson,
      400,
      "BAD_REQUEST",
      "Ad-hoc agent workflow is not in the HIL dispatch allowlist",
    );
    return null;
  }
  const ref = body.ref === undefined ? "main" : body.ref;
  if (!isValidGitRef(ref, ctx.hil?.allowedRefs)) {
    sendHilJsonError(ctx.sendJson, 400, "BAD_REQUEST", "Invalid or disallowed git ref");
    return null;
  }
  return { repository, body, workflow, ref };
}

export async function handleAdHocDispatchPost(
  req: http.IncomingMessage,
  ctx: HilHandlerContext,
): Promise<void> {
  const target = await readValidatedAdHocTarget(req, ctx);
  if (!target) return;
  const { repository, body, workflow, ref } = target;
  const rawBase = collectRawAdHocInputs(body);
  if (!rawBase.ok) {
    sendHilJsonError(ctx.sendJson, 400, "BAD_REQUEST", rawBase.error);
    return;
  }
  const rawInputsObj = isPlainObject(body.inputs) ? body.inputs : undefined;
  const contextRes = await resolveAdHocContextInputs({
    targetRepository: repository,
    rawContextRepos: body.contextRepos ?? rawInputsObj?.context_repos,
    rawPrefetchUrls: body.prefetchUrls ?? rawInputsObj?.prefetch_urls,
    resolveRepoMeta: buildRepoMetaResolver(ctx),
  });
  if (!contextRes.ok) {
    sendHilJsonError(
      ctx.sendJson,
      contextRes.status,
      contextRes.status === 400 ? "BAD_REQUEST" : "UPSTREAM_FAILED",
      contextRes.error,
    );
    return;
  }
  const inputsCheck = validateDispatchInputs(
    { ...rawBase.inputs, ...contextRes.inputs },
    resolveAllowedSet(ALLOWED_DISPATCH_INPUT_KEYS, ctx.hil?.allowedDispatchInputs),
    workflow,
  );
  if (!inputsCheck.ok) {
    sendHilJsonError(ctx.sendJson, 400, "BAD_REQUEST", inputsCheck.error);
    return;
  }
  const finalInputs = enforceAdHocExternalContextHold(workflow, inputsCheck.inputs);

  const dispatchRes = await runHilMutationResult(ctx, "ad-hoc workflow dispatch", () =>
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
    contextRepos: contextRes.contextRepos,
    contextRepoIds: contextRes.contextRepoIds,
    prefetchUrls: contextRes.prefetchUrls,
    ...runFields,
  });
}

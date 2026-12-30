import { readEntityJson } from "./github/entity-read.ts";
import { defaultExecGh, type HilEntityClient } from "./github/github-entity-fetch.ts";
import {
  type ActionAuthContext,
  parseVerifiedAction,
  runAuditedMutation,
  tryRecordAudit,
} from "./hil-entity-auth.ts";
import {
  emitHilMutationRefresh,
  GH_EXEC_TIMEOUT_MS,
  type HilMutationRefreshContext,
} from "./hil-field-signal.ts";
import { createGhHilMutationClient } from "./hil-github-client.ts";
import { GIT_SHA_RE, HOLD_LABEL, isPlainObject } from "./terminal-shared.ts";

const ACTION = "hil.release-hold";
const TARGET = "pull_request";
type ReleaseContext = ActionAuthContext &
  HilMutationRefreshContext & { readonly entityClient?: HilEntityClient | undefined };

function parseRelease(body: Record<string, unknown>) {
  const { number, expectedHeadSha } = body;
  if (typeof number !== "number" || !Number.isSafeInteger(number) || number <= 0) return null;
  if (typeof expectedHeadSha !== "string" || !GIT_SHA_RE.test(expectedHeadSha.toLowerCase()))
    return null;
  return { number, headSha: expectedHeadSha.toLowerCase() };
}

async function readLiveHold(ctx: ReleaseContext, repository: string, number: number) {
  if (ctx.entityClient?.fetchPrEntity) {
    const pr = await ctx.entityClient.fetchPrEntity(repository, number);
    if (pr.kind !== TARGET || pr.number !== number || pr.repository !== repository) return null;
    return { headSha: pr.headSha, labels: pr.labels };
  }
  const raw = await readEntityJson(ctx.hil?.execFileImpl ?? defaultExecGh, [
    "pr",
    "view",
    String(number),
    "--repo",
    repository,
    "--json",
    "number,headRefOid,labels",
  ]);
  if (!isPlainObject(raw) || raw.number !== number || !Array.isArray(raw.labels)) return null;
  return { headSha: raw.headRefOid, labels: raw.labels.filter(isPlainObject) };
}

export async function handleHoldReleasePost(ctx: ReleaseContext): Promise<void> {
  if (!ctx.req.headers.origin) {
    ctx.req.resume();
    ctx.responder.sendError(403, "FORBIDDEN_ORIGIN", "A loopback Origin is required");
    return;
  }
  const request = await parseVerifiedAction(ctx, "signal", ACTION);
  if (!request) return;
  const { repository, body } = request;
  const release = parseRelease(body);
  if (!release) {
    ctx.responder.sendError(
      400,
      "BAD_REQUEST",
      "Expected a positive PR number and full 40-hex expectedHeadSha",
    );
    return;
  }
  const { number, headSha } = release;
  const meta = {
    action: ACTION,
    repository,
    target: `${TARGET}#${number}`,
    details: { headSha },
  } as const;
  const live = await readLiveHold(ctx, repository, number).catch(() => null);
  if (typeof live?.headSha !== "string" || !GIT_SHA_RE.test(live.headSha.toLowerCase())) {
    tryRecordAudit(ctx.auditLog, { ...meta, outcome: "failed", reason: "head-lookup-failed" });
    ctx.responder.sendError(502, "UPSTREAM_FAILED", "Could not verify the live PR head and labels");
    return;
  }
  if (live.headSha.toLowerCase() !== headSha) {
    tryRecordAudit(ctx.auditLog, { ...meta, outcome: "denied", reason: "head-moved" });
    ctx.responder.sendError(
      409,
      "CONFLICT",
      "PR head changed. Reopen the PR and review the new commit.",
    );
    return;
  }
  if (
    !live.labels.some(
      (label) => typeof label.name === "string" && label.name.toLowerCase() === HOLD_LABEL,
    )
  ) {
    tryRecordAudit(ctx.auditLog, { ...meta, outcome: "denied", reason: "not-held" });
    ctx.responder.sendError(400, "BAD_REQUEST", `PR does not carry ${HOLD_LABEL}`);
    return;
  }
  // Why: CI accepts the removal only from a person, so it always runs as the signed-in `gh` user.
  const gh = createGhHilMutationClient(ctx.hil?.execFileImpl ?? defaultExecGh, GH_EXEC_TIMEOUT_MS);
  await runAuditedMutation(ctx, meta, () =>
    gh.updateLabel({
      repository,
      targetKind: TARGET,
      targetNumber: number,
      action: "remove-label",
      label: HOLD_LABEL,
    }),
  );
  emitHilMutationRefresh(ctx, {
    repository,
    eventType: "signal.applied",
    stage: "hil-release-hold",
    status: "completed",
    dispatchMetadata: { targetKind: TARGET, targetNumber: number, headSha },
  });
  ctx.responder.sendJson(200, { schemaVersion: 1, ok: true, repository, number, headSha });
}

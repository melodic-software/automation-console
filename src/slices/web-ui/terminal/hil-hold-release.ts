import { emitHilMutationRefresh, type HilMutationRefreshContext } from "../hil-field-signal.ts";
import { GIT_SHA_RE, HOLD_LABEL, isPlainObject } from "../terminal-shared.ts";
import { readEntityJson } from "./entity-read.ts";
import { defaultExecGh, type HilEntityClient, resolveEntityClient } from "./github-entity-fetch.ts";
import {
  type ActionAuthContext,
  parseVerifiedAction,
  runAuditedMutation,
  tryRecordAudit,
} from "./hil-entity-auth.ts";
import { formatUntrustedFeedbackBlock } from "./hil-issue-actions.ts";

const ACTION = "hil.release-hold";
const COMMAND = "/release-hold";
const MAX_RATIONALE_CHARS = 2000;
const TARGET = "pull_request";
type ReleaseContext = ActionAuthContext &
  HilMutationRefreshContext & {
    readonly entityClient?: HilEntityClient | undefined;
  };

function parseRelease(body: Record<string, unknown>) {
  const { number, expectedHeadSha, rationale } = body;
  if (typeof number !== "number" || !Number.isSafeInteger(number) || number <= 0) return null;
  if (typeof expectedHeadSha !== "string" || !GIT_SHA_RE.test(expectedHeadSha.toLowerCase()))
    return null;
  if (
    rationale !== undefined &&
    (typeof rationale !== "string" || rationale.length > MAX_RATIONALE_CHARS)
  )
    return null;
  const note = formatUntrustedFeedbackBlock(
    (rationale ?? "").replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " "),
  );
  const headSha = expectedHeadSha.toLowerCase();
  const command = `${COMMAND} ${headSha}`;
  return { number, headSha, commentBody: note ? `${command}\n\n${note}` : command };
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
      `Expected a positive PR number, full 40-hex expectedHeadSha and optional rationale up to ${MAX_RATIONALE_CHARS} characters`,
    );
    return;
  }
  const { number, headSha, commentBody } = release;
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
  const client = resolveEntityClient(ctx.entityClient, ctx.hil?.execFileImpl ?? defaultExecGh);
  await runAuditedMutation(ctx, meta, () =>
    client.postComment({
      repository,
      targetKind: TARGET,
      targetNumber: number,
      commentBody,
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

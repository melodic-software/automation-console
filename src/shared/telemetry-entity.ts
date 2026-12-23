import { asObj, readTrimmedStr } from "./telemetry-usage.ts";

const GITHUB_ACTIONS_RUN_URL_RE = /\/actions\/runs\/\d+/iu;
const GITHUB_PULL_URL_RE = /\/pull\/(\d+)(?:[/?#]|$)/iu;
const GITHUB_ISSUE_URL_RE = /\/issues\/(\d+)(?:[/?#]|$)/iu;
const SUBSCRIPTION_COST_SOURCES = new Set(["subscription-included", "subscription", "oauth"]);
const SUBSCRIPTION_CREDENTIAL_KINDS = new Set(["oauth-token", "oauth", "subscription"]);
const METERED_CREDENTIAL_KINDS = new Set(["api-key", "metered"]);
const OAUTH_CREDENTIAL_RE = /oauth/iu;

function readEntityIdToken(...values: unknown[]): string | undefined {
  for (const val of values) {
    if (typeof val === "number" && Number.isFinite(val)) return String(Math.trunc(val));
    if (typeof val === "string" && val.trim() !== "") return val.trim();
  }
  return undefined;
}

function readIdToken(value: unknown): string {
  return readEntityIdToken(value) ?? "";
}

export function sanitizeEntityPair(
  entityKind: string | undefined,
  entityId: string | undefined,
  runId: unknown,
): { readonly entityKind?: string; readonly entityId?: string } {
  const kind = entityKind?.trim() || undefined;
  const id = entityId?.trim() || undefined;
  const runIdStr = readIdToken(runId);
  const runIdMistakenForIssue =
    kind?.toLowerCase() === "issue" && runIdStr !== "" && id === runIdStr;
  if (runIdMistakenForIssue) {
    return {};
  }
  return {
    ...(kind ? { entityKind: kind } : {}),
    ...(id ? { entityId: id } : {}),
  };
}

function resolveWorkItemRefEntity(
  workItemRef: Record<string, unknown>,
  metaKind: string | undefined,
  runIdStr: string,
): { readonly entityKind?: string; readonly entityId?: string } | null {
  const refUrl = readTrimmedStr(workItemRef.url) ?? "";
  const refId = readEntityIdToken(workItemRef.id);
  if (GITHUB_ACTIONS_RUN_URL_RE.test(refUrl) || (refId && runIdStr && refId === runIdStr)) {
    return {};
  }
  const pullMatch = GITHUB_PULL_URL_RE.exec(refUrl);
  if (pullMatch?.[1]) {
    return { entityKind: "pr", entityId: refId ?? pullMatch[1] };
  }
  const issueMatch = GITHUB_ISSUE_URL_RE.exec(refUrl);
  if (issueMatch?.[1]) {
    return { entityKind: "issue", entityId: refId ?? issueMatch[1] };
  }
  return refId ? sanitizeEntityPair(metaKind ?? "issue", refId, runIdStr) : null;
}

export function resolveEntityFromRefs(params: {
  readonly metaKind?: unknown;
  readonly metaId?: unknown;
  readonly changeRef: Record<string, unknown> | null;
  readonly workItemRef: Record<string, unknown> | null;
  readonly runId?: unknown;
}): { readonly entityKind?: string; readonly entityId?: string } {
  const runIdStr = readIdToken(params.runId);
  const metaKind = readTrimmedStr(params.metaKind);
  const metaId = readEntityIdToken(params.metaId);
  if (metaKind && metaId) {
    return sanitizeEntityPair(metaKind, metaId, runIdStr);
  }

  const changeId = readEntityIdToken(params.changeRef?.id);
  if (changeId) {
    return { entityKind: metaKind ?? "pr", entityId: changeId };
  }

  if (params.workItemRef) {
    const resolved = resolveWorkItemRefEntity(params.workItemRef, metaKind, runIdStr);
    if (resolved !== null) return resolved;
  }

  return sanitizeEntityPair(metaKind, metaId, runIdStr);
}

export function isSubscriptionIncludedCost(
  costSource: unknown,
  credential: unknown,
  credentialKind?: unknown,
): boolean {
  const source = typeof costSource === "string" ? costSource.trim().toLowerCase() : "";
  if (source !== "") {
    return SUBSCRIPTION_COST_SOURCES.has(source);
  }
  const kind = readTrimmedStr(credentialKind, asObj(credential)?.kind)?.toLowerCase() ?? "";
  if (SUBSCRIPTION_CREDENTIAL_KINDS.has(kind)) return true;
  if (METERED_CREDENTIAL_KINDS.has(kind)) return false;
  return typeof credential === "string" && OAUTH_CREDENTIAL_RE.test(credential);
}

export function resolveCostSource(
  explicit: string | undefined,
  credentialKind: string | undefined,
): string | undefined {
  return explicit ?? (credentialKind === "oauth-token" ? "subscription-included" : undefined);
}

export function readAttemptStr(ev: Record<string, unknown>): string {
  for (const key of ["runAttempt", "attempt", "run_attempt"] as const) {
    const val = ev[key];
    if (typeof val === "number" && Number.isFinite(val) && val >= 1) return String(Math.floor(val));
    if (typeof val === "string" && /^\d+$/u.test(val.trim())) {
      const n = Number(val.trim());
      if (Number.isSafeInteger(n) && n >= 1) return String(n);
    }
  }
  return "1";
}

export function buildOutcomeIdentityKey(rec: Record<string, unknown>): string {
  const repo = readIdToken(rec.repository) || readIdToken(rec.repo);
  const runId = readIdToken(rec.runId);
  const spanId = readIdToken(rec.spanId);
  const traceId = readIdToken(rec.traceId);
  const lane = readIdToken(rec.lane);
  const legId = readIdToken(rec.legId);
  const shardId = readIdToken(rec.shardId);
  if (repo && runId && spanId) {
    return JSON.stringify([repo, runId, readAttemptStr(rec), lane, legId, shardId, spanId]);
  }
  if (traceId && spanId) {
    return JSON.stringify([
      traceId,
      spanId,
      repo,
      runId,
      readAttemptStr(rec),
      lane,
      legId,
      shardId,
    ]);
  }
  return "";
}

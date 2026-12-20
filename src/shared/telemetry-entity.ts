/**
 * Pure entity-reference guards, cost-source classification, and outcome identity keys
 * shared across telemetry normalization and reconciliation. Zero Node builtins, zero I/O.
 */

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

function normalizeRunIdToken(raw: unknown): string {
  if (typeof raw === "number" && Number.isFinite(raw)) return String(Math.trunc(raw));
  return typeof raw === "string" ? raw.trim() : "";
}

function readStr(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

/**
 * Scrub bogus `{ entityKind: "issue", entityId: runId }` pairs (including from cached records).
 */
export function sanitizeEntityPair(
  entityKind: string | undefined,
  entityId: string | undefined,
  runId: unknown,
): { readonly entityKind?: string; readonly entityId?: string } {
  const kind = entityKind?.trim() || undefined;
  const id = entityId?.trim() || undefined;
  const runIdStr = normalizeRunIdToken(runId);
  if (kind?.toLowerCase() === "issue" && id && runIdStr && id === runIdStr) {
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
  const refUrl = readStr(workItemRef.url) ?? "";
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

/**
 * Resolve canonical `(entityKind, entityId)` from `dispatchMetadata`, `changeRef`,
 * and `workItemRef` while rejecting workflow run IDs and `/actions/runs/` URLs as issues.
 */
export function resolveEntityFromRefs(params: {
  readonly metaKind?: unknown;
  readonly metaId?: unknown;
  readonly changeRef: Record<string, unknown> | null;
  readonly workItemRef: Record<string, unknown> | null;
  readonly runId?: unknown;
}): { readonly entityKind?: string; readonly entityId?: string } {
  const runIdStr = normalizeRunIdToken(params.runId);
  const metaKind = readStr(params.metaKind);
  const metaId = readEntityIdToken(params.metaId);
  if (metaKind && metaId) {
    return sanitizeEntityPair(metaKind, metaId, runIdStr);
  }

  const changeId = readEntityIdToken(params.changeRef?.id);
  if (params.changeRef && changeId) {
    return { entityKind: metaKind ?? "pr", entityId: changeId };
  }

  if (params.workItemRef) {
    const resolved = resolveWorkItemRefEntity(params.workItemRef, metaKind, runIdStr);
    if (resolved !== null) return resolved;
  }

  return sanitizeEntityPair(metaKind, metaId, runIdStr);
}

/**
 * Determine whether reported USD usage represents OAuth / subscription-included capacity
 * rather than direct metered API spend.
 */
export function isSubscriptionIncludedCost(
  costSource: unknown,
  credential: unknown,
  credentialKind?: unknown,
): boolean {
  const source = typeof costSource === "string" ? costSource.trim().toLowerCase() : "";
  if (source !== "") {
    return SUBSCRIPTION_COST_SOURCES.has(source);
  }
  const objKind =
    credential !== null && typeof credential === "object" && !Array.isArray(credential)
      ? (credential as Record<string, unknown>).kind
      : undefined;
  const kind =
    typeof credentialKind === "string" && credentialKind.trim() !== ""
      ? credentialKind.trim().toLowerCase()
      : typeof objKind === "string"
        ? objKind.trim().toLowerCase()
        : "";
  if (kind !== "") {
    if (SUBSCRIPTION_CREDENTIAL_KINDS.has(kind)) return true;
    if (METERED_CREDENTIAL_KINDS.has(kind)) return false;
  }
  const cred = typeof credential === "string" ? credential.trim() : "";
  return cred !== "" && OAUTH_CREDENTIAL_RE.test(cred);
}

function readAttemptToken(rec: Record<string, unknown>): string {
  for (const key of ["runAttempt", "attempt", "run_attempt"] as const) {
    const val = rec[key];
    if (typeof val === "number" && Number.isFinite(val) && val >= 1) {
      return String(Math.floor(val));
    }
    if (typeof val === "string" && /^\d+$/u.test(val.trim())) {
      const n = Number(val.trim());
      if (Number.isSafeInteger(n) && n >= 1) return String(n);
    }
  }
  return "1";
}

function readIdentityField(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) return String(Math.trunc(value));
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Build a composite outcome identity key matching `outcome-dedupe.ts`
 * `(repo, runId, runAttempt, lane, legId, shardId, spanId)` so sibling lanes
 * and multi-partition legs sharing `(traceId, spanId)` never collapse onto each other.
 */
export function buildOutcomeIdentityKey(rec: Record<string, unknown>): string {
  const repo = readIdentityField(rec.repository) || readIdentityField(rec.repo);
  const runId = readIdentityField(rec.runId);
  const spanId = readIdentityField(rec.spanId);
  const traceId = readIdentityField(rec.traceId);
  const lane = readIdentityField(rec.lane);
  const legId = readIdentityField(rec.legId);
  const shardId = readIdentityField(rec.shardId);
  if (repo && runId && spanId) {
    return JSON.stringify([repo, runId, readAttemptToken(rec), lane, legId, shardId, spanId]);
  }
  if (traceId && spanId) {
    return JSON.stringify([
      traceId,
      spanId,
      repo,
      runId,
      readAttemptToken(rec),
      lane,
      legId,
      shardId,
    ]);
  }
  return "";
}
